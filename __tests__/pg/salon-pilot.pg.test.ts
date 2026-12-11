/**
 * Pilotaż salonu (`POST /api/admin/salon-pilot`, migracja 0046) na PRAWDZIWYM Postgresie.
 *
 * Sprawdza:
 * - migracja: kolumny `pilot_*` istnieją, CHECK `salon_subscriptions_pilot_audit`
 *   odrzuca pilotaż bez daty włączenia albo akceptacji, FK `pilot_set_by` po
 *   usunięciu konta administratora daje NULL bez naruszenia CHECK-u;
 * - trasa włącza pilotaż w jednym zapisie (koniec pilotażu, kto, kiedy, dzień
 *   akceptacji, okres próbny do końca pilotażu) i wyłącza go bez skracania okresu;
 * - wszystkie odczyty dostępu widzą kolumnę: `getSalonPlanScope` (bramka zapisu),
 *   `getSalonAIAccess` (bramka AI) i `GET /api/subscriptions/current` dają ten
 *   sam wynik — atrapa nie złapie pominięcia kolumny w jednym z selectów;
 * - RLS: kontekst salonu B nie widzi wiersza salonu A.
 *
 * Atrapy: sesja (administrator i właściciel), logger. Prawdziwa bramka zapisu
 * (`@/lib/salon-write-access`; setup pg podmienia ją na pełny dostęp Pro).
 * Baza z `INTEGRATION_POSTGRES_URL` + ochrona hosta (`pg-harness.ts`); własne
 * wiersze z prefiksem `it-pilot-`, sprzątane w `afterAll`.
 *
 * Uruchomienie (tylko CI albo lokalny Docker): `pnpm test:pg -- __tests__/pg/salon-pilot.pg.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as setPilot } from "@/app/api/admin/salon-pilot/route";
import { GET as currentSubscription } from "@/app/api/subscriptions/current/route";
import { pilotEndsAtFrom } from "@/lib/admin-salon-pilot";
import { addDaysToDayKey, dayKeyInSalonZone } from "@/lib/salon-clock";
import { salonSubscriptions, salons, subscriptionPlans, user } from "@/lib/schema";
import { getSalonPlanScope } from "@/lib/server/plan-gate";
import { forSalon } from "@/lib/server/repository";
import { getSalonAIAccess } from "@/lib/subscription";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const session = vi.hoisted(() => ({ adminId: "", salonId: "" }));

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
  requirePlatformAdmin: async () => ({ user: { id: session.adminId } }),
  requireAuth: async () => ({ user: { id: "it-pilot-owner" } }),
  isAuthError: () => false,
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: async () => session.salonId }));
// Prawdziwa bramka zapisu: zakres liczy się z wierszy subskrypcji, nie z atrapy setupu.
vi.mock("@/lib/salon-write-access", async (importActual) => importActual());

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-pilot-a-${RUN}`;
const OWNER_B = `it-pilot-b-${RUN}`;
const ADMIN_ID = `it-pilot-admin-${RUN}`;
const DAY_MS = 86_400_000;
let salonId = "";
let otherSalonId = "";
let basicPlanId = "";
let createdBasicPlan = false;

/** Kod błędu Postgresa z łańcucha `cause` (Drizzle opakowuje błąd sterownika). */
async function pgErrorCode(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    for (let e: unknown = error, depth = 0; e && depth < 4; depth++) {
      const code = (e as { code?: unknown }).code;
      if (typeof code === "string") return code;
      e = (e as { cause?: unknown }).cause;
    }
    throw error;
  }
}

async function post(body: Record<string, unknown>) {
  const res = await setPilot(
    new Request("http://localhost/api/admin/salon-pilot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ salonId, reason: "pilotaż: test integracyjny", ...body }),
    })
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function rows(sid = salonId) {
  return h!.db.select().from(salonSubscriptions).where(eq(salonSubscriptions.salonId, sid));
}

async function insertTrial(values: Partial<typeof salonSubscriptions.$inferInsert> = {}, sid = salonId) {
  await h!.db.insert(salonSubscriptions).values({
    salonId: sid,
    planId: basicPlanId,
    status: "trialing",
    trialEndsAt: new Date(Date.now() + 10 * DAY_MS),
    ...values,
  });
}

/** Ten sam stan dostępu z trzech miejsc liczenia. */
async function accessEverywhere() {
  const res = await currentSubscription();
  const current = (await res.json()) as { access: { pilot: boolean }; planScope: string; aiTier: string };
  return {
    current: { pilot: current.access.pilot, planScope: current.planScope, aiTier: current.aiTier },
    gateScope: await getSalonPlanScope(salonId),
    ai: await getSalonAIAccess(salonId),
  };
}

const suite = h ? describe : describe.skip;

suite("pilotaż salonu — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT pilot A", email: `${OWNER_A}@example.invalid` },
      { id: OWNER_B, name: "IT pilot B", email: `${OWNER_B}@example.invalid` },
      { id: ADMIN_ID, name: "IT pilot admin", email: `${ADMIN_ID}@example.invalid` },
    ]);
    const [a] = await db.insert(salons).values({ name: `IT pilot A ${RUN}`, ownerId: OWNER_A }).returning();
    const [b] = await db.insert(salons).values({ name: `IT pilot B ${RUN}`, ownerId: OWNER_B }).returning();
    salonId = a!.id;
    otherSalonId = b!.id;
    // Plan `basic` z katalogu (slug unikalny): limity AI liczy slug planu wiersza.
    const [basic] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.slug, "basic"));
    if (basic) {
      basicPlanId = basic.id;
    } else {
      const [created] = await db
        .insert(subscriptionPlans)
        .values({ name: "Basic", slug: "basic", priceMonthly: "49.00" })
        .returning();
      basicPlanId = created!.id;
      createdBasicPlan = true;
    }
    session.adminId = ADMIN_ID;
    session.salonId = salonId;
  });

  beforeEach(() => {
    vi.stubEnv("AI_IN_PLAN", "on");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, salonId));
    await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, otherSalonId));
  });

  afterAll(async () => {
    if (!h) return;
    const db = h.db;
    if (salonId) await db.delete(salons).where(eq(salons.id, salonId));
    if (otherSalonId) await db.delete(salons).where(eq(salons.id, otherSalonId));
    if (createdBasicPlan) await db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, basicPlanId));
    await db.delete(user).where(eq(user.id, OWNER_A));
    await db.delete(user).where(eq(user.id, OWNER_B));
    await db.delete(user).where(eq(user.id, ADMIN_ID));
    await h.end();
  });

  it("CHECK: pilotaż bez daty włączenia albo dnia akceptacji → 23514; z kompletem → zapis", async () => {
    const end = new Date(Date.now() + 30 * DAY_MS);
    expect(await pgErrorCode(insertTrial({ pilotEndsAt: end, pilotAcceptedOn: "2026-12-01" }))).toBe("23514");
    expect(await pgErrorCode(insertTrial({ pilotEndsAt: end, pilotSetAt: new Date() }))).toBe("23514");
    expect(
      await pgErrorCode(insertTrial({ pilotEndsAt: end, pilotSetAt: new Date(), pilotAcceptedOn: "2026-12-01" }))
    ).toBeNull();
  });

  it("włączenie: jeden zapis, okres próbny do końca pilotażu; trzy odczyty dostępu dają Pro i pełne AI", async () => {
    await insertTrial();
    const today = dayKeyInSalonZone(new Date());

    const { status, body } = await post({ enabled: true, acceptedOn: today });

    expect(status).toBe(200);
    const expectedEnd = pilotEndsAtFrom(new Date());
    const [row] = await rows();
    expect(row!.pilotEndsAt).toEqual(expectedEnd);
    expect(row!.trialEndsAt).toEqual(expectedEnd);
    expect(row!.pilotSetBy).toBe(ADMIN_ID);
    expect(row!.pilotAcceptedOn).toBe(today);
    expect(row!.pilotSetAt).toBeInstanceOf(Date);
    expect(body.data).toEqual(expect.objectContaining({ pilotEndsAt: expectedEnd.toISOString() }));

    const seen = await accessEverywhere();
    expect(seen.current).toEqual({ pilot: true, planScope: "pro", aiTier: "full" });
    expect(seen.gateScope).toBe("pro");
    expect(seen.ai).toEqual({ tier: "full", planSlug: "pro", switchedOff: false });
  });

  it("pilotaż po terminie przy trwającym okresie próbnym: Pro z okresu próbnego, tanie AI — wszędzie tak samo", async () => {
    await insertTrial({
      pilotEndsAt: new Date(Date.now() - DAY_MS),
      pilotSetAt: new Date(Date.now() - 60 * DAY_MS),
      pilotSetBy: ADMIN_ID,
      pilotAcceptedOn: addDaysToDayKey(dayKeyInSalonZone(new Date()), -61),
    });
    const seen = await accessEverywhere();
    expect(seen.current).toEqual({ pilot: false, planScope: "pro", aiTier: "cheap" });
    expect(seen.gateScope).toBe("pro");
    expect(seen.ai.planSlug).toBe("basic");
  });

  it("wyłączenie: pilot_ends_at = chwila wyłączenia (data końca zostaje), okres próbny i ślad włączenia bez zmian", async () => {
    await insertTrial();
    await post({ enabled: true, acceptedOn: dayKeyInSalonZone(new Date()) });
    const [before] = await rows();
    const disabledFrom = Date.now();

    const { status } = await post({ enabled: false });

    expect(status).toBe(200);
    const [after] = await rows();
    expect(after!.pilotEndsAt).toBeInstanceOf(Date);
    expect(after!.pilotEndsAt!.getTime()).toBeGreaterThanOrEqual(disabledFrom);
    expect(after!.pilotEndsAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(after).toEqual({ ...before, pilotEndsAt: after!.pilotEndsAt });
    expect(after!.pilotSetAt).not.toBeNull();
    expect(after!.pilotSetBy).toBe(ADMIN_ID);
    expect(after!.pilotAcceptedOn).not.toBeNull();
    const seen = await accessEverywhere();
    expect(seen.current.pilot).toBe(false);
    expect(seen.ai.tier).toBe("cheap");
  });

  it("pilotaż raz na salon: wyłącz → włącz → 409 PILOT_ALREADY_USED, wiersz bez zmian", async () => {
    await insertTrial();
    await post({ enabled: true, acceptedOn: dayKeyInSalonZone(new Date()) });
    await post({ enabled: false });
    const [before] = await rows();

    const { status, body } = await post({ enabled: true, acceptedOn: dayKeyInSalonZone(new Date()) });

    expect(status).toBe(409);
    expect(body.code).toBe("PILOT_ALREADY_USED");
    expect(await rows()).toEqual([before]);
  });

  it("pilotaż raz na salon: ślad na starszym, anulowanym wierszu salonu → 409 PILOT_ALREADY_USED", async () => {
    await insertTrial({
      status: "canceled",
      pilotEndsAt: new Date(Date.now() - 30 * DAY_MS),
      pilotSetAt: new Date(Date.now() - 90 * DAY_MS),
      pilotSetBy: ADMIN_ID,
      pilotAcceptedOn: addDaysToDayKey(dayKeyInSalonZone(new Date()), -91),
    });
    await insertTrial();

    const { status, body } = await post({ enabled: true, acceptedOn: dayKeyInSalonZone(new Date()) });

    expect(status).toBe(409);
    expect(body.code).toBe("PILOT_ALREADY_USED");
    const current = (await rows()).find((r) => r.status === "trialing");
    expect(current).toEqual(expect.objectContaining({ pilotEndsAt: null, pilotSetAt: null }));
  });

  it("wiersz active z oznaczeniem (po zakupie) → 409 NOT_IN_TRIAL, oznaczenie nie daje pełnego AI", async () => {
    await insertTrial({
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 20 * DAY_MS),
      pilotEndsAt: new Date(Date.now() + 20 * DAY_MS),
      pilotSetAt: new Date(),
      pilotSetBy: ADMIN_ID,
      pilotAcceptedOn: dayKeyInSalonZone(new Date()),
    });
    expect((await post({ enabled: false })).body.code).toBe("NOT_IN_TRIAL");
    const seen = await accessEverywhere();
    expect(seen.current).toEqual({ pilot: false, planScope: "basic", aiTier: "cheap" });
    expect(seen.gateScope).toBe("basic");
  });

  it("RLS: kontekst salonu B nie widzi wiersza pilotażu salonu A", async () => {
    await insertTrial();
    await post({ enabled: true, acceptedOn: dayKeyInSalonZone(new Date()) });
    const visible = await forSalon(otherSalonId).raw((tx) =>
      tx
        .select({ id: salonSubscriptions.id, pilotEndsAt: salonSubscriptions.pilotEndsAt })
        .from(salonSubscriptions)
        .where(eq(salonSubscriptions.salonId, salonId))
    );
    expect(visible).toEqual([]);
  });

  it("FK pilot_set_by: usunięcie konta administratora daje NULL, wiersz zostaje (CHECK bez pilot_set_by)", async () => {
    const tempAdmin = `it-pilot-tmp-${RUN}`;
    await h!.db.insert(user).values({ id: tempAdmin, name: "IT pilot tmp", email: `${tempAdmin}@example.invalid` });
    await insertTrial({
      pilotEndsAt: new Date(Date.now() + 30 * DAY_MS),
      pilotSetAt: new Date(),
      pilotSetBy: tempAdmin,
      pilotAcceptedOn: dayKeyInSalonZone(new Date()),
    });
    await h!.db.delete(user).where(eq(user.id, tempAdmin));
    const [row] = await rows();
    expect(row!.pilotSetBy).toBeNull();
    expect(row!.pilotEndsAt).not.toBeNull();
  });
});
