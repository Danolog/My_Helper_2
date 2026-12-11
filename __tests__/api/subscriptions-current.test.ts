/**
 * GET /api/subscriptions/current — karta planu w panelu.
 *
 * - Listy funkcji z kodu (`src/lib/plan-features.ts`), nie z kolumny
 *   `features_json`: stare wiersze w bazie obiecują wyłączone funkcje (B9).
 * - Jeden odczyt przez repozytorium salonu: wszystkie wiersze subskrypcji
 *   salonu; karta pokazuje wiersz wybrany przez `pickSalonAccessRow`,
 *   a `access` i `effectivePlanSlug` liczy `resolveSalonAccess` na tych
 *   samych wierszach (ta sama reguła co bramki serwerowe).
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/api/subscriptions/current/route";
import { logger } from "@/lib/logger";
import { PLAN_FEATURES } from "@/lib/plan-features";
import { getSalonPlanAccess } from "@/lib/server/plan-gate";
import { getCurrentPlan, getSalonAIAccess } from "@/lib/subscription";
import type { SQL } from "drizzle-orm";

const { queue, log, mockForSalon, mockRequireAuth, mockIsAuthError, mockGetUserSalonId } = vi.hoisted(() => ({
  // Kolejne zapytania `tx.select()` zdejmują wyniki z kolejki (FIFO);
  // Error w kolejce = odrzucone zapytanie.
  queue: [] as (unknown[] | Error)[],
  // Warunki `where` i klucze `orderBy` (wyrenderowane) oraz argumenty `limit`
  // kolejnych zapytań.
  log: {
    where: [] as { sql: string; params: unknown[] }[],
    orderBy: [] as string[][],
    limit: [] as number[],
  },
  mockForSalon: vi.fn(),
  mockRequireAuth: vi.fn(),
  mockIsAuthError: vi.fn(),
  mockGetUserSalonId: vi.fn(),
}));

vi.mock("@/lib/server/repository", () => ({
  forSalon: (...args: unknown[]) => mockForSalon(...args),
}));

// Trasa nie sięga po surowe `db`; wywołanie = błąd testu.
vi.mock("@/lib/db", () => ({
  db: {
    select: () => {
      throw new Error("surowe db w trasie");
    },
  },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  isAuthError: (...args: unknown[]) => mockIsAuthError(...args),
}));

vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...args: unknown[]) => mockGetUserSalonId(...args),
}));

// Szpieg: trasa nie liczy planu przez `getCurrentPlan`. Reguła dostępu do AI
// (`aiTierFor`) zostaje prawdziwa — `aiTier` i `aiAvailable` liczy ta sama
// funkcja co bramka tras AI.
vi.mock("@/lib/subscription", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/subscription")>()),
  getCurrentPlan: vi.fn(async () => ({ slug: "basic", name: "Basic", status: "none" })),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

// Prawdziwa bramka zapisu (setup testów podmienia ją na pełny dostęp): zgodność
// `/current` z `getSalonPlanAccess` liczy się z tych samych wierszy subskrypcji.
vi.mock("@/lib/salon-write-access", async (importActual) => importActual());

// Przełącznik planów według wielkości salonu: w tym pliku domyślnie wyłączony
// (testy odczytu i kształtu odpowiedzi nie zależą od planu, a przy włączonym
// przełączniku trasa liczy jeszcze osoby salonu); stan po wdrożeniu sprawdzają
// przypadki z `planTiers.enforced = true`.
const { planTiers } = vi.hoisted(() => ({ planTiers: { enforced: false as boolean | null } }));
vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return planTiers.enforced ?? actual.PLAN_TIERS_ENFORCED;
    },
  };
});

const dialect = new PgDialect();

/**
 * Atrapa zapytania. Honoruje `limit` i filtr `status in (…)` w `where`, żeby
 * zawężenie odczytu w trasie było widoczne w wyniku tak jak w bazie.
 */
function chain() {
  let where: SQL | undefined;
  let limit: number | undefined;
  const builder: Record<string, unknown> = {};
  for (const method of ["from", "innerJoin"]) builder[method] = () => builder;
  builder.orderBy = (...keys: SQL[]) => {
    log.orderBy.push(keys.map((k) => dialect.sqlToQuery(k).sql));
    return builder;
  };
  builder.where = (cond: SQL) => {
    where = cond;
    const q = dialect.sqlToQuery(cond);
    log.where.push({ sql: q.sql, params: q.params });
    return builder;
  };
  builder.limit = (n: number) => {
    limit = n;
    log.limit.push(n);
    return builder;
  };
  builder.then = (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) => {
    const next = queue.shift() ?? [];
    if (next instanceof Error) return Promise.reject(next).then(resolve, reject);
    let rows = next;
    if (where) {
      const q = dialect.sqlToQuery(where);
      if (q.sql.includes('"salon_subscriptions"."status" in')) {
        rows = rows.filter((r) => q.params.includes((r as { subscription: { status: string } }).subscription.status));
      }
    }
    if (limit !== undefined) rows = rows.slice(0, limit);
    return Promise.resolve(rows).then(resolve, reject);
  };
  return builder;
}

const txSelect = vi.fn(() => chain());
const tx = { select: txSelect };

const NOW = new Date("2026-11-19T10:00:00.000Z");
const DAY = 86_400_000;
const ERROR_BODY = { success: false, error: "Nie udalo sie pobrac subskrypcji" };

// Brzmienie wierszy założonych przez kod sprzed B9.
const STALE = [
  "Asystent AI glosowy (odbieranie polaczen)",
  "Platnosci zadatkow (Stripe + Blik)",
  "Integracja z drukarka fiskalna",
];
const STALE_WORDS = /glosowy|Stripe \+ Blik|drukarka fiskalna/;

function planRow(slug: string, featuresJson: unknown = null) {
  return {
    id: `plan-${slug}`,
    name: slug,
    slug,
    priceMonthly: slug === "pro" ? "149.00" : "49.00",
    featuresJson,
    isActive: true,
  };
}

function subscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    salonId: "salon-1",
    planId: "plan-pro",
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}, slug = "pro", featuresJson: unknown = null) {
  return { subscription: subscriptionRow(overrides), plan: planRow(slug, featuresJson) };
}

const OLDER = new Date("2026-11-01T00:00:00.000Z");
const NEWER = new Date("2026-11-10T00:00:00.000Z");

async function body() {
  const res = await GET();
  expect(res.status).toBe(200);
  return res.json();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  queue.length = 0;
  log.where.length = 0;
  log.orderBy.length = 0;
  log.limit.length = 0;
  txSelect.mockClear();
  vi.mocked(getCurrentPlan).mockClear();
  vi.mocked(logger.error).mockClear();
  mockForSalon.mockReset().mockImplementation((salonId: string) => ({
    salonId,
    raw: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  }));
  mockRequireAuth.mockReset().mockResolvedValue({ user: { id: "user-1" } });
  mockIsAuthError.mockReset().mockReturnValue(false);
  mockGetUserSalonId.mockReset().mockResolvedValue("salon-1");
  planTiers.enforced = false;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GET /api/subscriptions/current — listy funkcji z kodu", () => {
  it("plan: zwraca listę z PLAN_FEATURES, ignorując nieaktualne features_json w bazie", async () => {
    queue.push([row({}, "pro", STALE)]);
    const b = await body();
    expect(b.plan.features).toEqual([...PLAN_FEATURES.pro]);
    expect(JSON.stringify(b)).not.toMatch(STALE_WORDS);
  });

  it("scheduledPlan: zaplanowany plan docelowy też dostaje listę z kodu", async () => {
    queue.push([row({ scheduledPlanId: "plan-basic" }, "pro", STALE)], [planRow("basic", STALE)]);
    const b = await body();
    expect(b.scheduledPlan.slug).toBe("basic");
    expect(b.scheduledPlan.features).toEqual([...PLAN_FEATURES.basic]);
    expect(JSON.stringify(b)).not.toMatch(STALE_WORDS);
  });

  it("plan spoza PLAN_FEATURES zachowuje listę z bazy", async () => {
    queue.push([row({ planId: "plan-enterprise" }, "enterprise", ["Dedykowany opiekun"])]);
    expect((await body()).plan.features).toEqual(["Dedykowany opiekun"]);
  });

  it("plan spoza PLAN_FEATURES bez listy w bazie dostaje pustą tablicę", async () => {
    queue.push([row({ planId: "plan-enterprise" }, "enterprise", null)]);
    expect((await body()).plan.features).toEqual([]);
  });
});

describe("GET /api/subscriptions/current — cena z kodu", () => {
  it("plan Pro z wierszem 149.00 → priceMonthly 79.00", async () => {
    queue.push([row({}, "pro")]);
    const b = await body();
    expect(b.plan.slug).toBe("pro");
    expect(b.plan.priceMonthly).toBe("79.00");
    expect(JSON.stringify(b.plan)).not.toContain("149");
  });

  it("scheduledPlan Pro z wierszem 149.00 → priceMonthly 79.00", async () => {
    queue.push(
      [row({ status: "trialing", trialEndsAt: new Date(NOW.getTime() + 7 * DAY), planId: "plan-basic", scheduledPlanId: "plan-pro" }, "basic")],
      [planRow("pro")],
    );
    const b = await body();
    expect(b.plan.priceMonthly).toBe("49.00");
    expect(b.scheduledPlan.slug).toBe("pro");
    expect(b.scheduledPlan.priceMonthly).toBe("79.00");
  });

  it("plan spoza PLANS zachowuje cenę z bazy", async () => {
    queue.push([{ subscription: subscriptionRow({ planId: "plan-enterprise" }), plan: { ...planRow("enterprise"), priceMonthly: "199.00" } }]);
    expect((await body()).plan.priceMonthly).toBe("199.00");
  });
});

describe("GET /api/subscriptions/current — sesja i błędy", () => {
  it("brak sesji -> 401 bez odczytu przez repozytorium salonu", async () => {
    mockRequireAuth.mockResolvedValue(Response.json({ success: false, error: "Unauthorized" }, { status: 401 }));
    mockIsAuthError.mockReturnValue(true);
    expect((await GET()).status).toBe(401);
    expect(mockForSalon).not.toHaveBeenCalled();
    expect(getCurrentPlan).not.toHaveBeenCalled();
  });

  it("użytkownik bez salonu -> 404 bez odczytu przez repozytorium salonu", async () => {
    mockGetUserSalonId.mockResolvedValue(null);
    expect((await GET()).status).toBe(404);
    expect(mockForSalon).not.toHaveBeenCalled();
    expect(getCurrentPlan).not.toHaveBeenCalled();
  });

  it("błąd odczytu (raw odrzucone) -> 500 ze stałą treścią, wpis w logu", async () => {
    mockForSalon.mockImplementation((salonId: string) => ({
      salonId,
      raw: () => Promise.reject(new Error("db down")),
    }));
    const res = await GET();
    expect(res.status).toBe(500);
    const b = await res.json();
    expect(b).toEqual(ERROR_BODY);
    expect(JSON.stringify(b)).not.toContain("db down");
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("błąd zapytania o wiersze subskrypcji -> 500 (bez awaryjnego basic)", async () => {
    queue.push(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(ERROR_BODY);
  });

  it("błąd odczytu planu docelowego -> 500", async () => {
    queue.push([row({ scheduledPlanId: "plan-basic" })], new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(ERROR_BODY);
  });
});

describe("GET /api/subscriptions/current — jeden odczyt przez repozytorium salonu", () => {
  it("forSalon raz, z salonem z sesji; getCurrentPlan nie jest wołany", async () => {
    queue.push([row()]);
    await body();
    expect(mockForSalon).toHaveBeenCalledTimes(1);
    expect(mockForSalon).toHaveBeenCalledWith("salon-1");
    expect(getCurrentPlan).not.toHaveBeenCalled();
  });

  it("brak wiersza: forSalon z salonem z sesji, getCurrentPlan nie jest wołany", async () => {
    await body();
    expect(mockForSalon).toHaveBeenCalledWith("salon-1");
    expect(getCurrentPlan).not.toHaveBeenCalled();
  });

  it("zapytanie: jawny warunek salonu, bez filtra statusu i bez limitu", async () => {
    queue.push([row()]);
    await body();
    expect(txSelect).toHaveBeenCalledTimes(1);
    expect(log.where).toEqual([{ sql: '"salon_subscriptions"."salon_id" = $1', params: ["salon-1"] }]);
    expect(log.limit).toEqual([]);
  });

  it("zapytanie: sortuje po created_at malejąco, potem po id malejąco", async () => {
    queue.push([row()]);
    await body();
    expect(log.orderBy).toEqual([
      ['"salon_subscriptions"."created_at" desc', '"salon_subscriptions"."id" desc'],
    ]);
  });
});

describe("GET /api/subscriptions/current — wiersz karty i access", () => {
  it("brak wierszy -> subscription/plan null, basic, access none/read_only", async () => {
    expect(await body()).toEqual({
      success: true,
      subscription: null,
      plan: null,
      effectivePlanSlug: "basic",
      access: { state: "none", mode: "read_only", planSlug: null, until: null, pilot: false },
      aiAvailable: false,
      aiTier: "none",
      // Przełącznik wyłączony (dziś): zakres pro w każdym stanie.
      planScope: "pro",
      employeeLimit: null,
      staffOverBasicLimit: null,
      purchaseBlockedUntil: null,
      pilotDiscount: { eligible: false, pilotEndsAt: null, until: null },
    });
  });

  it("trialing Pro w terminie -> pełny dostęp do trialEndsAt, pro", async () => {
    const ends = new Date(NOW.getTime() + 3 * DAY);
    queue.push([row({ status: "trialing", trialEndsAt: ends })]);
    const b = await body();
    expect(b.effectivePlanSlug).toBe("pro");
    expect(b.access).toEqual({ state: "trialing", mode: "full", planSlug: "pro", until: ends.toISOString(), pilot: false });
  });

  it("trialing Pro po terminie -> expired, basic; karta nadal trialing/Pro", async () => {
    queue.push([row({ status: "trialing", trialEndsAt: new Date(NOW.getTime() - DAY) })]);
    const b = await body();
    expect(b.subscription.status).toBe("trialing");
    expect(b.plan.slug).toBe("pro");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "expired", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it("trialing Pro bez daty końca -> expired, basic", async () => {
    queue.push([row({ status: "trialing" })]);
    const b = await body();
    expect(b.subscription.status).toBe("trialing");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "expired", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it("active Pro z końcem okresu -> pełny dostęp, until = currentPeriodEnd", async () => {
    const end = new Date(NOW.getTime() + 20 * DAY);
    queue.push([row({ currentPeriodEnd: end })]);
    const b = await body();
    expect(b.effectivePlanSlug).toBe("pro");
    expect(b.access).toEqual({ state: "active", mode: "full", planSlug: "pro", until: end.toISOString(), pilot: false });
  });

  it("active Pro bez końca okresu -> pełny dostęp, until null; active Basic -> basic", async () => {
    queue.push([row()]);
    const b = await body();
    expect(b.effectivePlanSlug).toBe("pro");
    expect(b.access).toEqual({ state: "active", mode: "full", planSlug: "pro", until: null, pilot: false });

    queue.push([row({ planId: "plan-basic" }, "basic")]);
    const basic = await body();
    expect(basic.effectivePlanSlug).toBe("basic");
    expect(basic.access).toEqual({ state: "active", mode: "full", planSlug: "basic", until: null, pilot: false });
  });

  it("past_due w łasce -> karta past_due, pełny dostęp do końca okresu + 7 dni, plan wiersza", async () => {
    const end = new Date(NOW.getTime() - 2 * DAY);
    queue.push([
      row({ status: "past_due", currentPeriodStart: new Date(NOW.getTime() - 32 * DAY), currentPeriodEnd: end }),
    ]);
    const b = await body();
    expect(b.subscription.status).toBe("past_due");
    expect(b.plan.slug).toBe("pro");
    expect(b.effectivePlanSlug).toBe("pro");
    expect(b.access).toEqual({
      state: "past_due",
      mode: "full",
      planSlug: "pro",
      until: new Date(end.getTime() + 7 * DAY).toISOString(),
      pilot: false,
    });
  });

  it("past_due po łasce (8 dni po końcu okresu) -> karta past_due, tylko odczyt, basic", async () => {
    queue.push([
      row({
        status: "past_due",
        currentPeriodStart: new Date(NOW.getTime() - 38 * DAY),
        currentPeriodEnd: new Date(NOW.getTime() - 8 * DAY),
      }),
    ]);
    const b = await body();
    expect(b.subscription.status).toBe("past_due");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "past_due", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it("past_due bez currentPeriodEnd (currentPeriodStart wczoraj) -> karta past_due, tylko odczyt, basic", async () => {
    queue.push([row({ status: "past_due", currentPeriodStart: new Date(NOW.getTime() - DAY) })]);
    const b = await body();
    expect(b.subscription.status).toBe("past_due");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "past_due", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it("sam canceled Pro bez końca okresu -> karta canceled/Pro, tylko odczyt, basic", async () => {
    queue.push([row({ status: "canceled", canceledAt: new Date(NOW.getTime() - DAY) })]);
    const b = await body();
    expect(b.subscription.status).toBe("canceled");
    expect(b.plan.slug).toBe("pro");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "canceled", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it("sam canceled Pro z końcem okresu w przyszłości -> karta canceled/Pro, pełny dostęp do końca okresu, pro", async () => {
    const end = new Date(NOW.getTime() + 10 * DAY);
    queue.push([row({ status: "canceled", canceledAt: new Date(NOW.getTime() - DAY), currentPeriodEnd: end })]);
    const b = await body();
    expect(b.subscription.status).toBe("canceled");
    expect(b.plan.slug).toBe("pro");
    expect(b.effectivePlanSlug).toBe("pro");
    expect(b.access).toEqual({ state: "canceled", mode: "full", planSlug: "pro", until: end.toISOString(), pilot: false });
  });

  it("sam canceled Pro po końcu okresu -> karta canceled/Pro, tylko odczyt, basic", async () => {
    queue.push([
      row({
        status: "canceled",
        canceledAt: new Date(NOW.getTime() - 10 * DAY),
        currentPeriodEnd: new Date(NOW.getTime() - DAY),
      }),
    ]);
    const b = await body();
    expect(b.subscription.status).toBe("canceled");
    expect(b.plan.slug).toBe("pro");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "canceled", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it.each([
    ["najnowszy pierwszy", "newest-first"],
    ["najstarszy pierwszy", "oldest-first"],
  ])("starszy active + nowszy canceled (%s) -> karta active, pełny dostęp", async (_n, order) => {
    const active = row({ id: "sub-active", createdAt: OLDER });
    const canceled = row({ id: "sub-canceled", status: "canceled", createdAt: NEWER });
    queue.push(order === "newest-first" ? [canceled, active] : [active, canceled]);
    const b = await body();
    expect(b.subscription.id).toBe("sub-active");
    expect(b.subscription.status).toBe("active");
    expect(b.effectivePlanSlug).toBe("pro");
    expect(b.access).toEqual({ state: "active", mode: "full", planSlug: "pro", until: null, pilot: false });
  });

  it("starszy canceled + nowszy past_due -> karta past_due", async () => {
    const end = new Date(NOW.getTime() - DAY);
    queue.push([
      row({ id: "sub-past-due", status: "past_due", currentPeriodEnd: end, createdAt: NEWER }),
      row({ id: "sub-canceled", status: "canceled", createdAt: OLDER }),
    ]);
    const b = await body();
    expect(b.subscription.id).toBe("sub-past-due");
    expect(b.access).toEqual({
      state: "past_due",
      mode: "full",
      planSlug: "pro",
      until: new Date(end.getTime() + 7 * DAY).toISOString(),
      pilot: false,
    });
  });

  it("starszy canceled + nowszy incomplete -> karta incomplete, inactive", async () => {
    queue.push([
      row({ id: "sub-incomplete", status: "incomplete", createdAt: NEWER }),
      row({ id: "sub-canceled", status: "canceled", createdAt: OLDER }),
    ]);
    const b = await body();
    expect(b.subscription.id).toBe("sub-incomplete");
    expect(b.subscription.status).toBe("incomplete");
    expect(b.effectivePlanSlug).toBe("basic");
    expect(b.access).toEqual({ state: "inactive", mode: "read_only", planSlug: null, until: null, pilot: false });
  });

  it.each([
    ["canceled pierwszy", "canceled-first"],
    ["incomplete pierwszy", "incomplete-first"],
  ])("canceled + incomplete o tym samym createdAt (%s) -> karta i access z pierwszego wiersza zapytania", async (_n, order) => {
    const canceled = row({ id: "sub-canceled", status: "canceled", createdAt: NEWER });
    const incomplete = row({ id: "sub-incomplete", status: "incomplete", createdAt: NEWER });
    queue.push(order === "canceled-first" ? [canceled, incomplete] : [incomplete, canceled]);
    const b = await body();
    if (order === "canceled-first") {
      expect(b.subscription.id).toBe("sub-canceled");
      expect(b.subscription.status).toBe("canceled");
      expect(b.access.state).toBe("canceled");
    } else {
      expect(b.subscription.id).toBe("sub-incomplete");
      expect(b.subscription.status).toBe("incomplete");
      expect(b.access.state).toBe("inactive");
    }
  });
});

describe("GET /api/subscriptions/current — scheduledPlan z wybranego wiersza", () => {
  it("wybrany wiersz z scheduledPlanId -> plan docelowy z listą z kodu, drugi odczyt w tym samym raw", async () => {
    queue.push([row({ scheduledPlanId: "plan-basic" })], [planRow("basic")]);
    const b = await body();
    expect(b.scheduledPlan).toEqual({
      id: "plan-basic",
      name: "basic",
      slug: "basic",
      priceMonthly: "49.00",
      features: [...PLAN_FEATURES.basic],
    });
    expect(txSelect).toHaveBeenCalledTimes(2);
    expect(log.where[1]).toEqual({ sql: '"subscription_plans"."id" = $1', params: ["plan-basic"] });
    expect(mockForSalon).toHaveBeenCalledTimes(1);
  });

  it("brak planu docelowego -> scheduledPlan null", async () => {
    queue.push([row({ scheduledPlanId: "plan-missing" })], []);
    expect((await body()).scheduledPlan).toBeNull();
    expect(txSelect).toHaveBeenCalledTimes(2);
  });

  it("scheduledPlanId na wierszu niewybranym -> bez drugiego odczytu, scheduledPlan null", async () => {
    queue.push(
      [
        row({ id: "sub-canceled", status: "canceled", scheduledPlanId: "plan-basic", createdAt: NEWER }),
        row({ id: "sub-active", createdAt: OLDER }),
      ],
      [planRow("basic")],
    );
    const b = await body();
    expect(b.subscription.id).toBe("sub-active");
    expect(b.scheduledPlan).toBeNull();
    expect(txSelect).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/subscriptions/current — kształt odpowiedzi", () => {
  it("klucze dokładnie dotychczasowe + access + purchaseBlockedUntil + planScope + employeeLimit + staffOverBasicLimit; until jako ISO", async () => {
    const end = new Date(NOW.getTime() + 20 * DAY);
    queue.push([row({ currentPeriodEnd: end })]);
    const b = await body();
    expect(Object.keys(b).sort()).toEqual(
      [
        "access",
        "aiAvailable",
        "aiTier",
        "effectivePlanSlug",
        "employeeLimit",
        "pilotDiscount",
        "plan",
        "planScope",
        "purchaseBlockedUntil",
        "scheduledPlan",
        "staffOverBasicLimit",
        "subscription",
        "success",
      ].sort(),
    );
    expect(Object.keys(b.subscription).sort()).toEqual(Object.keys(subscriptionRow()).sort());
    expect(Object.keys(b.plan).sort()).toEqual(["features", "id", "isActive", "name", "priceMonthly", "slug"]);
    expect(Object.keys(b.access).sort()).toEqual(["mode", "pilot", "planSlug", "state", "until"]);
    expect(b.access.until).toBe("2026-12-09T10:00:00.000Z");
  });

  it("brak wiersza: bez klucza scheduledPlan", async () => {
    const b = await body();
    expect(Object.keys(b).sort()).toEqual([
      "access",
      "aiAvailable",
      "aiTier",
      "effectivePlanSlug",
      "employeeLimit",
      "pilotDiscount",
      "plan",
      "planScope",
      "purchaseBlockedUntil",
      "staffOverBasicLimit",
      "subscription",
      "success",
    ]);
  });
});

describe("GET /api/subscriptions/current — aiAvailable (ta sama reguła co bramka AI)", () => {
  const future = new Date(NOW.getTime() + 7 * 86_400_000);
  const past = new Date(NOW.getTime() - 86_400_000);

  it("flaga wyłączona (wyłącznik AI): Pro aktywny i Basic w okresie próbnym → false", async () => {
    queue.push([row({}, "pro")]);
    expect((await body()).aiAvailable).toBe(false);
    queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")]);
    expect((await body()).aiAvailable).toBe(false);
  });

  it("flaga on: Pro aktywny, Basic w okresie próbnym i Basic opłacony → true", async () => {
    vi.stubEnv("AI_IN_PLAN", "on");
    queue.push([row({}, "pro")]);
    expect((await body()).aiAvailable).toBe(true);
    queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")]);
    expect((await body()).aiAvailable).toBe(true);
    queue.push([row({ planId: "plan-basic" }, "basic")]);
    expect((await body()).aiAvailable).toBe(true);
  });

  it("flaga on: okres próbny po terminie, anulowana po okresie, brak subskrypcji → false", async () => {
    vi.stubEnv("AI_IN_PLAN", "on");
    queue.push([row({ status: "trialing", trialEndsAt: past, planId: "plan-basic" }, "basic")]);
    expect((await body()).aiAvailable).toBe(false);
    queue.push([row({ status: "canceled", currentPeriodEnd: past }, "pro")]);
    expect((await body()).aiAvailable).toBe(false);
    const empty = await body();
    expect(empty.subscription).toBeNull();
    expect(empty.aiAvailable).toBe(false);
  });

  it("flaga z inną wartością niż dokładne \"on\" → Basic false", async () => {
    for (const value of ["ON", " on", "true", "1", ""]) {
      vi.stubEnv("AI_IN_PLAN", value);
      queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")]);
      expect((await body()).aiAvailable, JSON.stringify(value)).toBe(false);
    }
  });
});

describe("GET /api/subscriptions/current — aiTier (poziom AI, ta sama reguła co bramka AI)", () => {
  const future = new Date(NOW.getTime() + 7 * 86_400_000);
  const past = new Date(NOW.getTime() - 86_400_000);

  it("flaga wyłączona: Pro aktywny i Basic w okresie próbnym → none", async () => {
    queue.push([row({}, "pro")]);
    expect((await body()).aiTier).toBe("none");
    queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")]);
    expect((await body()).aiTier).toBe("none");
  });

  it("flaga on: Pro aktywny → full; Basic w okresie próbnym i opłacony → cheap", async () => {
    vi.stubEnv("AI_IN_PLAN", "on");
    queue.push([row({}, "pro")]);
    expect((await body()).aiTier).toBe("full");
    queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")]);
    expect((await body()).aiTier).toBe("cheap");
    queue.push([row({ planId: "plan-basic" }, "basic")]);
    expect((await body()).aiTier).toBe("cheap");
  });

  it("flaga on: okres próbny po terminie, anulowana po okresie, brak subskrypcji → none", async () => {
    vi.stubEnv("AI_IN_PLAN", "on");
    queue.push([row({ status: "trialing", trialEndsAt: past, planId: "plan-basic" }, "basic")]);
    expect((await body()).aiTier).toBe("none");
    queue.push([row({ status: "canceled", currentPeriodEnd: past }, "pro")]);
    expect((await body()).aiTier).toBe("none");
    expect((await body()).aiTier).toBe("none");
  });

  it("aiAvailable zawsze = aiTier inny niż none", async () => {
    for (const flag of ["on", "off"]) {
      vi.stubEnv("AI_IN_PLAN", flag);
      for (const slug of ["pro", "basic"] as const) {
        queue.push([row({ planId: `plan-${slug}` }, slug)]);
        const b = await body();
        expect(b.aiAvailable, `${flag}/${slug}`).toBe(b.aiTier !== "none");
      }
    }
  });
});

describe("GET /api/subscriptions/current — purchaseBlockedUntil", () => {
  // NOW = 2026-11-19T10:00:00.000Z
  const REAL_ID = "sub_test_1";

  it("canceled z prawdziwym identyfikatorem Stripe w okresie -> ISO końca okresu, równe access.until", async () => {
    queue.push([
      row({
        status: "canceled",
        stripeSubscriptionId: REAL_ID,
        currentPeriodEnd: new Date("2026-11-29T10:00:00.000Z"),
      }),
    ]);
    const b = await body();
    expect(b.purchaseBlockedUntil).toBe("2026-11-29T10:00:00.000Z");
    expect(b.purchaseBlockedUntil).toBe(b.access.until);
  });

  it("past_due w łasce z prawdziwym identyfikatorem Stripe -> ISO końca okresu + 7 dni", async () => {
    queue.push([
      row({
        status: "past_due",
        stripeSubscriptionId: REAL_ID,
        currentPeriodEnd: new Date("2026-11-17T10:00:00.000Z"),
      }),
    ]);
    const b = await body();
    expect(b.purchaseBlockedUntil).toBe("2026-11-24T10:00:00.000Z");
    expect(b.access.until).toBe("2026-11-24T10:00:00.000Z");
  });

  it("canceled z prawdziwym identyfikatorem Stripe po końcu okresu -> null", async () => {
    queue.push([
      row({
        status: "canceled",
        stripeSubscriptionId: REAL_ID,
        currentPeriodEnd: new Date("2026-11-18T10:00:00.000Z"),
      }),
    ]);
    expect((await body()).purchaseBlockedUntil).toBeNull();
  });

  it("canceled w okresie z identyfikatorem sim_… -> null przy access.until ustawionym", async () => {
    queue.push([
      row({
        status: "canceled",
        stripeSubscriptionId: "sim_sub_test_1",
        currentPeriodEnd: new Date("2026-11-29T10:00:00.000Z"),
      }),
    ]);
    const b = await body();
    expect(b.access.until).toBe("2026-11-29T10:00:00.000Z");
    expect(b.purchaseBlockedUntil).toBeNull();
  });

  it("active z prawdziwym identyfikatorem Stripe i końcem okresu w przyszłości -> null przy access.until ustawionym", async () => {
    queue.push([
      row({
        status: "active",
        stripeSubscriptionId: REAL_ID,
        currentPeriodEnd: new Date("2026-12-19T10:00:00.000Z"),
      }),
    ]);
    const b = await body();
    expect(b.access.until).toBe("2026-12-19T10:00:00.000Z");
    expect(b.purchaseBlockedUntil).toBeNull();
  });

  it("trialing w terminie bez subskrypcji Stripe -> null przy access.until ustawionym", async () => {
    queue.push([
      row({ status: "trialing", stripeSubscriptionId: null, trialEndsAt: new Date("2026-11-26T10:00:00.000Z") }),
    ]);
    const b = await body();
    expect(b.access.until).toBe("2026-11-26T10:00:00.000Z");
    expect(b.purchaseBlockedUntil).toBeNull();
  });

  it("brak wierszy -> pole obecne i równe null", async () => {
    const b = await body();
    expect(b).toHaveProperty("purchaseBlockedUntil");
    expect(b.purchaseBlockedUntil).toBeNull();
  });
});

describe("GET /api/subscriptions/current — planScope i employeeLimit (ta sama reguła co bramka planu)", () => {
  const future = new Date(NOW.getTime() + 7 * DAY);
  const past = new Date(NOW.getTime() - DAY);

  it("przełącznik wyłączony (dziś): pełny dostęp na Basic → pro bez limitu osób", async () => {
    queue.push([row({ planId: "plan-basic" }, "basic")]);
    const b = await body();
    expect(b.planScope).toBe("pro");
    expect(b.employeeLimit).toBeNull();
  });

  it("przełącznik wyłączony: okres próbny po terminie (tylko do odczytu) → pro bez limitu (zachowanie sprzed planów)", async () => {
    queue.push([row({ status: "trialing", trialEndsAt: past, planId: "plan-basic" }, "basic")]);
    const b = await body();
    expect(b.access.mode).toBe("read_only");
    expect(b.planScope).toBe("pro");
    expect(b.employeeLimit).toBeNull();
  });

  it("przełącznik włączony: okres próbny po terminie (tylko do odczytu) → basic, limit 2", async () => {
    planTiers.enforced = true;
    queue.push([row({ status: "trialing", trialEndsAt: past, planId: "plan-basic" }, "basic")]);
    const b = await body();
    expect(b.access.mode).toBe("read_only");
    expect(b.planScope).toBe("basic");
    expect(b.employeeLimit).toBe(2);
  });

  it("przełącznik wyłączony: brak subskrypcji → pro bez limitu", async () => {
    const b = await body();
    expect(b.subscription).toBeNull();
    expect(b.planScope).toBe("pro");
    expect(b.employeeLimit).toBeNull();
  });

  it("przełącznik włączony: brak subskrypcji → basic, limit 2", async () => {
    planTiers.enforced = true;
    const b = await body();
    expect(b.subscription).toBeNull();
    expect(b.planScope).toBe("basic");
    expect(b.employeeLimit).toBe(2);
  });

  it.each([
    ["okres próbny na wierszu basic", { status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic", "pro", null],
    ["Basic opłacony", { planId: "plan-basic" }, "basic", "basic", 2],
    ["Pro opłacony", {}, "pro", "pro", null],
    ["Pro anulowany przed końcem okresu", { status: "canceled", currentPeriodEnd: future }, "pro", "pro", null],
    ["Pro anulowany po końcu okresu", { status: "canceled", currentPeriodEnd: past }, "pro", "basic", 2],
    ["nieznany plan", { planId: "plan-gold" }, "gold", "basic", 2],
  ] as const)("przełącznik włączony: %s", async (_name, overrides, slug, scope, limit) => {
    planTiers.enforced = true;
    queue.push([row(overrides, slug)]);
    const b = await body();
    expect(b.planScope).toBe(scope);
    expect(b.employeeLimit).toBe(limit);
  });

  it("błąd odczytu → 500 bez pól zakresu", async () => {
    queue.push(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(ERROR_BODY);
  });
});

describe("GET /api/subscriptions/current — staffOverBasicLimit (blokada wyboru Basic przy zakupie)", () => {
  const future = new Date(NOW.getTime() + 7 * DAY);

  it("przełącznik wyłączony: null bez liczenia osób (jedno zapytanie)", async () => {
    queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")], [{ value: 5 }]);
    const b = await body();
    expect(b.staffOverBasicLimit).toBeNull();
    expect(txSelect).toHaveBeenCalledTimes(1);
  });

  it("przełącznik włączony, 3 osoby przyjmujące klientów → { staff: 3, limit: 2 }", async () => {
    planTiers.enforced = true;
    queue.push([row({ status: "trialing", trialEndsAt: future, planId: "plan-basic" }, "basic")], [{ value: 3 }]);
    const b = await body();
    expect(b.staffOverBasicLimit).toEqual({ staff: 3, limit: 2 });
    // Liczy aktywne osoby salonu z rolą inną niż recepcja (ta sama reguła co bramka limitu).
    const countWhere = log.where.at(-1)!;
    expect(countWhere.sql).toContain('"employees"."salon_id"');
    expect(countWhere.sql).toContain('"employees"."is_active"');
    expect(countWhere.sql).toContain('"employees"."role" not in');
    expect(countWhere.params).toEqual(expect.arrayContaining(["salon-1", "receptionist", "reception"]));
  });

  it("przełącznik włączony, 2 osoby (limit) → null", async () => {
    planTiers.enforced = true;
    queue.push([row({}, "pro")], [{ value: 2 }]);
    expect((await body()).staffOverBasicLimit).toBeNull();
  });

  it("przełącznik włączony, brak subskrypcji, 4 osoby → { staff: 4, limit: 2 }", async () => {
    planTiers.enforced = true;
    queue.push([], [{ value: 4 }]);
    const b = await body();
    expect(b.subscription).toBeNull();
    expect(b.staffOverBasicLimit).toEqual({ staff: 4, limit: 2 });
  });

  it("przełącznik włączony, błąd liczenia osób → 500 (jak każdy błąd odczytu)", async () => {
    planTiers.enforced = true;
    queue.push([row({}, "pro")], new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual(ERROR_BODY);
  });
});

describe("GET /api/subscriptions/current — salon pilotażowy (zgodność z bramkami serwera)", () => {
  const future = new Date(NOW.getTime() + 7 * DAY);
  const past = new Date(NOW.getTime() - DAY);

  /** Ten sam wiersz w kształcie odczytu bramek (`selectSalonAccessRows`: płaskie pola z planem). */
  function gateRow(r: ReturnType<typeof row>) {
    const s = r.subscription as ReturnType<typeof subscriptionRow> & { pilotEndsAt?: Date | null };
    return {
      planSlug: r.plan.slug,
      planName: r.plan.name,
      status: s.status,
      trialEndsAt: s.trialEndsAt,
      currentPeriodStart: s.currentPeriodStart,
      currentPeriodEnd: s.currentPeriodEnd,
      createdAt: s.createdAt,
      pilotEndsAt: s.pilotEndsAt ?? null,
    };
  }

  const CASES = {
    "pilot aktywny (okres próbny, wiersz basic)": {
      rows: () => [row({ status: "trialing", trialEndsAt: future, planId: "plan-basic", pilotEndsAt: future }, "basic")],
      expected: { pilot: true, planScope: "pro", aiTier: "full", aiPlanSlug: "pro" },
    },
    "pilot po terminie przy trwającym okresie próbnym": {
      rows: () => [row({ status: "trialing", trialEndsAt: future, planId: "plan-basic", pilotEndsAt: past }, "basic")],
      expected: { pilot: false, planScope: "pro", aiTier: "cheap", aiPlanSlug: "basic" },
    },
    "pilot po zakupie (active basic, oznaczenie zostaje na wierszu)": {
      rows: () => [
        row({ status: "active", currentPeriodEnd: future, planId: "plan-basic", pilotEndsAt: future }, "basic"),
      ],
      expected: { pilot: false, planScope: "basic", aiTier: "cheap", aiPlanSlug: "basic" },
    },
    "pilot wyłączony (pilotEndsAt null)": {
      rows: () => [row({ status: "trialing", trialEndsAt: future, planId: "plan-basic", pilotEndsAt: null }, "basic")],
      expected: { pilot: false, planScope: "pro", aiTier: "cheap", aiPlanSlug: "basic" },
    },
  } as const;

  for (const [label, { rows, expected }] of Object.entries(CASES)) {
    it(`${label}: /current = getSalonPlanAccess = getSalonAIAccess`, async () => {
      vi.stubEnv("AI_IN_PLAN", "on");
      planTiers.enforced = true;
      const source = rows();

      // /current (przy włączonym przełączniku trasa liczy jeszcze osoby salonu).
      queue.push(source, [{ count: 0 }]);
      const b = await body();
      // Bramki serwera: ten sam wiersz w kształcie ich odczytu.
      queue.push(source.map(gateRow));
      const gate = await getSalonPlanAccess("salon-1");
      queue.push(source.map(gateRow));
      const ai = await getSalonAIAccess("salon-1");

      expect(b.access.pilot).toBe(expected.pilot);
      expect(gate.access.pilot).toBe(expected.pilot);
      expect(b.planScope).toBe(expected.planScope);
      expect(gate.scope).toBe(expected.planScope);
      expect(b.aiTier).toBe(expected.aiTier);
      expect(ai.tier).toBe(expected.aiTier);
      expect(ai.planSlug).toBe(expected.aiPlanSlug);
    });
  }
});

describe("GET /api/subscriptions/current — pilotDiscount (ta sama reguła co trasa zakupu)", () => {
  // NOW = 2026-11-19T10:00:00.000Z; koniec pilotażu: ostatnia milisekunda 30.11.2026 w Warszawie.
  const PILOT_END = new Date("2026-11-30T22:59:59.999Z");
  const PILOT = { pilotEndsAt: PILOT_END, pilotSetAt: new Date("2026-10-01T09:00:00.000Z") };

  it("brak pilotażu → { eligible: false, pilotEndsAt: null, until: null }", async () => {
    queue.push([row({ status: "trialing", trialEndsAt: PILOT_END, planId: "plan-basic" }, "basic")]);
    expect((await body()).pilotDiscount).toEqual({ eligible: false, pilotEndsAt: null, until: null });
  });

  it("brak wierszy → pole obecne, bez rabatu", async () => {
    expect((await body()).pilotDiscount).toEqual({ eligible: false, pilotEndsAt: null, until: null });
  });

  it("pilotaż trwa → rabat, data końca pilotażu i koniec okna (30. dzień, koniec dnia w Warszawie) jako ISO", async () => {
    queue.push([row({ status: "trialing", trialEndsAt: PILOT_END, planId: "plan-basic", ...PILOT }, "basic")]);
    const b = await body();
    expect(b.pilotDiscount).toEqual({
      eligible: true,
      pilotEndsAt: "2026-11-30T22:59:59.999Z",
      until: "2026-12-30T22:59:59.999Z",
    });
    expect(b.access.pilot).toBe(true);
  });

  it("pilotaż po terminie, w oknie 30 dni (tylko odczyt, access.pilot false) → rabat", async () => {
    vi.setSystemTime(new Date("2026-12-30T20:00:00.000Z"));
    queue.push([row({ status: "trialing", trialEndsAt: PILOT_END, planId: "plan-basic", ...PILOT }, "basic")]);
    const b = await body();
    expect(b.access).toMatchObject({ mode: "read_only", pilot: false });
    expect(b.pilotDiscount.eligible).toBe(true);
  });

  it("31. dzień po pilotażu → bez rabatu, data końca pilotażu zostaje", async () => {
    vi.setSystemTime(new Date("2026-12-31T10:00:00.000Z"));
    queue.push([row({ status: "trialing", trialEndsAt: PILOT_END, planId: "plan-basic", ...PILOT }, "basic")]);
    expect((await body()).pilotDiscount).toEqual({
      eligible: false,
      pilotEndsAt: "2026-11-30T22:59:59.999Z",
      until: "2026-12-30T22:59:59.999Z",
    });
  });

  it("pilotaż wyłączony wcześniej: okno 30 dni od chwili wyłączenia (pilot_ends_at = wyłączenie)", async () => {
    // Wyłączenie 01.11 o 13:00 w Warszawie; NOW = 19.11 → rabat, okno do końca 01.12.
    const disabledAt = new Date("2026-11-01T12:00:00.000Z");
    queue.push([row({ status: "trialing", trialEndsAt: PILOT_END, planId: "plan-basic", ...PILOT, pilotEndsAt: disabledAt }, "basic")]);
    expect((await body()).pilotDiscount).toEqual({
      eligible: true,
      pilotEndsAt: "2026-11-01T12:00:00.000Z",
      until: "2026-12-01T22:59:59.999Z",
    });
    vi.setSystemTime(new Date("2026-12-02T10:00:00.000Z"));
    queue.push([row({ status: "trialing", trialEndsAt: PILOT_END, planId: "plan-basic", ...PILOT, pilotEndsAt: disabledAt }, "basic")]);
    expect((await body()).pilotDiscount.eligible).toBe(false);
  });

  it("po zakupie (wiersz z prawdziwą subskrypcją Stripe, oznaczenie zostaje) → bez rabatu", async () => {
    queue.push([
      row({ status: "active", stripeSubscriptionId: "sub_test_1", currentPeriodEnd: PILOT_END, planId: "plan-basic", ...PILOT }, "basic"),
    ]);
    expect((await body()).pilotDiscount.eligible).toBe(false);
  });
});
