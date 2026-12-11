/**
 * Przedłużenie okresu próbnego przez administratora platformy
 * (`POST /api/admin/salon-trial`) na PRAWDZIWYM Postgresie.
 *
 * Sprawdza:
 * - zapis idzie pod blokadą salonu (`withSalonSubscriptionLock`, rola
 *   aplikacji i RLS salonu): trasa czeka w `pg_locks` (granted = false), gdy
 *   blokadę trzyma inna transakcja, a po `lock_timeout` kończy się 503 bez zapisu;
 * - po przedłużeniu zmienia się wyłącznie `trial_ends_at` (status, plan,
 *   okres, Stripe bez zmian), a `getSalonAccess` daje pełny dostęp do nowej daty
 *   — także salonowi, którego okres próbny już minął;
 * - niezmienniki: nie skraca (409), tylko `trialing` (active → 409), wiersz
 *   ze Stripe → 409; wiersz innego salonu nietknięty.
 *
 * Atrapy: sesja administratora (`requirePlatformAdmin`), logger. Baza
 * z `INTEGRATION_POSTGRES_URL` + ochrona hosta (`pg-harness.ts`); własne wiersze
 * z prefiksem `it-t3-`, sprzątane w `afterAll`.
 *
 * Uruchomienie (tylko CI albo lokalny Docker): `pnpm test:pg -- __tests__/pg/admin-salon-trial.pg.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as extendTrial } from "@/app/api/admin/salon-trial/route";
import { addDaysToDayKey, dayKeyInSalonZone, salonDayEnd } from "@/lib/salon-clock";
import { salonSubscriptions, salons, subscriptionPlans, user } from "@/lib/schema";
import { getSalonAccess } from "@/lib/subscription";
import { SUBSCRIPTION_LOCK_NAMESPACE } from "@/lib/subscription-lock-namespace";
import { withSalonSubscriptionLock } from "@/lib/subscription-locks";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/auth-middleware", () => ({
  requirePlatformAdmin: async () => ({ user: { id: "it-t3-admin" } }),
  isAuthError: () => false,
}));

const RUN = randomUUID().slice(0, 8);
const USER_ID = `it-t3-tr-${RUN}`;
const OTHER_USER_ID = `it-t3-tr2-${RUN}`;
const DAY_MS = 86_400_000;
let salonId = "";
let otherSalonId = "";
let planId = "";

const todayKey = () => dayKeyInSalonZone(new Date());

async function post(trialEndsOn: string, sid = salonId) {
  const res = await extendTrial(
    new Request("http://localhost/api/admin/salon-trial", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ salonId: sid, trialEndsOn, reason: "beta: porozumienie e-mailem" }),
    })
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function rows(sid = salonId) {
  return h!.db.select().from(salonSubscriptions).where(eq(salonSubscriptions.salonId, sid));
}

async function insertRow(values: Partial<typeof salonSubscriptions.$inferInsert>, sid = salonId) {
  await h!.db.insert(salonSubscriptions).values({ salonId: sid, planId, status: "trialing", ...values });
}

async function waitForSalonLockWaiter(key: string, timeoutMs = 3_000): Promise<boolean> {
  const ns = SUBSCRIPTION_LOCK_NAMESPACE.salon;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [r] = await h!.observer<{ n: number }[]>`
      select count(*)::int as n from pg_locks
      where locktype = 'advisory' and not granted
        and classid = ${ns}::oid and objsubid = 2
        and objid = (hashtext(${key})::bigint & 4294967295)::oid`;
    if ((r?.n ?? 0) >= 1) return true;
    await new Promise((res) => setImmediate(res));
  }
  return false;
}

function holdSalonLock() {
  let release!: () => void;
  let held!: () => void;
  const releaseP = new Promise<void>((r) => (release = r));
  const heldP = new Promise<void>((r) => (held = r));
  const done = withSalonSubscriptionLock(salonId, async () => {
    held();
    await releaseP;
  });
  return { held: heldP, release, done };
}

const suite = h ? describe : describe.skip;

suite("przedłużenie okresu próbnego — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: USER_ID, name: "IT T3", email: `${USER_ID}@example.invalid` },
      { id: OTHER_USER_ID, name: "IT T3", email: `${OTHER_USER_ID}@example.invalid` },
    ]);
    const [salon] = await db.insert(salons).values({ name: `IT T3 tr ${RUN}`, ownerId: USER_ID }).returning();
    const [other] = await db.insert(salons).values({ name: `IT T3 tr2 ${RUN}`, ownerId: OTHER_USER_ID }).returning();
    const [plan] = await db
      .insert(subscriptionPlans)
      .values({ name: "IT T3 tr", slug: `it-t3-tr-${RUN}`, priceMonthly: "49.00" })
      .returning();
    salonId = salon!.id;
    otherSalonId = other!.id;
    planId = plan!.id;
  });

  afterEach(async () => {
    await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, salonId));
    await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, otherSalonId));
  });

  afterAll(async () => {
    if (!h) return;
    const db = h.db;
    if (salonId) await db.delete(salons).where(eq(salons.id, salonId));
    if (otherSalonId) await db.delete(salons).where(eq(salons.id, otherSalonId));
    if (planId) await db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
    await db.delete(user).where(eq(user.id, USER_ID));
    await db.delete(user).where(eq(user.id, OTHER_USER_ID));
    await h.end();
  });

  it("okres próbny po terminie → 200; zmienia się tylko trial_ends_at; pełny dostęp do nowej daty; drugi salon nietknięty", async () => {
    const oldEnd = new Date(Date.now() - 2 * DAY_MS);
    await insertRow({ trialEndsAt: oldEnd, currentPeriodStart: new Date(Date.now() - 16 * DAY_MS), currentPeriodEnd: oldEnd });
    await insertRow({ trialEndsAt: oldEnd, currentPeriodEnd: oldEnd }, otherSalonId);
    expect((await getSalonAccess(salonId)).state).toBe("expired");
    const [before] = await rows();
    const otherBefore = await rows(otherSalonId);
    const day = addDaysToDayKey(todayKey(), 60);

    const { status, body } = await post(day);

    expect(status).toBe(200);
    expect(body.data).toEqual(expect.objectContaining({ id: salonId, status: "trialing", hasStripe: false }));
    const [after] = await rows();
    expect(after).toEqual({ ...before, trialEndsAt: salonDayEnd(day) });
    expect(await rows(otherSalonId)).toEqual(otherBefore);
    expect(await getSalonAccess(salonId)).toEqual(
      expect.objectContaining({ state: "trialing", mode: "full", until: salonDayEnd(day) })
    );
  });

  it("trasa czeka na blokadę salonu w pg_locks (granted = false), po zwolnieniu zapisuje", async () => {
    await insertRow({ trialEndsAt: new Date(Date.now() + 3 * DAY_MS) });
    const barrier = holdSalonLock();
    await barrier.held;

    const day = addDaysToDayKey(todayKey(), 30);
    const pending = post(day);
    expect(await waitForSalonLockWaiter(salonId)).toBe(true);
    barrier.release();
    await barrier.done;

    expect((await pending).status).toBe(200);
    const [row] = await rows();
    expect(row?.trialEndsAt).toEqual(salonDayEnd(day));
  });

  it("blokada salonu trzymana dłużej niż lock_timeout → 503 LOCK_BUSY, zero zapisów", async () => {
    await insertRow({ trialEndsAt: new Date(Date.now() + 3 * DAY_MS) });
    const before = await rows();
    const barrier = holdSalonLock();
    await barrier.held;
    try {
      const { status, body } = await post(addDaysToDayKey(todayKey(), 30));
      expect(status).toBe(503);
      expect(body.code).toBe("LOCK_BUSY");
    } finally {
      barrier.release();
      await barrier.done;
    }
    expect(await rows()).toEqual(before);
  }, 15_000);

  it("nie skraca: nowa data nie późniejsza niż obecna → 409 TRIAL_NOT_EXTENDED, zero zapisów", async () => {
    const day = addDaysToDayKey(todayKey(), 40);
    await insertRow({ trialEndsAt: salonDayEnd(day) });
    const before = await rows();

    for (const d of [day, addDaysToDayKey(todayKey(), 10)]) {
      const { status, body } = await post(d);
      expect(status).toBe(409);
      expect(body.code).toBe("TRIAL_NOT_EXTENDED");
    }
    expect(await rows()).toEqual(before);
  });

  it.each([
    ["wiersz active (kupiony plan)", { status: "active", trialEndsAt: null }, "NOT_IN_TRIAL"],
    ["okres próbny prowadzony przez Stripe", { stripeSubscriptionId: `sub_it_${RUN}`, trialEndsAt: new Date(Date.now() + DAY_MS) }, "STRIPE_MANAGED"],
  ] as const)("%s → 409 %s, zero zapisów", async (_n, values, code) => {
    await insertRow(values);
    const before = await rows();

    const { status, body } = await post(addDaysToDayKey(todayKey(), 30));

    expect(status).toBe(409);
    expect(body.code).toBe(code);
    expect(await rows()).toEqual(before);
  });

  it("salon w pilotażu: przedłużenie zmienia tylko trial_ends_at, kolumny pilot_* bez zmian", async () => {
    const pilotEnd = salonDayEnd(addDaysToDayKey(todayKey(), 20));
    await insertRow({
      trialEndsAt: pilotEnd,
      pilotEndsAt: pilotEnd,
      pilotSetAt: new Date(Date.now() - DAY_MS),
      pilotSetBy: USER_ID,
      pilotAcceptedOn: addDaysToDayKey(todayKey(), -2),
    });
    const [before] = await rows();
    const day = addDaysToDayKey(todayKey(), 60);

    const { status, body } = await post(day);

    expect(status).toBe(200);
    expect(body.data).toEqual(expect.objectContaining({ pilotEndsAt: pilotEnd.toISOString() }));
    const [after] = await rows();
    expect(after).toEqual({ ...before, trialEndsAt: salonDayEnd(day) });
    expect({
      pilotEndsAt: after!.pilotEndsAt,
      pilotSetAt: after!.pilotSetAt,
      pilotSetBy: after!.pilotSetBy,
      pilotAcceptedOn: after!.pilotAcceptedOn,
    }).toEqual({
      pilotEndsAt: before!.pilotEndsAt,
      pilotSetAt: before!.pilotSetAt,
      pilotSetBy: USER_ID,
      pilotAcceptedOn: before!.pilotAcceptedOn,
    });
  });

  it("salon bez bieżącej subskrypcji → 404", async () => {
    const { status } = await post(addDaysToDayKey(todayKey(), 30));
    expect(status).toBe(404);
  });
});
