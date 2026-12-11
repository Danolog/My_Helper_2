/**
 * `POST /api/admin/salon-trial` — przedłużenie okresu próbnego salonu przez
 * administratora platformy (`ADMIN_EMAILS`).
 *
 * Prawdziwe `requirePlatformAdmin()` (atrapa tylko sesji Better Auth),
 * prawdziwe `forSalon` i blokada salonu (`withSalonSubscriptionLock`),
 * atrapa bazy z `subscription-db-fake`. Zachowanie na prawdziwym Postgresie:
 * `__tests__/pg/admin-salon-trial.pg.test.ts` (CI).
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/admin/salon-trial/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { salonDayEnd } from "@/lib/salon-clock";
import { resolveSalonAccess } from "@/lib/subscription-predicates";
import { createMockRequest } from "./helpers";
import type { SQL } from "drizzle-orm";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);
const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.getSession } } }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

const ADMIN = { id: "admin-user-1", email: "admin@example.com", emailVerified: true };
const OWNER = { id: "owner-user-1", email: "owner@example.com", role: "owner" };
const SALON_ID = "11111111-1111-4111-8111-111111111111";
const SALON = { id: SALON_ID, name: "Salon Testowy", slug: "salon-testowy" };
const PLAN_BASIC = { slug: "basic" };
// „Teraz” stałe: 10.12.2026 13:00 w Warszawie. Dziś = 2026-12-10, najdalej 2027-03-10.
const NOW = new Date("2026-12-10T12:00:00.000Z");
const TRIAL_ENDS = new Date("2026-12-20T10:00:00.000Z");
const NEW_DAY = "2027-02-08";
const NEW_END = salonDayEnd(NEW_DAY);
const REASON = "beta: porozumienie e-mailem, 60 dni";

function currentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    planId: "plan-basic",
    status: "trialing",
    trialEndsAt: TRIAL_ENDS,
    stripeSubscriptionId: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    pilotEndsAt: null,
    ...overrides,
  };
}

/** Wyniki odczytów w kolejności: salon → bieżący wiersz (FOR UPDATE) → plan (po zapisie). */
function queueHappyPath(row = currentRow()) {
  f.selects.push([SALON], [row], [PLAN_BASIC]);
}

const LOCKED_PREFIX = ["execute", "execute", "lock_timeout", `lock:salon:${SALON_ID}`];
const dialect = new PgDialect();
const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
const updateWhere = () => {
  const w = f.wheres.find((x) => x.op === "update" && x.table === "salon_subscriptions");
  return w ? dialect.sqlToQuery(w.cond as SQL) : null;
};
const extendedLogs = () => h.logger.info.mock.calls.filter(([msg]) => msg === "[Admin] Salon trial extended");

async function post(body: unknown) {
  const res = await POST(createMockRequest("http://localhost:3000/api/admin/salon-trial", { method: "POST", body }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const valid = (overrides: Record<string, unknown> = {}) => ({
  salonId: SALON_ID,
  trialEndsOn: NEW_DAY,
  reason: REASON,
  ...overrides,
});

const ORIGINAL_ADMINS = process.env.ADMIN_EMAILS;

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.ADMIN_EMAILS = "admin@example.com";
  h.getSession.mockResolvedValue({ user: ADMIN });
});

afterEach(() => {
  vi.useRealTimers();
  if (ORIGINAL_ADMINS === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = ORIGINAL_ADMINS;
});

describe("dostęp: tylko administrator platformy", () => {
  it("401 bez sesji, bez bazy", async () => {
    h.getSession.mockResolvedValue(null);
    expect((await post(valid())).status).toBe(401);
    expect(f.state.transactions).toBe(0);
  });

  it("403 dla właściciela salonu spoza ADMIN_EMAILS (także salonu docelowego), bez bazy", async () => {
    h.getSession.mockResolvedValue({ user: OWNER });
    queueHappyPath();
    const { status, body } = await post(valid());
    expect(status).toBe(403);
    expect(body).toEqual({ success: false, error: "Brak uprawnień" });
    expect(f.state.transactions).toBe(0);
    expect(subWrites()).toEqual([]);
  });

  it("403 dla adresu z listy bez potwierdzonego e-maila", async () => {
    h.getSession.mockResolvedValue({ user: { ...ADMIN, emailVerified: false } });
    expect((await post(valid())).status).toBe(403);
    expect(f.log).toEqual([]);
  });

  it("403 przy pustej ADMIN_EMAILS", async () => {
    delete process.env.ADMIN_EMAILS;
    expect((await post(valid())).status).toBe(403);
    expect(f.state.transactions).toBe(0);
  });
});

describe("POST /api/admin/salon-trial — 200", () => {
  it("trwający okres: odczyty i zapis pod blokadą salonu, wiersz FOR UPDATE, zmienia tylko trial_ends_at", async () => {
    queueHappyPath();

    const { status, body } = await post(valid());

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: {
        ...SALON,
        plan: "basic",
        status: "trialing",
        trialEndsAt: NEW_END.toISOString(),
        hasStripe: false,
        hasScheduledChange: false,
        pilotEndsAt: null,
      },
    });
    expect(f.log).toEqual([
      ...LOCKED_PREFIX,
      "select",
      "for:update",
      "select",
      "update:salon_subscriptions",
      "select",
      "commit",
    ]);
    expect(subWrites()).toEqual([{ op: "update", table: "salon_subscriptions", values: { trialEndsAt: NEW_END } }]);
    expect(f.state.transactions).toBe(1);
  });

  it("data końca to ostatnia chwila wybranego dnia w Warszawie (23:59:59.999 CET)", () => {
    expect(NEW_END.toISOString()).toBe("2027-02-08T22:59:59.999Z");
  });

  it("okres próbny po terminie (bez zakupu planu) → 200: przedłużenie przywraca pełny dostęp", async () => {
    const expired = new Date("2026-12-01T10:00:00.000Z");
    queueHappyPath(currentRow({ trialEndsAt: expired }));

    const { status } = await post(valid());

    expect(status).toBe(200);
    expect(subWrites()[0]?.values).toEqual({ trialEndsAt: NEW_END });
  });

  it("okres próbny bez daty (stary wiersz) → 200", async () => {
    queueHappyPath(currentRow({ trialEndsAt: null }));
    expect((await post(valid())).status).toBe(200);
  });

  it("dawna symulacja sim_* to brak Stripe → 200", async () => {
    queueHappyPath(currentRow({ stripeSubscriptionId: "sim_123" }));
    const { status, body } = await post(valid());
    expect(status).toBe(200);
    expect(body.data).toEqual(expect.objectContaining({ hasStripe: false }));
  });

  it("zapis ma warunki: ten wiersz i salon, trialing, brak Stripe, obecna data pusta albo wcześniejsza", async () => {
    queueHappyPath();
    await post(valid());

    const q = updateWhere();
    expect(q).not.toBeNull();
    expect(q!.sql).toContain('"salon_subscriptions"."id" = $1');
    expect(q!.sql).toContain('"salon_subscriptions"."salon_id" = $2');
    expect(q!.sql).toContain('"salon_subscriptions"."status" = $3');
    expect(q!.sql).toContain(
      '("salon_subscriptions"."stripe_subscription_id" is null or starts_with("salon_subscriptions"."stripe_subscription_id", \'sim_\'))'
    );
    expect(q!.sql).toContain('("salon_subscriptions"."trial_ends_at" is null or "salon_subscriptions"."trial_ends_at" < $4)');
    expect(q!.params.slice(0, 3)).toEqual(["sub-1", SALON_ID, "trialing"]);
  });

  it("ślad: jeden log z adminUserId, salonId, starą i nową datą i powodem — bez e-maila", async () => {
    queueHappyPath();
    await post(valid());

    expect(extendedLogs()).toEqual([
      [
        "[Admin] Salon trial extended",
        {
          salonId: SALON_ID,
          adminUserId: ADMIN.id,
          from: TRIAL_ENDS.toISOString(),
          to: NEW_END.toISOString(),
          reason: REASON,
        },
      ],
    ]);
    expect(JSON.stringify(h.logger.info.mock.calls)).not.toContain(ADMIN.email);
  });

  it("powód przycięty ze spacji na brzegach", async () => {
    queueHappyPath();
    await post(valid({ reason: "   beta   " }));
    expect(extendedLogs()[0]?.[1]).toEqual(expect.objectContaining({ reason: "beta" }));
  });
});

describe("niezmienniki: tylko trialing, nie skraca, bez Stripe", () => {
  it.each([
    ["ta sama data końca", salonDayEnd(NEW_DAY)],
    ["obecny koniec później niż nowa data", new Date("2027-03-01T10:00:00.000Z")],
  ])("409 TRIAL_NOT_EXTENDED: %s → bez zapisu i bez śladu", async (_n, trialEndsAt) => {
    queueHappyPath(currentRow({ trialEndsAt }));

    const { status, body } = await post(valid());

    expect(status).toBe(409);
    expect(body.code).toBe("TRIAL_NOT_EXTENDED");
    expect(subWrites()).toEqual([]);
    expect(extendedLogs()).toEqual([]);
  });

  it.each([
    ["wiersz active (kupiony plan)", currentRow({ status: "active", trialEndsAt: null }), "NOT_IN_TRIAL"],
    ["active ze Stripe", currentRow({ status: "active", stripeSubscriptionId: "sub_live_1" }), "NOT_IN_TRIAL"],
    ["trialing ze Stripe (okres próbny w Stripe)", currentRow({ stripeSubscriptionId: "sub_live_1" }), "STRIPE_MANAGED"],
  ] as const)("409 %s → %s, bez zapisu", async (_n, row, code) => {
    queueHappyPath(row);

    const { status, body } = await post(valid());

    expect(status).toBe(409);
    expect(body.code).toBe(code);
    expect(subWrites()).toEqual([]);
    expect(extendedLogs()).toEqual([]);
  });

  it("409 STRIPE_MANAGED: tekst odmowy tej trasy (przedłużenie), nie wspólny", async () => {
    queueHappyPath(currentRow({ stripeSubscriptionId: "sub_live_1" }));
    const { body } = await post(valid());
    expect(body).toEqual({
      success: false,
      code: "STRIPE_MANAGED",
      error: "Okres próbny prowadzi Stripe, przedłużenie w panelu jest wyłączone",
    });
  });

  it("409: zapis warunkowy nie objął wiersza (pusty returning) → bez śladu", async () => {
    queueHappyPath();
    const original = f.db.transaction;
    f.db.transaction = (async (fn: (tx: unknown) => Promise<unknown>) =>
      original(async (tx) => {
        const t = tx as { update: (table: unknown) => Record<string, unknown> };
        const update = t.update.bind(t);
        t.update = (table: unknown) => {
          const chain = update(table);
          return { ...chain, set: () => ({ where: () => ({ returning: async () => [] }) }) };
        };
        return fn(t);
      })) as typeof f.db.transaction;
    try {
      const { status, body } = await post(valid());
      expect(status).toBe(409);
      expect(body.code).toBe("TRIAL_NOT_EXTENDED");
      expect(extendedLogs()).toEqual([]);
    } finally {
      f.db.transaction = original;
    }
  });

  it("po końcu przedłużonego okresu: tylko do odczytu (jak po zwykłym okresie próbnym)", () => {
    const row = {
      status: "trialing",
      planSlug: "basic",
      trialEndsAt: NEW_END,
      currentPeriodStart: null,
      currentPeriodEnd: TRIAL_ENDS,
      createdAt: new Date("2026-12-06T10:00:00.000Z"),
      pilotEndsAt: null,
    };
    expect(resolveSalonAccess([row], new Date(NEW_END.getTime() - 1))).toEqual({
      state: "trialing",
      mode: "full",
      planSlug: "basic",
      until: NEW_END,
      pilot: false,
    });
    expect(resolveSalonAccess([row], NEW_END)).toEqual({
      state: "expired",
      mode: "read_only",
      planSlug: null,
      until: null,
      pilot: false,
    });
  });
});

describe("404 / 409 demo / 503 / 500", () => {
  it("404: salon nie istnieje → bez odczytu subskrypcji", async () => {
    f.selects.push([]);
    const { status, body } = await post(valid());
    expect(status).toBe(404);
    expect(body.error).toBe("Salon nie istnieje");
    expect(f.log).toEqual([...LOCKED_PREFIX, "select", "commit"]);
  });

  it("404: salon bez bieżącej subskrypcji", async () => {
    f.selects.push([SALON], []);
    const { status, body } = await post(valid());
    expect(status).toBe(404);
    expect(body.error).toBe("Salon nie ma bieżącej subskrypcji");
    expect(subWrites()).toEqual([]);
  });

  it.each([DEMO_SALON_ID, DEMO_SALON_ID.toUpperCase()])("409 DEMO_SALON (%s) → bez transakcji", async (salonId) => {
    const { status, body } = await post(valid({ salonId }));
    expect(status).toBe(409);
    expect(body.code).toBe("DEMO_SALON");
    expect(f.state.transactions).toBe(0);
  });

  it.each(["40P01", "55P03"])("503: %s przy blokadzie → LOCK_BUSY, bez odczytu i zapisu", async (code) => {
    f.state.failNextLock = { code };
    queueHappyPath();
    const { status, body } = await post(valid());
    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expect(f.log).not.toContain("select");
    expect(f.committed).toEqual([]);
  });

  it("500: błąd bazy przy zapisie → rollback, odpowiedź bez szczegółów, bez śladu", async () => {
    f.state.failNextSubscriptionWrite = { code: "XX000" };
    queueHappyPath();
    const { status, body } = await post(valid());
    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się przedłużyć okresu próbnego" });
    expect(f.committed).toEqual([]);
    expect(f.log.at(-1)).toBe("rollback");
    expect(extendedLogs()).toEqual([]);
  });
});

describe("400: walidacja przed blokadą i bazą", () => {
  it.each([
    ["nie-JSON", "not json"],
    ["salonId nie jest UUID", valid({ salonId: "salon-1" })],
    ["brak daty", valid({ trialEndsOn: undefined })],
    ["zły format daty", valid({ trialEndsOn: "08.02.2027" })],
    ["nieistniejący dzień", valid({ trialEndsOn: "2027-02-30" })],
    ["data z godziną", valid({ trialEndsOn: "2027-02-08T10:00:00Z" })],
    ["wczoraj", valid({ trialEndsOn: "2026-12-09" })],
    ["ponad 90 dni od dziś", valid({ trialEndsOn: "2027-03-11" })],
    ["brak powodu", valid({ reason: undefined })],
    ["powód za krótki", valid({ reason: " a " })],
    ["powód za długi", valid({ reason: "x".repeat(201) })],
    ["powód z adresem e-mail", valid({ reason: "zgoda od jan@example.com" })],
    ["powód z telefonem", valid({ reason: "tel. 600 100 200" })],
    ["tablica zamiast obiektu", [SALON_ID, NEW_DAY]],
  ] as const)("%s → 400, bez transakcji", async (_n, body) => {
    const res =
      typeof body === "string"
        ? await POST(
            new Request("http://localhost:3000/api/admin/salon-trial", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body,
            })
          )
        : await POST(createMockRequest("http://localhost:3000/api/admin/salon-trial", { method: "POST", body }));

    expect(res.status).toBe(400);
    expect(f.state.transactions).toBe(0);
  });

  it.each([
    ["dziś", "2026-12-10"],
    ["dokładnie 90 dni od dziś", "2027-03-10"],
  ])("granica: %s → przechodzi walidację", async (_n, trialEndsOn) => {
    queueHappyPath(currentRow({ trialEndsAt: new Date("2026-12-01T10:00:00.000Z") }));
    expect((await post(valid({ trialEndsOn }))).status).toBe(200);
  });

  it("400 dla salonu demo ze złą datą — walidacja przed blokadą demo", async () => {
    const { status } = await post(valid({ salonId: DEMO_SALON_ID, trialEndsOn: "nie-data" }));
    expect(status).toBe(400);
  });
});
