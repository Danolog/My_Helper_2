/**
 * `/api/admin/salon-plans` — przełącznik planu salonu dla administratora
 * platformy (`ADMIN_EMAILS`).
 *
 * Prawdziwe `requirePlatformAdmin()` (atrapa tylko sesji Better Auth),
 * prawdziwe `forSalon` i blokada salonu (`withSalonSubscriptionLock`),
 * atrapa bazy z `subscription-db-fake`. Odczyt listy (wyjście systemowe) ma
 * osobny test w `__tests__/lib/system-admin-plans.test.ts`.
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET, POST } from "@/app/api/admin/salon-plans/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { createMockRequest } from "./helpers";
import type { SQL } from "drizzle-orm";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);
const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  listSalonPlansForAdmin: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.getSession } } }));
vi.mock("@/lib/server/system", () => ({ listSalonPlansForAdmin: h.listSalonPlansForAdmin }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
// Przełącznik planów według wielkości salonu: domyślnie wyłączony (jak w module).
const tiers = vi.hoisted(() => ({ enforced: false }));
vi.mock("@/lib/plan-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return tiers.enforced;
    },
  };
});

const ADMIN = { id: "admin-user-1", email: "admin@example.com", emailVerified: true };
// Właściciel salonu docelowego, ale spoza ADMIN_EMAILS.
const OWNER = { id: "owner-user-1", email: "owner@example.com", role: "owner" };
const SALON_ID = "11111111-1111-4111-8111-111111111111";
const SALON = { id: SALON_ID, name: "Salon Testowy", slug: "salon-testowy" };
const PLAN_BASIC = { id: "plan-basic", slug: "basic" };
const PLAN_PRO = { id: "plan-pro", slug: "pro" };
const TRIAL_ENDS = new Date("2026-12-10T10:00:00.000Z");

function currentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    planId: PLAN_BASIC.id,
    status: "trialing",
    trialEndsAt: TRIAL_ENDS,
    stripeSubscriptionId: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    ...overrides,
  };
}

/** Wyniki odczytów w kolejności: salon → bieżący wiersz (FOR UPDATE) → plany. */
function queueHappyPath(row = currentRow()) {
  f.selects.push([SALON], [row], [PLAN_BASIC, PLAN_PRO]);
}

// Transakcja forSalon: rola aplikacji i kontekst RLS (dwa `execute`), potem limit czekania i blokada salonu.
const LOCKED_PREFIX = ["execute", "execute", "lock_timeout", `lock:salon:${SALON_ID}`];
const dialect = new PgDialect();
const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
const updateWhere = () => {
  const w = f.wheres.find((x) => x.op === "update" && x.table === "salon_subscriptions");
  return w ? dialect.sqlToQuery(w.cond as SQL) : null;
};

async function post(body: unknown) {
  const res = await POST(
    createMockRequest("http://localhost:3000/api/admin/salon-plans", { method: "POST", body })
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function get() {
  const res = await GET();
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const ORIGINAL_ADMINS = process.env.ADMIN_EMAILS;

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  tiers.enforced = false;
  process.env.ADMIN_EMAILS = "admin@example.com";
  h.getSession.mockResolvedValue({ user: ADMIN });
});

afterEach(() => {
  if (ORIGINAL_ADMINS === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = ORIGINAL_ADMINS;
});

describe("dostęp: tylko administrator platformy", () => {
  it.each([
    ["GET", get],
    ["POST", () => post({ salonId: SALON_ID, plan: "pro" })],
  ] as const)("%s: 401 bez sesji, bez bazy", async (_m, call) => {
    h.getSession.mockResolvedValue(null);
    const { status } = await call();
    expect(status).toBe(401);
    expect(f.state.transactions).toBe(0);
    expect(h.listSalonPlansForAdmin).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", get],
    ["POST", () => post({ salonId: SALON_ID, plan: "pro" })],
  ] as const)("%s: 403 dla właściciela salonu spoza ADMIN_EMAILS (także salonu docelowego)", async (_m, call) => {
    h.getSession.mockResolvedValue({ user: OWNER });
    queueHappyPath();
    const { status } = await call();
    expect(status).toBe(403);
    expect(f.state.transactions).toBe(0);
    expect(subWrites()).toEqual([]);
    expect(h.listSalonPlansForAdmin).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", get],
    ["POST", () => post({ salonId: SALON_ID, plan: "pro" })],
  ] as const)("%s: 403 dla adresu z ADMIN_EMAILS bez potwierdzonego e-maila, bez bazy", async (_m, call) => {
    h.getSession.mockResolvedValue({ user: { ...ADMIN, emailVerified: false } });
    queueHappyPath();
    const { status, body } = await call();
    expect(status).toBe(403);
    expect(body).toEqual({ success: false, error: "Brak uprawnień" });
    expect(f.state.transactions).toBe(0);
    expect(f.log).toEqual([]);
    expect(subWrites()).toEqual([]);
    expect(h.listSalonPlansForAdmin).not.toHaveBeenCalled();
  });

  it("403 przy pustej ADMIN_EMAILS — także dla adresu, który byłby na liście", async () => {
    delete process.env.ADMIN_EMAILS;
    queueHappyPath();
    expect((await post({ salonId: SALON_ID, plan: "pro" })).status).toBe(403);
    expect(f.state.transactions).toBe(0);
  });

  it("e-mail z listy bez rozróżniania wielkości liter i spacji → dostęp", async () => {
    process.env.ADMIN_EMAILS = " Admin@Example.com ,other@example.com";
    h.listSalonPlansForAdmin.mockResolvedValue([]);
    expect((await get()).status).toBe(200);
  });
});

describe("GET /api/admin/salon-plans", () => {
  it("200: lista z wyjścia systemowego", async () => {
    const entry = {
      ...SALON,
      plan: "basic",
      status: "trialing",
      trialEndsAt: TRIAL_ENDS,
      hasStripe: false,
      hasScheduledChange: false,
    };
    h.listSalonPlansForAdmin.mockResolvedValue([entry]);

    const { status, body } = await get();

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: [{ ...entry, trialEndsAt: TRIAL_ENDS.toISOString() }],
      count: 1,
    });
  });

  it("500: błąd bazy → ogólny komunikat, bez szczegółów błędu", async () => {
    h.listSalonPlansForAdmin.mockRejectedValue(
      Object.assign(new Error("connection refused at db.internal"), { code: "ECONNREFUSED" })
    );

    const { status, body } = await get();

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się pobrać listy salonów" });
  });
});

describe("POST /api/admin/salon-plans — zmiana planu", () => {
  it("200: Basic → Pro; odczyty i zapis pod blokadą salonu, wiersz FOR UPDATE, zmienia tylko plan_id", async () => {
    queueHappyPath();

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: {
        ...SALON,
        plan: "pro",
        status: "trialing",
        trialEndsAt: TRIAL_ENDS.toISOString(),
        hasStripe: false,
        hasScheduledChange: false,
      },
    });
    expect(f.log).toEqual([
      ...LOCKED_PREFIX,
      "select",
      "for:update",
      "select",
      "select",
      "update:salon_subscriptions",
      "commit",
    ]);
    // Status, trial_ends_at i okres nie są w zapisie.
    expect(subWrites()).toEqual([{ op: "update", table: "salon_subscriptions", values: { planId: PLAN_PRO.id } }]);
    expect(f.state.transactions).toBe(1);
  });

  it.each(["pro", "basic"] as const)(
    "przełączenie na %s nie zmienia opcji podsumowania wizyty: jedyny zapis to plan_id w salon_subscriptions",
    async (plan) => {
      queueHappyPath(currentRow({ planId: plan === "pro" ? PLAN_BASIC.id : PLAN_PRO.id }));

      expect((await post({ salonId: SALON_ID, plan })).status).toBe(200);

      // Żadnego zapisu do `salons` (tam jest settingsJson z opcją).
      expect(f.committed.map((w) => w.table)).toEqual(["salon_subscriptions"]);
      expect(JSON.stringify(f.committed)).not.toMatch(/aiVisitSummary|settings/i);
    }
  );

  it("200: Pro → Basic (drugi kierunek), status active zostaje", async () => {
    queueHappyPath(currentRow({ planId: PLAN_PRO.id, status: "active", trialEndsAt: null }));

    const { status, body } = await post({ salonId: SALON_ID, plan: "basic" });

    expect(status).toBe(200);
    expect(body.data).toEqual(expect.objectContaining({ plan: "basic", status: "active", trialEndsAt: null }));
    expect(subWrites()[0]?.values).toEqual({ planId: PLAN_BASIC.id });
  });

  it("zapis ma warunki: ten wiersz i salon, brak Stripe (null albo sim_*), plan różny od docelowego", async () => {
    queueHappyPath();
    await post({ salonId: SALON_ID, plan: "pro" });

    const q = updateWhere();
    expect(q).not.toBeNull();
    expect(q!.sql).toContain('"salon_subscriptions"."id" = $1');
    expect(q!.sql).toContain('"salon_subscriptions"."salon_id" = $2');
    expect(q!.sql).toContain(
      '("salon_subscriptions"."stripe_subscription_id" is null or starts_with("salon_subscriptions"."stripe_subscription_id", \'sim_\'))'
    );
    expect(q!.sql).not.toContain("scheduled_plan_id");
    expect(q!.sql).toContain('"salon_subscriptions"."plan_id" <> $3');
    expect(q!.params).toEqual(["sub-1", SALON_ID, PLAN_PRO.id]);
  });

  it.each([
    ["plan i data", { scheduledPlanId: PLAN_BASIC.id, scheduledChangeAt: new Date("2026-12-31T00:00:00.000Z") }],
    ["sam plan", { scheduledPlanId: PLAN_BASIC.id, scheduledChangeAt: null }],
    ["sama data", { scheduledPlanId: null, scheduledChangeAt: new Date("2026-12-31T00:00:00.000Z") }],
  ])("200: wiersz bez Stripe z zaplanowaną zmianą (%s) → plan zmieniony, oba pola wyczyszczone w tym samym zapisie", async (_n, scheduled) => {
    queueHappyPath(currentRow({ planId: PLAN_PRO.id, status: "active", trialEndsAt: null, ...scheduled }));

    const { status, body } = await post({ salonId: SALON_ID, plan: "basic" });

    expect(status).toBe(200);
    expect(body.data).toEqual(expect.objectContaining({ plan: "basic", hasScheduledChange: false, hasStripe: false }));
    expect(subWrites()).toEqual([
      {
        op: "update",
        table: "salon_subscriptions",
        values: { planId: PLAN_BASIC.id, scheduledPlanId: null, scheduledChangeAt: null },
      },
    ]);
    expect(h.logger.info).toHaveBeenCalledWith("[Admin] Salon plan changed", {
      salonId: SALON_ID,
      from: "pro",
      to: "basic",
      adminUserId: ADMIN.id,
      clearedScheduledChange: true,
    });
  });

  it("200: dawna symulacja sim_* to brak Stripe → plan zmieniony", async () => {
    queueHappyPath(currentRow({ stripeSubscriptionId: "sim_123", status: "active", trialEndsAt: null }));

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(200);
    expect(body.data).toEqual(expect.objectContaining({ plan: "pro", hasStripe: false }));
    expect(subWrites()[0]?.values).toEqual({ planId: PLAN_PRO.id });
  });

  it("odczyt bieżącego wiersza: salon z ciała i tylko statusy trialing/active", async () => {
    queueHappyPath();
    await post({ salonId: SALON_ID, plan: "pro" });

    const sub = f.wheres.find((x) => x.op === "select" && x.table === "salon_subscriptions");
    const q = dialect.sqlToQuery(sub!.cond as SQL);
    expect(q.sql).toContain('"salon_subscriptions"."status" in ($2, $3)');
    expect(q.params).toEqual([SALON_ID, "trialing", "active"]);
  });

  it("ślad: jeden log [Admin] Salon plan changed z salonId, from, to, adminUserId — bez e-maila", async () => {
    queueHappyPath();
    await post({ salonId: SALON_ID, plan: "pro" });

    const changes = h.logger.info.mock.calls.filter(([msg]) => msg === "[Admin] Salon plan changed");
    expect(changes).toEqual([
      ["[Admin] Salon plan changed", { salonId: SALON_ID, from: "basic", to: "pro", adminUserId: ADMIN.id }],
    ]);
    expect(JSON.stringify(h.logger.info.mock.calls)).not.toContain(ADMIN.email);
  });

  it("podwójne kliknięcie: drugie żądanie widzi już plan docelowy → 409 ALREADY_ON_PLAN, bez drugiego zapisu", async () => {
    queueHappyPath();
    expect((await post({ salonId: SALON_ID, plan: "pro" })).status).toBe(200);

    // Drugie żądanie czeka na blokadę salonu i czyta wiersz po zatwierdzeniu pierwszego.
    queueHappyPath(currentRow({ planId: PLAN_PRO.id }));
    const second = await post({ salonId: SALON_ID, plan: "pro" });

    expect(second.status).toBe(409);
    expect(second.body.code).toBe("ALREADY_ON_PLAN");
    expect(subWrites()).toHaveLength(1);
    expect(h.logger.info.mock.calls.filter(([msg]) => msg === "[Admin] Salon plan changed")).toHaveLength(1);
  });

  it.each([
    ["subskrypcja ze Stripe", currentRow({ stripeSubscriptionId: "sub_live_1", status: "active" }), "pro", "STRIPE_MANAGED"],
    [
      "subskrypcja ze Stripe z zaplanowaną zmianą",
      currentRow({ stripeSubscriptionId: "sub_live_1", status: "active", planId: PLAN_PRO.id, scheduledPlanId: PLAN_BASIC.id }),
      "basic",
      "STRIPE_MANAGED",
    ],
    ["plan już docelowy z zaplanowaną zmianą", currentRow({ scheduledPlanId: PLAN_PRO.id }), "basic", "ALREADY_ON_PLAN"],
    ["plan już docelowy", currentRow(), "basic", "ALREADY_ON_PLAN"],
  ] as const)("409: %s → bez zapisu i bez śladu zmiany", async (_n, row, plan, code) => {
    queueHappyPath(row);

    const { status, body } = await post({ salonId: SALON_ID, plan });

    expect(status).toBe(409);
    expect(body.code).toBe(code);
    expect(subWrites()).toEqual([]);
    expect(h.logger.info).not.toHaveBeenCalledWith("[Admin] Salon plan changed", expect.anything());
  });

  it("409: zapis warunkowy nie objął wiersza (pusty returning) → bez śladu zmiany", async () => {
    queueHappyPath();
    const original = f.db.transaction;
    // Atrapa zwraca wiersz przy każdym update — tu symulujemy wynik pusty z warunków w WHERE.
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
      const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });
      expect(status).toBe(409);
      expect(body.code).toBe("ALREADY_ON_PLAN");
      expect(h.logger.info).not.toHaveBeenCalledWith("[Admin] Salon plan changed", expect.anything());
    } finally {
      f.db.transaction = original;
    }
  });

  it("404: salon nie istnieje → bez odczytu subskrypcji i zapisu", async () => {
    f.selects.push([]);

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(404);
    expect(body.error).toBe("Salon nie istnieje");
    expect(f.log).toEqual([...LOCKED_PREFIX, "select", "commit"]);
    expect(subWrites()).toEqual([]);
  });

  it("404: salon bez bieżącej subskrypcji (np. tylko canceled)", async () => {
    f.selects.push([SALON], []);

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(404);
    expect(body.error).toBe("Salon nie ma bieżącej subskrypcji");
    expect(subWrites()).toEqual([]);
  });

  it.each([
    ["nie-JSON", "not json"],
    ["salonId nie jest UUID", { salonId: "salon-1", plan: "pro" }],
    ["plan spoza listy", { salonId: SALON_ID, plan: "enterprise" }],
    ["brak planu", { salonId: SALON_ID }],
    ["brak salonId", { plan: "pro" }],
    ["tablica zamiast obiektu", [SALON_ID, "pro"]],
  ] as const)("400: %s → bez transakcji", async (_n, body) => {
    const res =
      typeof body === "string"
        ? await POST(
            new Request("http://localhost:3000/api/admin/salon-plans", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body,
            })
          )
        : await POST(createMockRequest("http://localhost:3000/api/admin/salon-plans", { method: "POST", body }));

    expect(res.status).toBe(400);
    expect(f.state.transactions).toBe(0);
  });

  it("500: błąd bazy przy zapisie → rollback, odpowiedź bez szczegółów", async () => {
    f.state.failNextSubscriptionWrite = { code: "XX000" };
    queueHappyPath();

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się zmienić planu" });
    expect(f.committed).toEqual([]);
    expect(f.log.at(-1)).toBe("rollback");
    expect(h.logger.info).not.toHaveBeenCalledWith("[Admin] Salon plan changed", expect.anything());
  });

  it("500: plan docelowy nie istnieje w katalogu planów → bez zapisu", async () => {
    f.selects.push([SALON], [currentRow()], [PLAN_BASIC]);

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Nie udało się zmienić planu" });
    expect(f.committed).toEqual([]);
  });

  it.each([
    ["id salonu demo", DEMO_SALON_ID],
    ["id salonu demo wielkimi literami", DEMO_SALON_ID.toUpperCase()],
  ])("409 DEMO_SALON: %s → bez transakcji, odczytu, zapisu i śladu zmiany", async (_n, salonId) => {
    queueHappyPath();

    const { status, body } = await post({ salonId, plan: "basic" });

    expect(status).toBe(409);
    expect(body).toEqual({
      success: false,
      code: "DEMO_SALON",
      error: "Salon demonstracyjny ma stały plan, zmiana jest wyłączona",
    });
    expect(f.state.transactions).toBe(0);
    expect(f.log).toEqual([]);
    expect(subWrites()).toEqual([]);
    expect(h.logger.info).not.toHaveBeenCalledWith("[Admin] Salon plan changed", expect.anything());
  });

  it.each([
    ["401 bez sesji", null, 401],
    ["403 dla właściciela spoza ADMIN_EMAILS", { user: OWNER }, 403],
  ] as const)("salon demo: %s — dostęp sprawdzany przed blokadą demo", async (_n, session, expected) => {
    h.getSession.mockResolvedValue(session);

    const { status, body } = await post({ salonId: DEMO_SALON_ID, plan: "basic" });

    expect(status).toBe(expected);
    expect(body.code).not.toBe("DEMO_SALON");
    expect(f.state.transactions).toBe(0);
  });

  it("salon demo: 400 przy złym planie — walidacja przed blokadą demo", async () => {
    const { status } = await post({ salonId: DEMO_SALON_ID, plan: "enterprise" });
    expect(status).toBe(400);
    expect(f.state.transactions).toBe(0);
  });

  it.each(["40P01", "55P03"])("503: %s przy blokadzie → LOCK_BUSY, bez odczytu i zapisu", async (code) => {
    f.state.failNextLock = { code };
    queueHappyPath();

    const { status, body } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expect(f.log).not.toContain("select");
    expect(f.committed).toEqual([]);
  });
});

describe("POST /api/admin/salon-plans — zmiana na Basic a limit osób (przełącznik planów włączony)", () => {
  beforeEach(() => {
    tiers.enforced = true;
  });

  it("Pro → Basic przy 3 osobach przyjmujących klientów → 409 EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN, plan bez zmian", async () => {
    queueHappyPath(currentRow({ planId: PLAN_PRO.id, status: "active", trialEndsAt: null }));
    f.selects.push([{ value: 3 }]);

    const { status, body } = await post({ salonId: SALON_ID, plan: "basic" });

    expect(status).toBe(409);
    expect(body).toEqual({
      success: false,
      code: "EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN",
      staff: 3,
      limit: 2,
      error:
        "Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich teraz 3. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach.",
    });
    expect(subWrites()).toEqual([]);
    // Liczenie pod blokadą subskrypcji i pod blokadą limitu osób (ta sama co
    // przy dodaniu osoby), po odczycie planów, przed zapisem.
    expect(f.log).toEqual([
      ...LOCKED_PREFIX,
      "select",
      "for:update",
      "select",
      "select",
      `lock:employee_slots:${SALON_ID}`,
      "select",
      "commit",
    ]);
  });

  it("Pro → Basic przy 2 osobach → 200", async () => {
    queueHappyPath(currentRow({ planId: PLAN_PRO.id, status: "active", trialEndsAt: null }));
    f.selects.push([{ value: 2 }]);

    const { status } = await post({ salonId: SALON_ID, plan: "basic" });

    expect(status).toBe(200);
    expect(subWrites()).toEqual([{ op: "update", table: "salon_subscriptions", values: { planId: PLAN_BASIC.id } }]);
    // Równoległe dodanie osoby (ta sama blokada) czeka do końca zmiany planu
    // i czyta już zakres Basic.
    const lockAt = f.log.indexOf(`lock:employee_slots:${SALON_ID}`);
    expect(lockAt).toBeGreaterThan(-1);
    expect(lockAt).toBeLessThan(f.log.indexOf("update:salon_subscriptions"));
  });

  it("Basic → Pro → 200 bez liczenia osób (Pro bez limitu)", async () => {
    queueHappyPath();

    const { status } = await post({ salonId: SALON_ID, plan: "pro" });

    expect(status).toBe(200);
    expect(f.log).toEqual([
      ...LOCKED_PREFIX,
      "select",
      "for:update",
      "select",
      "select",
      "update:salon_subscriptions",
      "commit",
    ]);
  });

  it("przełącznik wyłączony: Pro → Basic bez liczenia osób → 200", async () => {
    tiers.enforced = false;
    queueHappyPath(currentRow({ planId: PLAN_PRO.id, status: "active", trialEndsAt: null }));

    const { status } = await post({ salonId: SALON_ID, plan: "basic" });

    expect(status).toBe(200);
    expect(f.log.filter((x) => x === "select")).toHaveLength(3);
    expect(f.log.filter((x) => x.startsWith("lock:employee_slots"))).toEqual([]);
  });
});
