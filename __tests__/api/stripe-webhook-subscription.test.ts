/**
 * Webhook Stripe — `checkout.session.completed` dla subskrypcji (T3).
 *
 * Webhook potwierdza Checkout subskrypcji tą samą funkcją co
 * `/api/subscriptions/confirm` (`confirmSubscriptionCheckout`), więc plan
 * powstaje także wtedy, gdy użytkownik nie wróci na stronę sukcesu, a kto
 * przyjdzie drugi — dostaje alreadyConfirmed. Salon z metadata podpisanego
 * zdarzenia (tu nie ma sesji użytkownika).
 *
 * Kody HTTP webhooka: 200 (przetworzone albo świadomie pominięte — błędne
 * dane i konflikt logowane do ręcznej obsługi, ponowienie nic by nie
 * zmieniło), 400 (brak/zły podpis), 500 (błąd Stripe/bazy — Stripe ponowi).
 * 401/403/404/409 nie istnieją na poziomie HTTP webhooka: odpowiedniki
 * (inny salon nie dotyczy, brak planu, konflikt) kończą się 200 bez zapisu.
 */
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import { POST as confirmRoute } from "@/app/api/subscriptions/confirm/route";
import { logger } from "@/lib/logger";
import { STRIPE_LOCKED_READ_OPTIONS } from "@/lib/subscription-locks";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);

const { mockGetStripe, mockIsConfigured, mockConfirmDeposit } = vi.hoisted(() => ({
  mockGetStripe: vi.fn(),
  mockIsConfigured: vi.fn(),
  mockConfirmDeposit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("@/lib/stripe", () => ({
  getStripe: (...a: unknown[]) => mockGetStripe(...a),
  isStripeWebhookConfigured: (...a: unknown[]) => mockIsConfigured(...a),
  getStripeWebhookSecret: () => (mockIsConfigured() ? "mock-webhook-secret" : null),
}));
vi.mock("@/lib/deposit-confirmation", () => ({
  confirmDepositPayment: (...a: unknown[]) => mockConfirmDeposit(...a),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: { id: "owner-1" } }),
  isAuthError: () => false,
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: async () => "salon-1" }));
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
const PERIOD_START = 1783296000;
const PERIOD_END = 1785888000;
const STRIPE_SUB = {
  id: "sub_1",
  status: "active",
  items: { data: [{ current_period_start: PERIOD_START, current_period_end: PERIOD_END }] },
};

/** Sesja z webhooka: subskrypcja jako id (zdarzenia nie mają expand). */
function webhookSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_test_123",
    mode: "subscription",
    payment_status: "paid",
    amount_total: 14900,
    currency: "pln",
    metadata: { salonId: "salon-1", planId: PLAN_PRO.id, planSlug: "pro", userId: "owner-1" },
    customer: "cus_1",
    subscription: "sub_1",
    ...overrides,
  };
}

let constructEvent: ReturnType<typeof vi.fn>;
let retrieveSubscription: ReturnType<typeof vi.fn>;
let retrieveSession: ReturnType<typeof vi.fn>;
let cancelSubscription: ReturnType<typeof vi.fn>;

function stripeClient() {
  constructEvent = vi.fn();
  retrieveSubscription = vi.fn().mockResolvedValue(STRIPE_SUB);
  retrieveSession = vi.fn();
  cancelSubscription = vi.fn().mockRejectedValue(new Error("unexpected subscriptions.cancel"));
  mockIsConfigured.mockReturnValue(true);
  mockGetStripe.mockReturnValue({
    webhooks: { constructEvent },
    subscriptions: { retrieve: retrieveSubscription, cancel: cancelSubscription },
    checkout: { sessions: { retrieve: retrieveSession } },
  });
}

async function deliver(object: Record<string, unknown>, type = "checkout.session.completed") {
  constructEvent.mockReturnValue({ id: "evt_1", type, data: { object } });
  const res = await stripeWebhook(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=ok" },
      body: JSON.stringify({}),
    })
  );
  return { status: res.status, body: await res.json() };
}

/** Zapisy bez znaczników czasu zapisu — do porównania confirm vs webhook. */
function writesWithoutClock() {
  return f.committed.map((w) => {
    const { paidAt: _paidAt, ...values } = w.values;
    return { ...w, values };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  stripeClient();
  purchase.open = true;
  tiers.enforced = false;
});

describe("webhook checkout.session.completed — subskrypcja, 200", () => {
  it("potwierdza plan: salon z metadata, okres ze Stripe, płatność z id sesji", async () => {
    f.selects.push([], [PLAN_PRO], []);

    const { status } = await deliver(webhookSession());

    expect(status).toBe(200);
    expect(retrieveSubscription).toHaveBeenCalledWith("sub_1", {}, STRIPE_LOCKED_READ_OPTIONS);
    expect(f.committed).toEqual([
      expect.objectContaining({
        table: "salon_subscriptions",
        op: "insert",
        values: expect.objectContaining({
          salonId: "salon-1",
          status: "active",
          stripeSubscriptionId: "sub_1",
          currentPeriodStart: new Date(PERIOD_START * 1000),
          currentPeriodEnd: new Date(PERIOD_END * 1000),
        }),
      }),
      expect.objectContaining({
        table: "subscription_payments",
        values: expect.objectContaining({ salonId: "salon-1", stripePaymentIntentId: "cs_test_123" }),
      }),
    ]);
    expect(mockConfirmDeposit).not.toHaveBeenCalled();
  });

  it("spójność: webhook i strona sukcesu dla tej samej sesji zapisują to samo", async () => {
    const trial = { id: "sub-trial", status: "trialing", stripeSubscriptionId: null };

    f.selects.push([], [PLAN_PRO], [trial]);
    expect((await deliver(webhookSession())).status).toBe(200);
    const viaWebhook = writesWithoutClock();

    f.reset();
    stripeClient();
    retrieveSession.mockResolvedValue(webhookSession());
    f.selects.push([], [PLAN_PRO], [trial]);
    const res = await confirmRoute(
      new Request("http://localhost/api/subscriptions/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: "cs_test_123" }),
      })
    );
    expect(res.status).toBe(200);

    expect(writesWithoutClock()).toEqual(viaWebhook);
    expect(viaWebhook.map((w) => [w.table, w.op])).toEqual([
      ["salon_subscriptions", "update"], // trial przechodzi w active
      ["subscription_payments", "insert"],
    ]);
  });

  it("checkout.session.async_payment_succeeded potwierdza tak samo", async () => {
    f.selects.push([], [PLAN_PRO], []);
    expect((await deliver(webhookSession(), "checkout.session.async_payment_succeeded")).status).toBe(200);
    expect(f.committed).toHaveLength(2);
  });

  it("sesja już potwierdzona przez stronę sukcesu → bez transakcji", async () => {
    f.selects.push([{ id: "pay-1", subscriptionId: "sub-1" }], [{ id: "sub-1" }]);
    expect((await deliver(webhookSession())).status).toBe(200);
    expect(f.state.transactions).toBe(0);
    expect(f.committed).toEqual([]);
  });

  it("wyścig ze stroną sukcesu → alreadyConfirmed, transakcja wycofana, bez duplikatu", async () => {
    f.state.paymentInsertResult = [];
    f.selects.push([], [PLAN_PRO], [], [{ id: "pay-w", subscriptionId: "sub-w" }], [{ id: "sub-w" }]);
    expect((await deliver(webhookSession())).status).toBe(200);
    expect(f.state.rolledBack).toBe(1);
    expect(f.committed).toEqual([]);
  });

  it("nieopłacona (metoda asynchroniczna) → czeka, bez zapytań", async () => {
    expect((await deliver(webhookSession({ payment_status: "unpaid" }))).status).toBe(200);
    expect(retrieveSubscription).not.toHaveBeenCalled();
    expect(f.committed).toEqual([]);
  });

  it("błędne dane (brak salonu) → 200 bez zapisu, zalogowane do ręcznej obsługi", async () => {
    expect((await deliver(webhookSession({ metadata: { planId: PLAN_PRO.id } }))).status).toBe(200);
    expect(f.committed).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("manual handling"),
      expect.objectContaining({ code: "MISSING_SALON", status: 400 })
    );
  });

  it("brak planu → 200 bez zapisu, zalogowane (404 w confirm)", async () => {
    f.selects.push([], []);
    expect((await deliver(webhookSession())).status).toBe(200);
    expect(f.committed).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("manual handling"),
      expect.objectContaining({ code: "PLAN_NOT_FOUND", status: 404 })
    );
  });

  // Druga opłacona sesja zakupu (np. Basic i Pro otwarte w ciągu życia sesji):
  // confirm odrzuca ją (409 SUBSCRIPTION_CONFLICT), a webhook od razu anuluje
  // jej subskrypcję w Stripe, żeby nie pobierała opłat co miesiąc. Zwrot robi
  // człowiek (docs/operations/fakturowanie-planow.md).
  it("konflikt z inną opłaconą subskrypcją → 200, subskrypcja odrzuconej sesji anulowana, pierwsza bez zmian", async () => {
    cancelSubscription.mockResolvedValue({ id: "sub_1", status: "canceled" });
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);

    expect((await deliver(webhookSession())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(cancelSubscription.mock.calls[0]![0]).toBe("sub_1");
    expect(cancelSubscription).not.toHaveBeenCalledWith("sub_OTHER", expect.anything());
    expect(f.committed).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCELED"),
      {
        eventId: "evt_1",
        sessionId: "cs_test_123",
        salonId: "salon-1",
        stripeSubscriptionId: "sub_1",
        stripeStatus: "canceled",
      }
    );
  });

  it("powtórzony webhook po anulowaniu: subskrypcja już canceled → 200, bez drugiego anulowania i bez zapisu", async () => {
    cancelSubscription.mockResolvedValue({ id: "sub_1", status: "canceled" });
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);
    expect((await deliver(webhookSession())).status).toBe(200);

    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "canceled" });
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);
    expect((await deliver(webhookSession())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(f.committed).toEqual([]);
  });

  it("konflikt, gdy anulowanie w Stripe padło przy poprzedniej próbie: ponowienie anuluje", async () => {
    cancelSubscription
      .mockRejectedValueOnce(Object.assign(new Error("Stripe API unavailable"), { type: "StripeConnectionError" }))
      .mockResolvedValueOnce({ id: "sub_1", status: "canceled" });
    const conflictRows = [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }];

    f.selects.push([], [PLAN_PRO], conflictRows);
    expect((await deliver(webhookSession())).status).toBe(500);
    f.selects.push([], [PLAN_PRO], conflictRows);
    expect((await deliver(webhookSession())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(2);
    expect(cancelSubscription.mock.calls.map((c) => c[0])).toEqual(["sub_1", "sub_1"]);
    expect(f.committed).toEqual([]);
  });

  it("anulowanie drugiej subskrypcji ze znacznikiem duplicate_checkout w cancellation_details.comment", async () => {
    cancelSubscription.mockResolvedValue({ id: "sub_1", status: "canceled" });
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);

    expect((await deliver(webhookSession())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledWith("sub_1", {
      cancellation_details: { comment: "duplicate_checkout" },
    });
  });

  it("powtórka po anulowaniu duplikatu (subskrypcja canceled ze znacznikiem) → info „already handled”, bez error „manual handling”", async () => {
    retrieveSubscription.mockResolvedValue({
      ...STRIPE_SUB,
      status: "canceled",
      cancellation_details: { comment: "duplicate_checkout", feedback: null, reason: "cancellation_requested" },
    });
    f.selects.push([], [PLAN_PRO]);

    expect((await deliver(webhookSession())).status).toBe(200);

    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(f.committed).toEqual([]);
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("manual handling"), expect.anything());
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED"),
      { eventId: "evt_1", sessionId: "cs_test_123", salonId: "salon-1", stripeSubscriptionId: "sub_1" }
    );
  });

  it("subskrypcja canceled bez znacznika duplikatu → nadal error „NOT confirmed — manual handling”", async () => {
    retrieveSubscription.mockResolvedValue({
      ...STRIPE_SUB,
      status: "canceled",
      cancellation_details: { comment: null, feedback: null, reason: "payment_failed" },
    });
    f.selects.push([], [PLAN_PRO]);

    expect((await deliver(webhookSession())).status).toBe(200);

    expect(logger.error).toHaveBeenCalledWith(
      "Subscription checkout NOT confirmed via webhook — manual handling",
      expect.objectContaining({ eventId: "evt_1", sessionId: "cs_test_123", code: "SUBSCRIPTION_NOT_ACTIVE" })
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED"),
      expect.anything()
    );
  });

  it("dwie równoczesne dostawy: druga dostaje błąd anulowania, a subskrypcja jest już canceled ze znacznikiem → 200, info, bez error", async () => {
    retrieveSubscription.mockResolvedValueOnce(STRIPE_SUB).mockResolvedValue({
      ...STRIPE_SUB,
      status: "canceled",
      cancellation_details: { comment: "duplicate_checkout", feedback: null, reason: "cancellation_requested" },
    });
    cancelSubscription.mockRejectedValue(
      Object.assign(new Error("Stripe invalid request"), { type: "StripeInvalidRequestError", code: "resource_missing" })
    );
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);

    expect((await deliver(webhookSession())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(f.committed).toEqual([]);
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("CANCEL_FAILED"), expect.anything());
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining("manual handling"), expect.anything());
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED"),
      { eventId: "evt_1", sessionId: "cs_test_123", salonId: "salon-1", stripeSubscriptionId: "sub_1" }
    );
  });

  it('checkout.session.completed z amount_total 11920 → 200, wpis płatności amount "119.20", currency "PLN"', async () => {
    f.selects.push([], [PLAN_PRO], []);
    expect((await deliver(webhookSession({ amount_total: 11920 }))).status).toBe(200);
    expect(f.committed.filter((w) => w.table === "subscription_payments")).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({ amount: "119.20", currency: "PLN", stripePaymentIntentId: "cs_test_123" }),
      }),
    ]);
  });

  it("sesja w trybie payment bez metadata zadatku → pominięta", async () => {
    expect((await deliver(webhookSession({ mode: "payment" }))).status).toBe(200);
    expect(f.committed).toEqual([]);
    expect(mockConfirmDeposit).not.toHaveBeenCalled();
  });
});

describe("webhook checkout.session.completed — subskrypcja, 400/500", () => {
  it("400: brak podpisu — zdarzenie nieprzetworzone", async () => {
    const res = await stripeWebhook(
      new Request("http://localhost/api/stripe/webhook", { method: "POST", body: "{}" })
    );
    expect(res.status).toBe(400);
    expect(f.committed).toEqual([]);
  });

  it("500: Stripe niedostępny przy anulowaniu drugiej subskrypcji → log error z samymi id, Stripe ponowi zdarzenie", async () => {
    cancelSubscription.mockRejectedValue(
      Object.assign(new Error("Stripe API unavailable"), { type: "StripeConnectionError" })
    );
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);

    expect((await deliver(webhookSession())).status).toBe(500);

    expect(f.committed).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCEL_FAILED"),
      expect.objectContaining({
        eventId: "evt_1",
        sessionId: "cs_test_123",
        salonId: "salon-1",
        stripeSubscriptionId: "sub_1",
      })
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCELED"),
      expect.anything()
    );
  });

  it("500: anulowanie padło, a subskrypcja nadal aktywna (bez znacznika) → error CANCEL_FAILED, Stripe ponowi", async () => {
    cancelSubscription.mockRejectedValue(
      Object.assign(new Error("Stripe invalid request"), { type: "StripeInvalidRequestError" })
    );
    f.selects.push([], [PLAN_PRO], [{ id: "sub-paid", status: "active", stripeSubscriptionId: "sub_OTHER" }]);

    expect((await deliver(webhookSession())).status).toBe(500);

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCEL_FAILED"),
      expect.objectContaining({ stripeSubscriptionId: "sub_1", errorCode: "StripeInvalidRequestError" })
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.stringContaining("DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED"),
      expect.anything()
    );
  });

  it("500: Stripe nie oddał subskrypcji → Stripe ponowi zdarzenie", async () => {
    retrieveSubscription.mockRejectedValue(new Error("network"));
    f.selects.push([], [PLAN_PRO]);
    expect((await deliver(webhookSession())).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it("checkout.session.completed bez amount_total → 500, zero zapisów", async () => {
    const { amount_total: _amountTotal, ...session } = webhookSession();
    f.selects.push([], [PLAN_PRO]);
    expect((await deliver(session)).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it("500: błąd bazy → transakcja wycofana, Stripe ponowi", async () => {
    f.state.failNextSubscriptionWrite = { code: "08006" };
    f.selects.push([], [PLAN_PRO], []);
    expect((await deliver(webhookSession())).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it("N1: 500 z błędem zapytania z danymi → w logu tylko nazwa, kod i id zdarzenia (bez message/stack/parametrów)", async () => {
    const pii = ["Anna Nowak", "+48123456789", "anna@test.pl"];
    retrieveSubscription.mockRejectedValue(
      Object.assign(
        new Error(`Failed query: insert into "appointments" values ($1, $2, $3)\nparams: ${pii.join(",")}`),
        { cause: { code: "23505", detail: "Key (guest_email)=(anna@test.pl) already exists." } }
      )
    );
    f.selects.push([], [PLAN_PRO]);

    expect((await deliver(webhookSession())).status).toBe(500);

    // confirm opakowuje błąd odczytu Stripe w nowy Error (bez cause) — kodu nie ma
    expect(logger.error).toHaveBeenCalledWith("Stripe webhook processing failed", {
      errorName: "Error",
      eventId: "evt_1",
      eventType: "checkout.session.completed",
    });
    // Wewnętrzne logi `{ error }` redaguje prawdziwy logger (N3, #67) — tu sprawdzamy catch webhooka.
    const logged = JSON.stringify(
      vi.mocked(logger.error).mock.calls.filter(([msg]) => msg === "Stripe webhook processing failed")
    );
    for (const value of pii) expect(logged).not.toContain(value);
    expect(logged).not.toContain("Failed query");
  });

  it("N1: 500 z błędem bazy z kodem → kod Postgresa w logu catch webhooka", async () => {
    f.state.failNextSubscriptionWrite = { code: "08006" };
    f.selects.push([], [PLAN_PRO], []);

    expect((await deliver(webhookSession())).status).toBe(500);

    expect(logger.error).toHaveBeenCalledWith(
      "Stripe webhook processing failed",
      expect.objectContaining({ errorCode: "08006", eventId: "evt_1" })
    );
    const [, meta] = vi.mocked(logger.error).mock.calls.find(([m]) => m === "Stripe webhook processing failed")!;
    expect(Object.keys(meta as object).sort()).toEqual(["errorCode", "errorName", "eventId", "eventType"]);
  });
});

describe("webhook — kolejność zdarzeń (ostrzeżenie [MEDIUM] fail-open state drift)", () => {
  const LOCAL_ACTIVE = {
    id: "sub-local",
    salonId: "salon-1",
    status: "active",
    stripeSubscriptionId: "sub_1",
    currentPeriodStart: new Date(PERIOD_START * 1000),
    currentPeriodEnd: new Date(PERIOD_END * 1000),
    canceledAt: null,
  };

  it.each([
    ["customer.subscription.deleted", "canceled"],
    ["customer.subscription.updated", "past_due"],
  ])("checkout.session.completed po %s nie przywraca „active”", async (firstEvent, stripeStatus) => {
    // 1) najpierw stan ze Stripe: anulowanie / zaległość (handler czyta go ze Stripe)
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: stripeStatus });
    f.selects.push([LOCAL_ACTIVE], [PLAN_PRO]);
    expect(
      (
        await deliver(
          { id: "sub_1", status: stripeStatus, canceled_at: null, cancel_at_period_end: false, items: STRIPE_SUB.items },
          firstEvent
        )
      ).status
    ).toBe(200);
    const afterFirst = [...f.committed];
    expect(afterFirst.map((w) => w.values.status)).toEqual([stripeStatus]);

    // 2) spóźniony checkout.session.completed — Stripe mówi już stripeStatus
    f.selects.length = 0;
    f.selects.push([], [PLAN_PRO], []);
    expect((await deliver(webhookSession())).status).toBe(200);

    expect(f.committed).toEqual(afterFirst);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("manual handling"),
      expect.objectContaining({ code: "SUBSCRIPTION_NOT_ACTIVE" })
    );
  });

  it("trialing ze Stripe przez webhook → trialing z trial_end", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "trialing", trial_end: PERIOD_END });
    f.selects.push([], [PLAN_PRO], []);
    expect((await deliver(webhookSession())).status).toBe(200);
    expect(f.committed[0]?.values).toEqual(
      expect.objectContaining({ status: "trialing", trialEndsAt: new Date(PERIOD_END * 1000) })
    );
  });
});

describe("webhook — status z bieżącego stanu Stripe, nie ze zdarzenia; canceled końcowe", () => {
  const LOCAL = {
    id: "sub-local",
    salonId: "salon-1",
    planId: PLAN_PRO.id,
    status: "active",
    stripeSubscriptionId: "sub_1",
    currentPeriodStart: new Date(PERIOD_START * 1000),
    currentPeriodEnd: new Date(PERIOD_END * 1000),
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
  };
  const INVOICE_PAID = {
    id: "in_2",
    subscription: "sub_1",
    payment_intent: "pi_2",
    billing_reason: "subscription_cycle",
    amount_paid: 14900,
    currency: "pln",
  };
  const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
  const payments = () => f.committed.filter((w) => w.table === "subscription_payments");

  it("deleted, potem późne invoice.paid → zostaje canceled, płatność zapisana", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "canceled", canceled_at: PERIOD_START });
    f.selects.push([LOCAL]);
    expect((await deliver({ id: "sub_1", status: "canceled" }, "customer.subscription.deleted")).status).toBe(200);
    expect(subWrites().map((w) => w.values.status)).toEqual(["canceled"]);

    // późne invoice.paid: wiersz już canceled
    f.selects.push([{ ...LOCAL, status: "canceled" }], [PLAN_PRO]);
    expect((await deliver(INVOICE_PAID, "invoice.paid")).status).toBe(200);

    expect(subWrites().map((w) => w.values.status)).toEqual(["canceled"]); // bez „active”
    expect(payments()).toEqual([
      expect.objectContaining({
        values: expect.objectContaining({ stripePaymentIntentId: "pi_2", status: "succeeded" }),
      }),
    ]);
  });

  it("invoice.paid nie bierze statusu ze zdarzenia: Stripe mówi canceled → zapis canceled, nie „active”", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "canceled", canceled_at: PERIOD_START });
    f.selects.push([LOCAL], [PLAN_PRO]);
    expect((await deliver(INVOICE_PAID, "invoice.paid")).status).toBe(200);
    expect(subWrites().map((w) => w.values.status)).toEqual(["canceled"]);
    expect(payments()).toHaveLength(1);
  });

  it("invoice.paid: status z bieżącego stanu Stripe (świeży odczyt pod blokadą); okres bieżącej subskrypcji Stripe nie jest zapisywany", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "past_due" });
    f.selects.push([LOCAL], [PLAN_PRO]);
    await deliver(INVOICE_PAID, "invoice.paid");
    expect(retrieveSubscription).toHaveBeenCalledWith("sub_1", {}, STRIPE_LOCKED_READ_OPTIONS);
    const written = subWrites()[0]?.values;
    expect(written).toEqual(expect.objectContaining({ status: "past_due" }));
    expect(written).not.toHaveProperty("currentPeriodStart");
    expect(written).not.toHaveProperty("currentPeriodEnd");
  });

  it.each([
    ["customer.subscription.updated", { id: "sub_1", status: "active" }, []],
    ["customer.subscription.deleted", { id: "sub_1", status: "canceled" }, []],
    ["invoice.paid", INVOICE_PAID, [[PLAN_PRO]]],
    [
      "invoice.payment_failed",
      { id: "in_3", subscription: "sub_1", payment_intent: "pi_3", amount_remaining: 14900, currency: "pln" },
      [[PLAN_PRO]],
    ],
  ] as const)(
    "lokalne canceled (subscriptions/cancel), Stripe active z cancel_at_period_end=true → %s nie wskrzesza",
    async (type, object, extra) => {
      retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active", cancel_at_period_end: true });
      f.selects.push([{ ...LOCAL, status: "canceled" }], ...(extra as unknown as unknown[][]));
      expect((await deliver(object as unknown as Record<string, unknown>, type)).status).toBe(200);
      expect(subWrites()).toEqual([]);
      expect(logger.error).not.toHaveBeenCalled();
    }
  );

  // Bliźniak: lokalne canceled bez potwierdzenia w Stripe (dryf — np. dawne
  // anulowanie mimo błędu Stripe — albo wznowienie w panelu Stripe). Stripe
  // dalej pobiera opłaty, więc stan ze Stripe wygrywa + manual handling
  // (recenzja, przegląd #62 §2b, reguła 2).
  it.each([
    ["customer.subscription.updated", { id: "sub_1", status: "active" }, []],
    ["invoice.paid", INVOICE_PAID, [[PLAN_PRO]]],
    [
      "invoice.payment_failed",
      { id: "in_3", subscription: "sub_1", payment_intent: "pi_3", amount_remaining: 14900, currency: "pln" },
      [[PLAN_PRO]],
    ],
  ] as const)(
    "lokalne canceled, Stripe active z cancel_at_period_end=false → %s zapisuje stan ze Stripe + logger.error",
    async (type, object, extra) => {
      retrieveSubscription.mockResolvedValue({
        ...STRIPE_SUB,
        status: "active",
        cancel_at_period_end: false,
        canceled_at: null,
      });
      f.selects.push(
        [{ ...LOCAL, status: "canceled", canceledAt: new Date(PERIOD_START * 1000) }],
        ...(extra as unknown as unknown[][])
      );
      expect((await deliver(object as unknown as Record<string, unknown>, type)).status).toBe(200);
      expect(subWrites().map((w) => [w.values.status, w.values.canceledAt])).toEqual([["active", null]]);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining("manual handling"),
        expect.objectContaining({ stripeSubscriptionId: "sub_1", stripeStatus: "active", cancelAtPeriodEnd: false })
      );
    }
  );

  it.each([
    ["canceled", { status: "canceled", canceled_at: PERIOD_START, cancel_at_period_end: false }],
    ["incomplete_expired", { status: "incomplete_expired", cancel_at_period_end: false }],
  ] as const)("lokalne canceled, Stripe %s → końcowe, bez zapisu i bez logger.error", async (_name, stripe) => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, ...stripe });
    f.selects.push([{ ...LOCAL, status: "canceled" }]);
    expect((await deliver({ id: "sub_1" }, "customer.subscription.updated")).status).toBe(200);
    expect(subWrites()).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("późne invoice.payment_failed po invoice.paid: Stripe mówi active → bez fałszywego past_due", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
    f.selects.push([LOCAL], [PLAN_PRO]);
    await deliver(
      { id: "in_3", subscription: "sub_1", payment_intent: "pi_3", amount_remaining: 14900, currency: "pln" },
      "invoice.payment_failed"
    );
    expect(subWrites().map((w) => w.values.status)).toEqual(["active"]);
    expect(payments()[0]?.values).toEqual(expect.objectContaining({ status: "failed" }));
  });

  it("customer.subscription.updated: payload mówi active, Stripe mówi canceled → canceled", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "canceled", canceled_at: PERIOD_START });
    f.selects.push([LOCAL]);
    await deliver({ id: "sub_1", status: "active" }, "customer.subscription.updated");
    expect(subWrites().map((w) => w.values.status)).toEqual(["canceled"]);
  });

  it.each([
    ["customer.subscription.updated", { id: "sub_404" }],
    ["customer.subscription.deleted", { id: "sub_404" }],
    ["invoice.paid", { ...INVOICE_PAID, subscription: "sub_404" }],
    ["invoice.payment_failed", { id: "in_3", subscription: "sub_404", payment_intent: "pi_3" }],
  ] as const)("%s: brak wiersza pod blokadą → 200 + warn z id zdarzenia, bez odczytu Stripe i zapisu", async (type, object) => {
    f.selects.push([]);
    expect((await deliver(object as unknown as Record<string, unknown>, type)).status).toBe(200);
    expect(f.committed).toEqual([]);
    expect(retrieveSubscription).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("No local subscription"),
      expect.objectContaining({ eventId: "evt_1", eventType: type, stripeSubscriptionId: "sub_404" })
    );
    // pod blokadą stripe_sub, nie przed nią
    expect(f.log.slice(0, 3)).toEqual(["lock_timeout", "lock:stripe_sub:sub_404", "select"]);
  });

  it.each([
    ["customer.subscription.updated", { id: "sub_1" }],
    ["invoice.paid", INVOICE_PAID],
  ] as const)("%s: błąd Stripe pod blokadą → 500 (Stripe ponowi), bez zapisu", async (type, object) => {
    retrieveSubscription.mockRejectedValue(new Error("timeout"));
    f.selects.push([LOCAL]);
    expect((await deliver(object as unknown as Record<string, unknown>, type)).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it.each(["40P01", "55P03"])("%s przy blokadzie w webhooku → 500, nigdy 2xx", async (code) => {
    f.state.failNextLock = { code };
    expect((await deliver({ id: "sub_1" }, "customer.subscription.deleted")).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it("checkout.session.completed: 40P01 w confirm → 500 (Stripe ponowi)", async () => {
    f.state.failNextLock = { code: "40P01" };
    f.selects.push([], [PLAN_PRO]);
    expect((await deliver(webhookSession())).status).toBe(500);
    expect(f.committed).toEqual([]);
  });
});

describe("webhook — kwota i waluta wpisu płatności z faktury Stripe", () => {
  const LOCAL = {
    id: "sub-local",
    salonId: "salon-1",
    planId: PLAN_PRO.id,
    status: "active",
    stripeSubscriptionId: "sub_1",
    currentPeriodStart: new Date(PERIOD_START * 1000),
    currentPeriodEnd: new Date(PERIOD_END * 1000),
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
  };
  // Linia okresu z ceną planu wiersza (Pro): plan bez zmian, bez ostrzeżenia o braku ceny.
  const NEXT_LINE = { period: { start: PERIOD_END, end: PERIOD_END + 30 * 86_400 }, price: { id: "price_pro_test" } };
  const invoicePaid = (extra: Record<string, unknown>) => ({
    id: "in_amount",
    subscription: "sub_1",
    payment_intent: "pi_amount",
    billing_reason: "subscription_cycle",
    lines: { data: [NEXT_LINE], has_more: false },
    ...extra,
  });
  const invoiceFailed = (extra: Record<string, unknown>) => ({
    id: "in_failed",
    subscription: "sub_1",
    payment_intent: "pi_failed",
    billing_reason: "subscription_cycle",
    ...extra,
  });
  const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
  const payments = () => f.committed.filter((w) => w.table === "subscription_payments");

  beforeEach(() => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
    vi.stubEnv("STRIPE_PRICE_BASIC", "price_basic_test");
    vi.stubEnv("STRIPE_PRICE_PRO", "price_pro_test");
    // Plan salonu w bazie (149.00) — kwota wpisu nie może z niego pochodzić.
    f.selects.push([LOCAL], [PLAN_PRO]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("invoice.paid z rabatem: wpis ma amount_paid (119.20), nie cenę planu (149.00) ani total faktury", async () => {
    expect(
      (await deliver(invoicePaid({ amount_paid: 11920, total: 14900, currency: "pln" }), "invoice.paid")).status
    ).toBe(200);
    expect(payments()).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({ amount: "119.20", currency: "PLN", status: "succeeded" }),
      }),
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('invoice.paid w "eur": wpis z walutą "EUR" i warn o walucie innej niż PLN', async () => {
    expect((await deliver(invoicePaid({ amount_paid: 3500, currency: "eur" }), "invoice.paid")).status).toBe(200);
    expect(payments()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ amount: "35.00", currency: "EUR" }) }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("currency other than PLN"),
      expect.objectContaining({ eventId: "evt_1", invoiceId: "in_amount", currency: "EUR" })
    );
  });

  it('invoice.paid 0 zł: wpis succeeded "0.00", zapis wiersza z polami okresu', async () => {
    expect((await deliver(invoicePaid({ amount_paid: 0, currency: "pln" }), "invoice.paid")).status).toBe(200);
    expect(payments()).toEqual([
      expect.objectContaining({
        values: expect.objectContaining({ amount: "0.00", currency: "PLN", status: "succeeded" }),
      }),
    ]);
    expect(subWrites()[0]?.values).toHaveProperty("currentPeriodEnd");
    expect(subWrites()[0]?.values).toHaveProperty("currentPeriodStart");
  });

  it("invoice.paid bez amount_paid: zapis wiersza z końcem okresu, brak wpisu płatności, error z eventId, invoiceId, salonId, subscriptionId", async () => {
    expect((await deliver(invoicePaid({ currency: "pln" }), "invoice.paid")).status).toBe(200);
    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ status: "active" }));
    expect(subWrites()[0]?.values).toHaveProperty("currentPeriodEnd");
    expect(payments()).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        eventId: "evt_1",
        invoiceId: "in_amount",
        salonId: "salon-1",
        subscriptionId: "sub-local",
      })
    );
  });

  it('invoice.payment_failed: wpis failed z amount_remaining, nie z ceny planu ani "0.00"', async () => {
    expect(
      (
        await deliver(
          invoiceFailed({ amount_paid: 10000, amount_remaining: 4900, total: 14900, currency: "pln" }),
          "invoice.payment_failed"
        )
      ).status
    ).toBe(200);
    expect(payments()).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({ amount: "49.00", currency: "PLN", status: "failed" }),
      }),
    ]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('invoice.payment_failed w "eur": wpis failed z walutą "EUR" i warn o walucie innej niż PLN', async () => {
    expect(
      (await deliver(invoiceFailed({ amount_remaining: 3500, currency: "eur" }), "invoice.payment_failed")).status
    ).toBe(200);
    expect(payments()).toEqual([
      expect.objectContaining({
        values: expect.objectContaining({ amount: "35.00", currency: "EUR", status: "failed" }),
      }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("currency other than PLN"),
      expect.objectContaining({ eventId: "evt_1", invoiceId: "in_failed", currency: "EUR" })
    );
  });

  it("invoice.payment_failed bez amount_remaining: stan zapisany, brak wpisu płatności, error z eventId, invoiceId, salonId, subscriptionId", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "past_due" });
    expect((await deliver(invoiceFailed({ currency: "pln" }), "invoice.payment_failed")).status).toBe(200);
    expect(subWrites().map((w) => w.values.status)).toEqual(["past_due"]);
    expect(payments()).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        eventId: "evt_1",
        invoiceId: "in_failed",
        salonId: "salon-1",
        subscriptionId: "sub-local",
      })
    );
  });
});

// Webhook woła confirmSubscriptionCheckout, więc log zamkniętego zakupu (#636)
// obejmuje też to wejście: jeden logger.error, zapis jak dotąd, 200.
describe("webhook — opłacona sesja przy zamkniętym zakupie", () => {
  const closedCalls = () => vi.mocked(logger.error).mock.calls.filter(([m]) => m === "Paid subscription checkout while plan purchase is closed — refund and contact the salon");

  it("checkout.session.completed paid → jeden logger.error z polami, zapis jak dotąd", async () => {
    purchase.open = false;
    f.selects.push([], [PLAN_PRO], []);

    const { status } = await deliver(webhookSession());

    expect(status).toBe(200);
    expect(closedCalls()).toEqual([
      [
        "Paid subscription checkout while plan purchase is closed — refund and contact the salon",
        { sessionId: "cs_test_123", salonId: "salon-1", planId: PLAN_PRO.id, amountTotal: 14900, currency: "pln" },
      ],
    ]);
    expect(f.committed.filter((w) => w.table === "subscription_payments")).toHaveLength(1);
  });

  it("checkout.session.completed unpaid → bez logu", async () => {
    purchase.open = false;

    await deliver(webhookSession({ payment_status: "unpaid" }));

    expect(closedCalls()).toEqual([]);
  });
});

// Zaplanowana zmiana planu z czasu bez Stripe nie może po zakupie zmienić planu
// tylko w naszej bazie (Stripe pobiera cenę kupionego planu): webhook jej nie
// stosuje na wierszu z prawdziwym Stripe, loguje błąd i czyści oba pola.
describe("webhook invoice.paid — zaplanowana zmiana planu na wierszu opłacanym w Stripe", () => {
  const PAST = new Date(Date.now() - 86_400_000);
  const FUTURE = new Date(Date.now() + 10 * 86_400_000);
  const ROW = {
    id: "sub-local",
    salonId: "salon-1",
    planId: PLAN_PRO.id,
    status: "active",
    stripeSubscriptionId: "sub_1",
    currentPeriodStart: new Date(PERIOD_START * 1000),
    currentPeriodEnd: new Date(PERIOD_END * 1000),
    canceledAt: null,
    scheduledPlanId: "plan-basic" as string | null,
    scheduledChangeAt: PAST as Date | null,
  };
  const INVOICE = {
    id: "in_sched",
    subscription: "sub_1",
    payment_intent: "pi_sched",
    billing_reason: "subscription_cycle",
    amount_paid: 14900,
    currency: "pln",
    lines: { data: [{ period: { start: PERIOD_END, end: PERIOD_END + 30 * 86_400 } }], has_more: false },
  };
  const MSG = "Scheduled plan change on a Stripe-paid subscription NOT applied — cleared, manual handling";
  const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
  const scheduledErrors = () => vi.mocked(logger.error).mock.calls.filter(([m]) => m === MSG);

  it.each([
    ["data zmiany minęła", PAST],
    ["data zmiany w przyszłości", FUTURE],
  ])("%s → plan bez zmian, oba pola wyczyszczone, logger.error bez danych osobowych", async (_n, at) => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
    f.selects.push([{ ...ROW, scheduledChangeAt: at }]);

    expect((await deliver(INVOICE, "invoice.paid")).status).toBe(200);

    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]?.values).toEqual(
      expect.objectContaining({ status: "active", planId: PLAN_PRO.id, scheduledPlanId: null, scheduledChangeAt: null })
    );
    expect(scheduledErrors()).toEqual([[MSG, { eventId: "evt_1", subscriptionId: "sub-local", salonId: "salon-1" }]]);
    expect(f.committed.filter((w) => w.table === "subscription_payments")).toHaveLength(1);
  });

  it("tylko data bez planu docelowego → też wyczyszczone i zalogowane", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
    f.selects.push([{ ...ROW, scheduledPlanId: null }]);

    expect((await deliver(INVOICE, "invoice.paid")).status).toBe(200);

    expect(subWrites()[0]?.values).toEqual(
      expect.objectContaining({ planId: PLAN_PRO.id, scheduledPlanId: null, scheduledChangeAt: null })
    );
    expect(scheduledErrors()).toHaveLength(1);
  });

  it("bez zaplanowanej zmiany → bez logu i bez czyszczenia pól", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
    f.selects.push([{ ...ROW, scheduledPlanId: null, scheduledChangeAt: null }]);

    expect((await deliver(INVOICE, "invoice.paid")).status).toBe(200);

    expect(subWrites()[0]?.values).not.toHaveProperty("scheduledPlanId");
    expect(subWrites()[0]?.values).not.toHaveProperty("scheduledChangeAt");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("dawna symulacja sim_* → zmiana z minioną datą stosowana jak dotąd, bez logu błędu", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, id: "sim_1", status: "active" });
    f.selects.push([{ ...ROW, stripeSubscriptionId: "sim_1" }]);

    expect((await deliver({ ...INVOICE, subscription: "sim_1" }, "invoice.paid")).status).toBe(200);

    expect(subWrites()[0]?.values).toEqual(
      expect.objectContaining({ planId: "plan-basic", scheduledPlanId: null, scheduledChangeAt: null })
    );
    expect(scheduledErrors()).toEqual([]);
  });

  it("500: błąd bazy przy zapisie → rollback, pola zostają (Stripe ponowi)", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
    f.state.failNextSubscriptionWrite = { code: "08006" };
    f.selects.push([ROW]);

    expect((await deliver(INVOICE, "invoice.paid")).status).toBe(500);
    expect(f.committed).toEqual([]);
  });
});

// Plan opłaconej subskrypcji idzie za ceną zapłaconej pozycji faktury: obsługa
// zmienia cenę w Stripe bez proracji, nowa cena wchodzi z kolejną fakturą,
// a webhook ustawia wtedy plan w bazie. Cena spoza STRIPE_PRICE_BASIC/PRO →
// logger.error (same id), plan bez zmian.
describe("webhook invoice.paid — plan z ceny opłaconej pozycji faktury", () => {
  const PRICE_BASIC = "price_basic_test";
  const PRICE_PRO = "price_pro_test";
  const PLAN_BASIC_ROW = { id: "plan-basic" };
  const NEXT_START = PERIOD_END;
  const NEXT_END = PERIOD_END + 30 * 86_400;
  const ROW = {
    id: "sub-local",
    salonId: "salon-1",
    planId: PLAN_PRO.id,
    status: "active",
    stripeSubscriptionId: "sub_1",
    currentPeriodStart: new Date(PERIOD_START * 1000),
    currentPeriodEnd: new Date(PERIOD_END * 1000),
    canceledAt: null,
    scheduledPlanId: null as string | null,
    scheduledChangeAt: null as Date | null,
  };
  const periodLine = (price: Record<string, unknown>) => ({ period: { start: NEXT_START, end: NEXT_END }, ...price });
  const invoice = (lines: Array<Record<string, unknown>>) => ({
    id: "in_plan",
    subscription: "sub_1",
    payment_intent: "pi_plan",
    billing_reason: "subscription_cycle",
    amount_paid: 6027,
    currency: "pln",
    lines: { data: lines, has_more: false },
  });
  const CONTEXT = { eventId: "evt_1", invoiceId: "in_plan", subscriptionId: "sub-local", salonId: "salon-1" };
  const UNKNOWN_MSG = "Paid invoice price is not the price of one plan — plan unchanged, manual handling";
  const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");
  const payments = () => f.committed.filter((w) => w.table === "subscription_payments");
  const planSelects = () => f.wheres.filter((w) => w.op === "select" && w.table === "other");
  const saved = { basic: process.env.STRIPE_PRICE_BASIC, pro: process.env.STRIPE_PRICE_PRO };

  beforeEach(() => {
    process.env.STRIPE_PRICE_BASIC = PRICE_BASIC;
    process.env.STRIPE_PRICE_PRO = ` ${PRICE_PRO} `; // spacje na końcach jak w trasie zakupu
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "active" });
  });

  afterEach(() => {
    if (saved.basic === undefined) delete process.env.STRIPE_PRICE_BASIC;
    else process.env.STRIPE_PRICE_BASIC = saved.basic;
    if (saved.pro === undefined) delete process.env.STRIPE_PRICE_PRO;
    else process.env.STRIPE_PRICE_PRO = saved.pro;
  });

  it("cena Basic (obiekt price, starsze API) na wierszu Pro → plan Basic, płatność zapisana, 200", async () => {
    f.selects.push([ROW], [PLAN_BASIC_ROW]);

    expect((await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid")).status).toBe(200);

    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ status: "active", planId: "plan-basic" }));
    expect(payments()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ amount: "60.27", stripePaymentIntentId: "pi_plan" }) }),
    ]);
    expect(planSelects()).toHaveLength(1);
    expect(logger.info).toHaveBeenCalledWith("Plan changed to the plan of the paid invoice price", {
      eventId: "evt_1",
      subscriptionId: "sub-local",
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("odczyt planu po slugu z katalogu planów (subscription_plans.slug = basic)", async () => {
    f.selects.push([ROW], [PLAN_BASIC_ROW]);
    await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid");

    const q = new PgDialect().sqlToQuery(planSelects()[0]!.cond as SQL);
    expect(q.sql).toBe('"subscription_plans"."slug" = $1');
    expect(q.params).toEqual(["basic"]);
  });

  it("cena Pro (pricing.price_details.price, nowsze API) na wierszu Basic → plan Pro", async () => {
    f.selects.push([{ ...ROW, planId: "plan-basic" }], [{ id: PLAN_PRO.id }]);

    expect(
      (await deliver(invoice([periodLine({ pricing: { price_details: { price: PRICE_PRO } } })]), "invoice.paid")).status
    ).toBe(200);

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
  });

  it("cena tego samego planu → plan bez zmian, bez logu zmiany i bez czyszczenia pól", async () => {
    f.selects.push([ROW], [{ id: PLAN_PRO.id }]);

    await deliver(invoice([periodLine({ price: PRICE_PRO })]), "invoice.paid");

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(subWrites()[0]?.values).not.toHaveProperty("scheduledPlanId");
    expect(logger.info).not.toHaveBeenCalledWith("Plan changed to the plan of the paid invoice price", expect.anything());
  });

  it("faktura za wcześniejszy okres z ceną innego planu → plan bez zmian, płatność zapisana, info z samymi id", async () => {
    // Zapisany okres kończy się po okresie tej faktury (np. spóźnione invoice.paid za okres N po N+1).
    f.selects.push([{ ...ROW, currentPeriodEnd: new Date(NEXT_END * 1000 + 30 * 86_400_000) }]);

    expect((await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid")).status).toBe(200);

    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(subWrites()[0]?.values).not.toHaveProperty("scheduledPlanId");
    expect(payments()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ amount: "60.27", stripePaymentIntentId: "pi_plan" }) }),
    ]);
    expect(planSelects()).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith("Paid invoice for an earlier period — plan unchanged", {
      eventId: "evt_1",
      invoiceId: "in_plan",
      subscriptionId: "sub-local",
    });
    expect(logger.info).not.toHaveBeenCalledWith("Plan changed to the plan of the paid invoice price", expect.anything());
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("lista linii obcięta (has_more) z ceną innego planu → plan bez zmian, płatność zapisana, warn z samymi id", async () => {
    f.selects.push([ROW]);

    const inv = { ...invoice([periodLine({ price: { id: PRICE_BASIC } })]), lines: { data: [periodLine({ price: { id: PRICE_BASIC } })], has_more: true } };
    expect((await deliver(inv, "invoice.paid")).status).toBe(200);

    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ status: "active", planId: PLAN_PRO.id }));
    expect(subWrites()[0]?.values).not.toHaveProperty("scheduledPlanId");
    expect(payments()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ amount: "60.27", stripePaymentIntentId: "pi_plan" }) }),
    ]);
    expect(planSelects()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith("Paid invoice line list incomplete in the event — plan unchanged", {
      eventId: "evt_1",
      invoiceId: "in_plan",
      subscriptionId: "sub-local",
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("faktura bez zapisanego końca okresu → plan z ceny", async () => {
    f.selects.push([{ ...ROW, currentPeriodEnd: null }], [PLAN_BASIC_ROW]);

    await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid");

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: "plan-basic" }));
  });

  it("faktura bez okresu w liniach → plan nie jest czytany ani zmieniany", async () => {
    f.selects.push([ROW]);

    await deliver(invoice([{ price: { id: PRICE_BASIC } }]), "invoice.paid");

    expect(planSelects()).toEqual([]);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
  });

  it("ta sama faktura dostarczona dwa razy → ten sam plan, bez drugiego logu zmiany", async () => {
    const inv = invoice([periodLine({ price: { id: PRICE_BASIC } })]);
    f.selects.push([ROW], [PLAN_BASIC_ROW]);
    expect((await deliver(inv, "invoice.paid")).status).toBe(200);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: "plan-basic" }));

    // Drugie dostarczenie: wiersz po pierwszym zapisie (plan Basic, koniec okresu = koniec tej faktury).
    f.selects.push([{ ...ROW, planId: "plan-basic", currentPeriodEnd: new Date(NEXT_END * 1000) }], [PLAN_BASIC_ROW]);
    expect((await deliver(inv, "invoice.paid")).status).toBe(200);

    expect(subWrites()).toHaveLength(2);
    expect(subWrites()[1]?.values).toEqual(expect.objectContaining({ planId: "plan-basic" }));
    expect(subWrites()[1]?.values).not.toHaveProperty("scheduledPlanId");
    expect(planSelects()).toHaveLength(2);
    expect(vi.mocked(logger.info).mock.calls.filter(([m]) => m === "Plan changed to the plan of the paid invoice price")).toHaveLength(1);
    for (const p of payments()) expect(p.op).toBe("insert");
    expect(payments().map((p) => p.values)).toEqual([
      expect.objectContaining({ stripePaymentIntentId: "pi_plan" }),
      expect.objectContaining({ stripePaymentIntentId: "pi_plan" }),
    ]);
  });

  it("pozycja jednorazowa (start = end) z inną ceną jest pomijana — plan z pozycji okresowej", async () => {
    f.selects.push([ROW], [PLAN_BASIC_ROW]);

    await deliver(
      invoice([
        { period: { start: NEXT_START, end: NEXT_START }, price: { id: "price_one_time" } },
        periodLine({ price: { id: PRICE_BASIC } }),
      ]),
      "invoice.paid"
    );

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: "plan-basic" }));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("nieznana cena → 200, plan bez zmian, płatność zapisana, logger.error tylko z identyfikatorami", async () => {
    f.selects.push([ROW]);

    expect((await deliver(invoice([periodLine({ price: { id: "price_unknown" } })]), "invoice.paid")).status).toBe(200);

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(payments()).toHaveLength(1);
    expect(planSelects()).toEqual([]);
    expect(vi.mocked(logger.error).mock.calls.filter(([m]) => m === UNKNOWN_MSG)).toEqual([[UNKNOWN_MSG, CONTEXT]]);
  });

  it("brak STRIPE_PRICE_* w środowisku → cena nieznana: logger.error, plan bez zmian", async () => {
    delete process.env.STRIPE_PRICE_BASIC;
    delete process.env.STRIPE_PRICE_PRO;
    f.selects.push([ROW]);

    expect((await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid")).status).toBe(200);

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(logger.error).toHaveBeenCalledWith(UNKNOWN_MSG, CONTEXT);
  });

  it("dwie różne ceny planów w opłaconym okresie → logger.error, plan bez zmian", async () => {
    f.selects.push([ROW]);

    await deliver(
      invoice([periodLine({ price: { id: PRICE_BASIC } }), periodLine({ price: { id: PRICE_PRO } })]),
      "invoice.paid"
    );

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(logger.error).toHaveBeenCalledWith(UNKNOWN_MSG, CONTEXT);
  });

  it("dwie linie okresu: cena planu i cena spoza STRIPE_PRICE_* → wybór niejednoznaczny, plan bez zmian, logger.error z samymi id", async () => {
    f.selects.push([ROW]);

    expect(
      (
        await deliver(
          invoice([periodLine({ price: { id: PRICE_BASIC } }), periodLine({ price: { id: "price_unknown" } })]),
          "invoice.paid"
        )
      ).status
    ).toBe(200);

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(planSelects()).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(UNKNOWN_MSG, CONTEXT);
  });

  it("plan ceny nie istnieje w subscription_plans → logger.error, plan bez zmian", async () => {
    f.selects.push([ROW], []);

    expect((await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid")).status).toBe(200);

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(logger.error).toHaveBeenCalledWith(
      "Plan of the paid invoice price missing in subscription_plans — plan unchanged, manual handling",
      CONTEXT
    );
  });

  it("linie okresowe bez ceny → warn, plan bez zmian, bez logger.error", async () => {
    f.selects.push([ROW]);

    await deliver(invoice([periodLine({})]), "invoice.paid");

    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
    expect(logger.warn).toHaveBeenCalledWith("Paid invoice without a price on its period lines — plan unchanged", CONTEXT);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("stara zaplanowana zmiana na wierszu Stripe: plan z ceny, nie z zaplanowanej zmiany; pola wyczyszczone", async () => {
    f.selects.push([{ ...ROW, scheduledPlanId: "plan-basic", scheduledChangeAt: new Date(Date.now() - 86_400_000) }], [
      { id: PLAN_PRO.id },
    ]);

    await deliver(invoice([periodLine({ price: { id: PRICE_PRO } })]), "invoice.paid");

    expect(subWrites()[0]?.values).toEqual(
      expect.objectContaining({ planId: PLAN_PRO.id, scheduledPlanId: null, scheduledChangeAt: null })
    );
  });

  it("wiersz końcowy (canceled potwierdzone w Stripe) → plan nie jest czytany ani zmieniany", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, status: "canceled", canceled_at: PERIOD_START });
    f.selects.push([{ ...ROW, status: "canceled" }]);

    expect((await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid")).status).toBe(200);

    expect(planSelects()).toEqual([]);
    for (const w of subWrites()) expect(w.values).not.toHaveProperty("planId");
  });

  it("dawna symulacja sim_* → plan nie idzie za ceną", async () => {
    retrieveSubscription.mockResolvedValue({ ...STRIPE_SUB, id: "sim_1", status: "active" });
    f.selects.push([{ ...ROW, stripeSubscriptionId: "sim_1" }]);

    await deliver({ ...invoice([periodLine({ price: { id: PRICE_BASIC } })]), subscription: "sim_1" }, "invoice.paid");

    expect(planSelects()).toEqual([]);
    expect(subWrites()[0]?.values).toEqual(expect.objectContaining({ planId: PLAN_PRO.id }));
  });

  it("500: błąd bazy przy zapisie → rollback, plan bez zmian (Stripe ponowi)", async () => {
    f.state.failNextSubscriptionWrite = { code: "08006" };
    f.selects.push([ROW], [PLAN_BASIC_ROW]);

    expect((await deliver(invoice([periodLine({ price: { id: PRICE_BASIC } })]), "invoice.paid")).status).toBe(500);
    expect(f.committed).toEqual([]);
  });

  it("400: brak podpisu → nic nie zapisane", async () => {
    const res = await stripeWebhook(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: "{}" }));
    expect(res.status).toBe(400);
    expect(f.committed).toEqual([]);
  });

  it("customer.subscription.updated z nową ceną w Stripe nie zmienia planu (zapis bez planId, bez odczytu planu)", async () => {
    retrieveSubscription.mockResolvedValue({
      ...STRIPE_SUB,
      status: "active",
      items: {
        data: [
          { current_period_start: PERIOD_START, current_period_end: PERIOD_END, price: { id: PRICE_BASIC } },
        ],
      },
    });
    f.selects.push([ROW]);

    expect((await deliver({ id: "sub_1", status: "active" }, "customer.subscription.updated")).status).toBe(200);

    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]?.values).not.toHaveProperty("planId");
    expect(subWrites()[0]?.values).not.toHaveProperty("scheduledPlanId");
    expect(planSelects()).toEqual([]);
  });
});

describe("webhook checkout.session.completed — zakup Basic a liczba osób (przełącznik planów włączony)", () => {
  const STAFF_WARNING = "Subscription purchased while staff exceeds plan limit — salon keeps the plan, new staff blocked until within limit";

  beforeEach(() => {
    tiers.enforced = true;
  });

  it("aktywacja Basic przy 3 osobach (salon dodał osobę w trakcie płatności) → 200, plan zapisany, ostrzeżenie bez danych osobowych", async () => {
    f.selects.push([], [PLAN_BASIC], [], [{ value: 3 }]);

    const { status } = await deliver(
      webhookSession({ metadata: { salonId: "salon-1", planId: PLAN_BASIC.id, planSlug: "basic", userId: "owner-1" } })
    );

    expect(status).toBe(200);
    expect(f.committed.filter((w) => w.table === "salon_subscriptions")).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(STAFF_WARNING, { salonId: "salon-1", staff: 3, limit: 2 });
  });

  it("aktywacja Basic przy 2 osobach → bez ostrzeżenia", async () => {
    f.selects.push([], [PLAN_BASIC], [], [{ value: 2 }]);

    const { status } = await deliver(
      webhookSession({ metadata: { salonId: "salon-1", planId: PLAN_BASIC.id, planSlug: "basic", userId: "owner-1" } })
    );

    expect(status).toBe(200);
    expect(logger.warn).not.toHaveBeenCalledWith(STAFF_WARNING, expect.anything());
  });
});
