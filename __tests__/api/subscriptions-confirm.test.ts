/**
 * POST /api/subscriptions/confirm — potwierdzenie opłaconego Checkoutu (T3).
 *
 * Kontrakt (recenzja i audyt bezpieczeństwa, P2 po #37):
 * - salon z sesji; `metadata.salonId` innego salonu → 403, zero odczytów
 *   płatności i zero zapisów (dawniej metadata wygrywała z sesją),
 * - brak `metadata.salonId` → 400 (bez cichego zastępstwa salonem z sesji),
 * - tylko `mode === "subscription"` z prawdziwą subskrypcją Stripe
 *   (bez zmyślonego `stripe_sub_${Date.now()}`),
 * - okres z `current_period_*` Stripe, nie „teraz + miesiąc”,
 * - idempotencja zawężona do salonu; wyścig z webhookiem (konflikt na
 *   unikalnym indeksie) → alreadyConfirmed, transakcja wycofana, bez duplikatu,
 * - trial → płatny plan: wiersz `trialing` przechodzi w `active`, bez drugiego
 *   wiersza; inne wiersze `trialing` salonu są zamykane,
 * - salon płacący już za INNĄ subskrypcję Stripe → 409, bez nadpisania,
 * - kwota i waluta wpisu płatności z `amount_total` i `currency` sesji; ich
 *   brak albo wartości nie do przeliczenia → 502 STRIPE_AMOUNT_MISSING bez
 *   transakcji i bez odczytu subskrypcji Stripe.
 * Bez Stripe → 503 STRIPE_UNAVAILABLE (bez zmian od #37).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "@/app/api/subscriptions/confirm/route";
import { logger } from "@/lib/logger";
import { subscriptionPayments } from "@/lib/schema";
import { STRIPE_LOCKED_READ_OPTIONS } from "@/lib/subscription-locks";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);

const { mockRequireAuth, mockIsAuthError, mockGetUserSalonId, mockGetStripe } = vi.hoisted(() => ({
  mockRequireAuth: vi.fn(),
  mockIsAuthError: vi.fn(),
  mockGetUserSalonId: vi.fn(),
  mockGetStripe: vi.fn(),
}));

const { eqCalls } = vi.hoisted(() => ({ eqCalls: [] as unknown[][] }));
// Prawdziwe drizzle; zapisujemy tylko argumenty eq(), żeby sprawdzić zawężenie
// idempotencji do salonu (atrapa bazy nie wykonuje WHERE).
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: (...args: Parameters<typeof actual.eq>) => {
      eqCalls.push(args);
      return actual.eq(...args);
    },
  };
});

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  isAuthError: (...args: unknown[]) => mockIsAuthError(...args),
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...args: unknown[]) => mockGetUserSalonId(...args),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// Atrapa klienta Stripe — zero wywołań sieciowych.
vi.mock("@/lib/stripe", () => ({
  getStripe: (...a: unknown[]) => mockGetStripe(...a),
}));
// Zakup planu: przełącznik testu zamiast stałej z modułu (domyślnie otwarty,
// żeby dotychczasowe przypadki nie dostawały logu zamkniętego zakupu); reszta modułu prawdziwa.
const { purchase } = vi.hoisted(() => ({ purchase: { open: true } }));
vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isPlanPurchaseOpen: () => purchase.open,
}));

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

const PLAN_PRO = { id: "plan-pro", name: "Pro", slug: "pro", priceMonthly: "149.00", isActive: true };
const PLAN_BASIC = { id: "plan-basic", name: "Basic", slug: "basic", priceMonthly: "49.00", isActive: true };
// Okres ze Stripe celowo NIE jest „teraz + miesiąc”.
const PERIOD_START = 1783296000; // 2026-07-06T00:00:00Z
const PERIOD_END = 1785888000; // 2026-08-05T00:00:00Z

function checkoutSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_test_123",
    mode: "subscription",
    payment_status: "paid",
    amount_total: 14900,
    currency: "pln",
    metadata: { salonId: "salon-1", planId: PLAN_PRO.id },
    customer: "cus_1",
    subscription: {
      id: "sub_1",
      items: { data: [{ current_period_start: PERIOD_START, current_period_end: PERIOD_END }] },
    },
    ...overrides,
  };
}

let retrieveSession: ReturnType<typeof vi.fn>;
let retrieveSubscription: ReturnType<typeof vi.fn>;

/**
 * Subskrypcja jest zawsze pobierana świeżo ze Stripe; domyślnie zwraca obiekt
 * z sesji ze statusem `active`.
 */
function withStripe(session: { subscription?: unknown }, stripeStatus = "active") {
  retrieveSession = vi.fn().mockResolvedValue(session);
  const sub = session.subscription;
  retrieveSubscription = vi
    .fn()
    .mockResolvedValue(
      sub && typeof sub === "object" ? { status: stripeStatus, ...sub } : undefined
    );
  mockGetStripe.mockReturnValue({
    checkout: { sessions: { retrieve: retrieveSession } },
    subscriptions: { retrieve: retrieveSubscription },
  });
}

async function confirm(body: unknown = { sessionId: "cs_test_123" }) {
  const res = await POST(
    new Request("http://localhost/api/subscriptions/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, body: await res.json() };
}

const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
const paymentWrites = () => f.committed.filter((w) => w.table === "subscription_payments");

/** Zero zapisów (odczyt Stripe jest w transakcji pod blokadą, więc ona może być — pusta). */
function expectNoWrites() {
  expect(f.committed).toEqual([]);
  expect(f.log.filter((e) => e.startsWith("insert:") || e.startsWith("update:"))).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  eqCalls.length = 0;
  purchase.open = true;
  tiers.enforced = false;
  mockRequireAuth.mockResolvedValue({ user: { id: "owner-1" } });
  mockIsAuthError.mockReturnValue(false);
  mockGetUserSalonId.mockResolvedValue("salon-1");
  mockGetStripe.mockReturnValue(null);
});

describe("POST /api/subscriptions/confirm — 200", () => {
  it("nowa subskrypcja: okres ze Stripe, płatność z id sesji i salonem", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], []); // brak płatności, plan, brak wierszy salonu

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.alreadyConfirmed).toBeUndefined();
    expect(body.plan).toEqual(expect.objectContaining({ slug: "pro" }));
    expect(subWrites()).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({
          salonId: "salon-1",
          planId: PLAN_PRO.id,
          status: "active",
          stripeSubscriptionId: "sub_1",
          stripeCustomerId: "cus_1",
          currentPeriodStart: new Date(PERIOD_START * 1000),
          currentPeriodEnd: new Date(PERIOD_END * 1000),
        }),
      }),
    ]);
    expect(paymentWrites()).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({
          salonId: "salon-1",
          stripePaymentIntentId: "cs_test_123",
          amount: "149.00",
          status: "succeeded",
        }),
      }),
    ]);
  });

  it("okres ze starszego formatu API (current_period_* na subskrypcji)", async () => {
    withStripe(
      checkoutSession({
        subscription: { id: "sub_1", current_period_start: PERIOD_START, current_period_end: PERIOD_END },
      })
    );
    f.selects.push([], [PLAN_PRO], []);
    expect((await confirm()).status).toBe(200);
    expect(subWrites()[0]?.values.currentPeriodEnd).toEqual(new Date(PERIOD_END * 1000));
  });

  it("subskrypcja jako id (bez expand) → pobrana ze Stripe", async () => {
    withStripe(checkoutSession({ subscription: "sub_1" }));
    retrieveSubscription.mockResolvedValue({
      id: "sub_1",
      status: "active",
      items: { data: [{ current_period_start: PERIOD_START, current_period_end: PERIOD_END }] },
    });
    f.selects.push([], [PLAN_PRO], []);
    expect((await confirm()).status).toBe(200);
    expect(retrieveSubscription).toHaveBeenCalledWith("sub_1", {}, STRIPE_LOCKED_READ_OPTIONS);
  });

  it("trial → płatny plan: ten sam wiersz przechodzi w active, bez drugiego wiersza", async () => {
    withStripe(checkoutSession());
    const trial = { id: "sub-trial", salonId: "salon-1", status: "trialing", stripeSubscriptionId: null };
    f.selects.push([], [PLAN_PRO], [trial]);

    expect((await confirm()).status).toBe(200);
    expect(subWrites()).toEqual([
      expect.objectContaining({
        op: "update",
        values: expect.objectContaining({ status: "active", trialEndsAt: null, stripeSubscriptionId: "sub_1" }),
      }),
    ]);
    expect(subWrites().some((w) => w.op === "insert")).toBe(false);
  });

  it("aktywny wiersz + zaległe wiersze trialing: aktywny zaktualizowany, trialing zamknięte", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], [
      { id: "sub-active", status: "active", stripeSubscriptionId: null },
      { id: "sub-trial", status: "trialing", stripeSubscriptionId: null },
    ]);

    expect((await confirm()).status).toBe(200);
    expect(subWrites().map((w) => [w.op, w.values.status])).toEqual([
      ["update", "active"],
      ["update", "canceled"],
    ]);
  });

  it("aktywny wiersz z zaplanowaną zmianą planu: zakup czyści scheduledPlanId i scheduledChangeAt", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], [
      {
        id: "sub-active",
        salonId: "salon-1",
        planId: "plan-basic",
        status: "active",
        stripeSubscriptionId: null,
        scheduledPlanId: "plan-basic",
        scheduledChangeAt: new Date(Date.now() - 86_400_000),
      },
    ]);

    expect((await confirm()).status).toBe(200);
    expect(subWrites()).toEqual([
      expect.objectContaining({
        op: "update",
        values: expect.objectContaining({
          planId: PLAN_PRO.id,
          stripeSubscriptionId: "sub_1",
          scheduledPlanId: null,
          scheduledChangeAt: null,
        }),
      }),
    ]);
  });

  it("nowy wiersz: zaplanowana zmiana planu jawnie pusta", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], []);
    expect((await confirm()).status).toBe(200);
    expect(subWrites()[0]?.values).toEqual(
      expect.objectContaining({ scheduledPlanId: null, scheduledChangeAt: null })
    );
  });

  it("aktywny wiersz z dawnej symulacji (sim_) zostaje zastąpiony prawdziwą subskrypcją", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], [{ id: "sub-sim", status: "active", stripeSubscriptionId: "sim_123" }]);
    expect((await confirm()).status).toBe(200);
    expect(subWrites()[0]?.values.stripeSubscriptionId).toBe("sub_1");
  });

  it("idempotencja: sesja już potwierdzona w tym salonie → alreadyConfirmed, bez transakcji", async () => {
    withStripe(checkoutSession());
    f.selects.push([{ id: "pay-1", subscriptionId: "sub-1", salonId: "salon-1" }], [{ id: "sub-1" }]);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body).toEqual({ success: true, alreadyConfirmed: true, subscription: { id: "sub-1" } });
    expectNoWrites();
  });

  it("idempotencja zawężona do salonu: szukamy płatności po id sesji I salonie", async () => {
    withStripe(checkoutSession());
    f.selects.push([{ id: "pay-1", subscriptionId: "sub-1" }], [{ id: "sub-1" }]);
    await confirm();
    expect(eqCalls).toEqual(
      expect.arrayContaining([
        [subscriptionPayments.stripePaymentIntentId, "cs_test_123"],
        [subscriptionPayments.salonId, "salon-1"],
      ])
    );
  });

  it("wyścig z webhookiem: konflikt na płatności → alreadyConfirmed, transakcja wycofana", async () => {
    withStripe(checkoutSession());
    f.state.paymentInsertResult = []; // ON CONFLICT DO NOTHING nic nie wstawił
    f.selects.push([], [PLAN_PRO], [], [{ id: "pay-w", subscriptionId: "sub-w" }], [{ id: "sub-w" }]);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body).toEqual({ success: true, alreadyConfirmed: true, subscription: { id: "sub-w" } });
    expect(f.state.rolledBack).toBe(1);
    expect(f.committed).toEqual([]);
  });

  it("wyścig na unikalnym indeksie wiersza subskrypcji (23505) → alreadyConfirmed", async () => {
    withStripe(checkoutSession());
    f.state.failNextSubscriptionWrite = { code: "23505" };
    f.selects.push([], [PLAN_PRO], [], [{ id: "pay-w", subscriptionId: "sub-w" }], [{ id: "sub-w" }]);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body.alreadyConfirmed).toBe(true);
    expect(f.committed).toEqual([]);
  });
});

describe("POST /api/subscriptions/confirm — 400/401/403/404/409", () => {
  it("403: metadata.salonId innego salonu — przed odczytem płatności, zero zapisów", async () => {
    withStripe(checkoutSession({ metadata: { salonId: "salon-B", planId: PLAN_PRO.id } }));
    f.selects.push([{ id: "pay-B", subscriptionId: "sub-B" }], [{ id: "sub-B" }]);

    const { status, body } = await confirm();

    expect(status).toBe(403);
    expect(body.code).toBe("SALON_MISMATCH");
    expect(body).not.toHaveProperty("subscription");
    expect(f.selects).toHaveLength(2); // nikt nie zapytał o płatności salonu B
    expectNoWrites();
  });

  it("400: brak metadata.salonId — bez cichego zastępstwa salonem z sesji", async () => {
    withStripe(checkoutSession({ metadata: { planId: PLAN_PRO.id } }));
    const { status, body } = await confirm();
    expect(status).toBe(400);
    expect(body.code).toBe("MISSING_SALON");
    expectNoWrites();
  });

  it("400: sesja w trybie payment (np. zadatek) nie daje planu", async () => {
    withStripe(checkoutSession({ mode: "payment" }));
    const { status, body } = await confirm();
    expect(status).toBe(400);
    expect(body.code).toBe("INVALID_SESSION_MODE");
    expectNoWrites();
  });

  it("400: sesja nieopłacona", async () => {
    withStripe(checkoutSession({ payment_status: "unpaid" }));
    expect((await confirm()).status).toBe(400);
    expectNoWrites();
  });

  it("400: brak subskrypcji Stripe w sesji — bez zmyślonego identyfikatora", async () => {
    withStripe(checkoutSession({ subscription: null }));
    f.selects.push([], [PLAN_PRO]);
    const { status, body } = await confirm();
    expect(status).toBe(400);
    expect(body.code).toBe("MISSING_SUBSCRIPTION");
    expectNoWrites();
  });

  it("400: brak planId w sesji", async () => {
    withStripe(checkoutSession({ metadata: { salonId: "salon-1" } }));
    f.selects.push([]);
    expect((await confirm()).status).toBe(400);
    expectNoWrites();
  });

  it("400: brak sessionId", async () => {
    expect((await confirm({})).status).toBe(400);
    expectNoWrites();
  });

  it("401: niezalogowany", async () => {
    mockRequireAuth.mockResolvedValue(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }));
    mockIsAuthError.mockReturnValue(true);
    expect((await confirm()).status).toBe(401);
    expectNoWrites();
  });

  it("404: brak salonu", async () => {
    mockGetUserSalonId.mockResolvedValue(null);
    expect((await confirm()).status).toBe(404);
    expectNoWrites();
  });

  it("404: plan z sesji nie istnieje", async () => {
    withStripe(checkoutSession());
    f.selects.push([], []);
    const { status, body } = await confirm();
    expect(status).toBe(404);
    expect(body.code).toBe("PLAN_NOT_FOUND");
    expectNoWrites();
  });

  it("409: salon płaci już za inną subskrypcję Stripe — bez nadpisania", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);
    const { status, body } = await confirm();
    expect(status).toBe(409);
    expect(body.code).toBe("SUBSCRIPTION_CONFLICT");
    expect(f.committed).toEqual([]);
  });
});

describe("POST /api/subscriptions/confirm — 5xx", () => {
  it("503: bez Stripe — błąd zamiast fałszywego sukcesu, zero zapisów", async () => {
    const { status, body } = await confirm();
    expect(status).toBe(503);
    expect(body.code).toBe("STRIPE_UNAVAILABLE");
    expect(body).not.toHaveProperty("alreadyConfirmed");
    expectNoWrites();
  });

  it("502: błąd Stripe przy pobraniu sesji", async () => {
    withStripe(checkoutSession());
    retrieveSession.mockRejectedValue(new Error("network"));
    expect((await confirm()).status).toBe(502);
    expectNoWrites();
  });

  it("502: Stripe nie zwrócił okresu — bez liczenia okresu lokalnie", async () => {
    withStripe(checkoutSession({ subscription: { id: "sub_1", items: { data: [{}] } } }));
    f.selects.push([], [PLAN_PRO]);
    const { status, body } = await confirm();
    expect(status).toBe(502);
    expect(body.code).toBe("STRIPE_PERIOD_MISSING");
    expectNoWrites();
  });

  it("503: błąd Stripe przy odczycie subskrypcji pod blokadą — „spróbuj ponownie”, zero zapisów", async () => {
    withStripe(checkoutSession());
    retrieveSubscription.mockRejectedValue(new Error("timeout"));
    f.selects.push([], [PLAN_PRO]);
    const { status, body } = await confirm();
    expect(status).toBe(503);
    expect(body.code).toBe("STRIPE_UNAVAILABLE");
    expectNoWrites();
  });

  it.each([
    ["40P01", "zakleszczenie"],
    ["55P03", "lock_timeout"],
  ])("503: %s (%s) przy blokadzie — nigdy 2xx, zero zapisów", async (code) => {
    withStripe(checkoutSession());
    f.state.failNextLock = { code };
    f.selects.push([], [PLAN_PRO]);
    const { status, body } = await confirm();
    expect(status).toBe(503);
    expect(body.code).toBe("LOCK_BUSY");
    expectNoWrites();
    expect(f.log).toContain("rollback");
  });

  it("503: 40P01 opakowany przez Drizzle w `cause` też jest rozpoznany", async () => {
    withStripe(checkoutSession());
    f.state.failNextLock = { code: "XX000", cause: { code: "40P01" } } as unknown as { code: string };
    f.selects.push([], [PLAN_PRO]);
    expect((await confirm()).status).toBe(503);
  });

  it("500: błąd bazy w transakcji — wycofana, bez zapisów", async () => {
    withStripe(checkoutSession());
    f.state.failNextSubscriptionWrite = { code: "08006" };
    f.selects.push([], [PLAN_PRO], []);
    expect((await confirm()).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it("500: konflikt na płatności, ale zwycięzcy nie widać w tym salonie — błąd, nie sukces", async () => {
    withStripe(checkoutSession());
    f.state.paymentInsertResult = [];
    f.selects.push([], [PLAN_PRO], [], []);
    const { status, body } = await confirm();
    expect(status).toBe(500);
    expect(body.success).toBe(false);
  });
});

describe("POST /api/subscriptions/confirm — stan subskrypcji w Stripe (ostrzeżenie [MEDIUM] fail-open state drift)", () => {
  it.each(["canceled", "past_due", "incomplete", "incomplete_expired", "unpaid", "paused"])(
    "sesja paid, subskrypcja %s → 409 SUBSCRIPTION_NOT_ACTIVE, bez „active”, log do ręcznej obsługi",
    async (stripeStatus) => {
      withStripe(checkoutSession(), stripeStatus);
      f.selects.push([], [PLAN_PRO], []);

      const { status, body } = await confirm();

      expect(status).toBe(409);
      expect(body.code).toBe("SUBSCRIPTION_NOT_ACTIVE");
      expectNoWrites();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("manual handling"),
        expect.objectContaining({ stripeStatus })
      );
    }
  );

  it("obiekt rozwinięty w sesji mówi active, świeży odczyt mówi canceled → odmowa (bez założenia świeżości)", async () => {
    withStripe(checkoutSession({ subscription: { ...checkoutSession().subscription, status: "active" } }));
    retrieveSubscription.mockResolvedValue({ ...checkoutSession().subscription, status: "canceled" });
    f.selects.push([], [PLAN_PRO], []);

    expect((await confirm()).status).toBe(409);
    expect(retrieveSubscription).toHaveBeenCalledWith("sub_1", {}, STRIPE_LOCKED_READ_OPTIONS);
    expectNoWrites();
  });

  it("spóźniony confirm po anulowaniu (wiersz już canceled) nie przywraca dostępu", async () => {
    withStripe(checkoutSession(), "canceled");
    // wiersze active/trialing: brak — lokalny jest już canceled
    f.selects.push([], [PLAN_PRO], []);
    expect((await confirm()).status).toBe(409);
    expect(f.committed).toEqual([]);
  });

  it("trialing ze Stripe → nasz trialing z trialEndsAt z trial_end", async () => {
    const TRIAL_END = 1784505600; // 2026-07-20T00:00:00Z
    withStripe(checkoutSession(), "trialing");
    retrieveSubscription.mockResolvedValue({
      ...checkoutSession().subscription,
      status: "trialing",
      trial_end: TRIAL_END,
    });
    f.selects.push([], [PLAN_PRO], []);

    expect((await confirm()).status).toBe(200);
    expect(subWrites()[0]?.values).toEqual(
      expect.objectContaining({ status: "trialing", trialEndsAt: new Date(TRIAL_END * 1000) })
    );
  });

  it("trialing bez trial_end → 502, bez zgadywania końca", async () => {
    withStripe(checkoutSession(), "trialing");
    f.selects.push([], [PLAN_PRO], []);
    const { status, body } = await confirm();
    expect(status).toBe(502);
    expect(body.code).toBe("STRIPE_TRIAL_END_MISSING");
    expectNoWrites();
  });

  it("active → trialEndsAt czyszczone (koniec triala z rejestracji nie zostaje)", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], [{ id: "sub-trial", status: "trialing", stripeSubscriptionId: null }]);
    expect((await confirm()).status).toBe(200);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ status: "active", trialEndsAt: null }));
  });
});

describe("POST /api/subscriptions/confirm — kwota i waluta wpisu płatności z sesji Checkout", () => {
  /** Sesja bez wskazanego pola (pole nieobecne, nie `undefined` w nadpisaniu). */
  function sessionWithout(key: string): Record<string, unknown> {
    const s: Record<string, unknown> = checkoutSession();
    delete s[key];
    return s;
  }
  const currencyWarns = () =>
    vi.mocked(logger.warn).mock.calls.filter(([m]) => String(m).includes("currency other than PLN"));

  it('amount_total 11920 + "pln" przy planie 149.00 → 200, wpis amount "119.20", currency "PLN", bez ostrzeżenia o walucie', async () => {
    withStripe(checkoutSession({ amount_total: 11920, currency: "pln" }));
    f.selects.push([], [PLAN_PRO], []);

    expect((await confirm()).status).toBe(200);
    expect(paymentWrites()).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({ amount: "119.20", currency: "PLN", stripePaymentIntentId: "cs_test_123" }),
      }),
    ]);
    expect(currencyWarns()).toEqual([]);
  });

  it('amount_total 3500 + "eur" → 200, wpis amount "35.00", currency "EUR" i logger.warn „currency other than PLN” z sessionId, salonId, currency', async () => {
    withStripe(checkoutSession({ amount_total: 3500, currency: "eur" }));
    f.selects.push([], [PLAN_PRO], []);

    expect((await confirm()).status).toBe(200);
    expect(paymentWrites()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ amount: "35.00", currency: "EUR" }) }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("currency other than PLN"),
      expect.objectContaining({ sessionId: "cs_test_123", salonId: "salon-1", currency: "EUR" })
    );
  });

  it('"eur" i wyścig na wpisie płatności (wpis innego potwierdzenia) → alreadyConfirmed, transakcja wycofana, bez ostrzeżenia o walucie', async () => {
    withStripe(checkoutSession({ amount_total: 3500, currency: "eur" }));
    f.state.paymentInsertResult = [];
    f.selects.push([], [PLAN_PRO], [], [{ id: "pay-w", subscriptionId: "sub-w" }], [{ id: "sub-w" }]);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body.alreadyConfirmed).toBe(true);
    expect(f.state.rolledBack).toBe(1);
    expect(currencyWarns()).toEqual([]);
  });

  it('"eur" i subskrypcja Stripe canceled → 409, bez zapisu, bez ostrzeżenia o walucie', async () => {
    withStripe(checkoutSession({ amount_total: 3500, currency: "eur" }), "canceled");
    f.selects.push([], [PLAN_PRO], []);

    expect((await confirm()).status).toBe(409);
    expectNoWrites();
    expect(currencyWarns()).toEqual([]);
  });

  it.each([
    ["brak amount_total", () => sessionWithout("amount_total")],
    ["amount_total null", () => checkoutSession({ amount_total: null })],
    ["amount_total 12.5", () => checkoutSession({ amount_total: 12.5 })],
    ["brak currency", () => sessionWithout("currency")],
    ['currency "jpy"', () => checkoutSession({ currency: "jpy" })],
  ])(
    "%s → 502 STRIPE_AMOUNT_MISSING, zero zapisów, transakcja nie zaczęta, zero odczytów subskrypcji Stripe, logger.error z sessionId i salonId",
    async (_name, build) => {
      withStripe(build());
      f.selects.push([], [PLAN_PRO]);

      const { status, body } = await confirm();

      expect(status).toBe(502);
      expect(body.code).toBe("STRIPE_AMOUNT_MISSING");
      expectNoWrites();
      expect(f.state.transactions).toBe(0);
      expect(retrieveSubscription).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ sessionId: "cs_test_123", salonId: "salon-1" })
      );
    }
  );

  it("sesja już potwierdzona (wpis istnieje), brak amount_total → 200 alreadyConfirmed, nie 502", async () => {
    withStripe(sessionWithout("amount_total"));
    f.selects.push([{ id: "pay-1", subscriptionId: "sub-1", salonId: "salon-1" }], [{ id: "sub-1" }]);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body).toEqual({ success: true, alreadyConfirmed: true, subscription: { id: "sub-1" } });
    expectNoWrites();
  });

  it('payment_status "unpaid", brak amount_total → 400 NOT_PAID, nie 502', async () => {
    const s = sessionWithout("amount_total");
    s.payment_status = "unpaid";
    withStripe(s);

    const { status, body } = await confirm();

    expect(status).toBe(400);
    expect(body.code).toBe("NOT_PAID");
    expectNoWrites();
  });
});

// Kontrola wykrywająca (#636, Ethan + Ryan): opłacona sesja przy zamkniętym
// zakupie → jeden logger.error z identyfikatorami i kwotą (bez danych osobowych);
// zapis bez zmian, bo pieniądze są już w Stripe.
describe("POST /api/subscriptions/confirm — opłacona sesja przy zamkniętym zakupie", () => {
  const closedCalls = () => vi.mocked(logger.error).mock.calls.filter(([m]) => m === "Paid subscription checkout while plan purchase is closed — refund and contact the salon");

  // Wyzwalacz (#786, 5.): od PR5 zakup jest otwarty, więc ten log na prod nie
  // wystąpi. Zostaje jako kontrola na wypadek wycofania (przełącznik na false):
  // zachowanie sprawdza atrapa purchase.open = false w testach niżej.
  it("prawdziwy isPlanPurchaseOpen() zwraca true (zakup otwarty od PR5; log tylko po wycofaniu)", async () => {
    const actual = await vi.importActual<typeof import("@/lib/features")>("@/lib/features");
    expect(actual.isPlanPurchaseOpen()).toBe(true);
  });

  it("zakup otwarty + sesja paid → bez logu o zamkniętym zakupie, zapis (200)", async () => {
    purchase.open = true;
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], []);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(closedCalls()).toEqual([]);
    expect(subWrites()).toHaveLength(1);
  });

  it("zakup zamknięty + sesja paid → jeden logger.error z polami, zapis jak dotąd (200)", async () => {
    purchase.open = false;
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], []);

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(closedCalls()).toEqual([
      [
        "Paid subscription checkout while plan purchase is closed — refund and contact the salon",
        { sessionId: "cs_test_123", salonId: "salon-1", planId: PLAN_PRO.id, amountTotal: 14900, currency: "pln" },
      ],
    ]);
    expect(subWrites()).toHaveLength(1);
    expect(paymentWrites()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ stripePaymentIntentId: "cs_test_123", amount: "149.00" }) }),
    ]);
  });

  it("log nie zawiera danych klienta Stripe ani e-maila", async () => {
    purchase.open = false;
    withStripe(checkoutSession({ customer_email: "a@b.pl", customer_details: { email: "a@b.pl", name: "Anna" } }));
    f.selects.push([], [PLAN_PRO], []);

    await confirm();

    const meta = closedCalls()[0]?.[1];
    expect(Object.keys(meta as object).sort()).toEqual(["amountTotal", "currency", "planId", "salonId", "sessionId"]);
    expect(JSON.stringify(meta)).not.toContain("a@b.pl");
    expect(JSON.stringify(meta)).not.toContain("cus_1");
  });

  it("zakup zamknięty + sesja bez metadata salonu → log (salonId null) i 400 jak dotąd", async () => {
    purchase.open = false;
    withStripe(checkoutSession({ metadata: {} }));

    const { status } = await confirm();

    expect(status).toBe(400);
    expect(closedCalls()).toEqual([["Paid subscription checkout while plan purchase is closed — refund and contact the salon", expect.objectContaining({ salonId: null, planId: null })]]);
    expectNoWrites();
  });

  it("zakup zamknięty + sesja nieopłacona → bez logu (400 NOT_PAID)", async () => {
    purchase.open = false;
    withStripe(checkoutSession({ payment_status: "unpaid" }));

    const { status } = await confirm();

    expect(status).toBe(400);
    expect(closedCalls()).toEqual([]);
  });

  it("zakup otwarty + sesja paid → bez logger.error", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], []);

    const { status } = await confirm();

    expect(status).toBe(200);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("POST /api/subscriptions/confirm — zakup Basic a liczba osób (okno płatności, przełącznik planów włączony)", () => {
  const STAFF_WARNING = "Subscription purchased while staff exceeds plan limit — salon keeps the plan, new staff blocked until within limit";

  beforeEach(() => {
    tiers.enforced = true;
  });

  it("Basic opłacony, a w trakcie płatności salon ma 3 osoby → 200 (bez odmowy po zapłacie) i ostrzeżenie: salonId + liczba", async () => {
    withStripe(checkoutSession({ metadata: { salonId: "salon-1", planId: PLAN_BASIC.id } }));
    f.selects.push([], [PLAN_BASIC], [], [{ value: 3 }]); // brak płatności, plan, brak wierszy, liczba osób

    const { status, body } = await confirm();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(subWrites()).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(STAFF_WARNING, { salonId: "salon-1", staff: 3, limit: 2 });
  });

  it("Basic przy 2 osobach → 200 bez ostrzeżenia", async () => {
    withStripe(checkoutSession({ metadata: { salonId: "salon-1", planId: PLAN_BASIC.id } }));
    f.selects.push([], [PLAN_BASIC], [], [{ value: 2 }]);

    const { status } = await confirm();

    expect(status).toBe(200);
    expect(logger.warn).not.toHaveBeenCalledWith(STAFF_WARNING, expect.anything());
  });

  it("Pro → bez liczenia osób (transakcja tylko zapisu planu)", async () => {
    withStripe(checkoutSession());
    f.selects.push([], [PLAN_PRO], []);

    const { status } = await confirm();

    expect(status).toBe(200);
    expect(f.state.transactions).toBe(1);
    expect(logger.warn).not.toHaveBeenCalledWith(STAFF_WARNING, expect.anything());
  });

  it("przełącznik wyłączony: Basic bez liczenia osób", async () => {
    tiers.enforced = false;
    withStripe(checkoutSession({ metadata: { salonId: "salon-1", planId: PLAN_BASIC.id } }));
    f.selects.push([], [PLAN_BASIC], []);

    const { status } = await confirm();

    expect(status).toBe(200);
    expect(f.state.transactions).toBe(1);
  });
});
