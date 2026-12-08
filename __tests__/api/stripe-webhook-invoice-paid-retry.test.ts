/**
 * Webhook Stripe: `invoice.paid` po nieudanej próbie tej samej faktury (błąd z recenzji #827).
 *
 * Starsza wersja API endpointu webhooka podaje `invoice.payment_intent`, a kolejne
 * próby zapłaty tej samej faktury mają ten sam PaymentIntent. `invoice.payment_failed`
 * zapisuje wiersz „failed” z tym identyfikatorem; późniejsze `invoice.paid` musi
 * zmienić ten wiersz na „succeeded” (kwota i data z udanej płatności), nigdy odwrotnie:
 * - spóźnione / ponowione `invoice.payment_failed` po `invoice.paid` nie nadpisuje succeeded
 *   i nie wysyła e-maila,
 * - ponowione `invoice.paid` jest idempotentne (jeden wiersz, data pierwszej zapłaty),
 * - e-mail o nieudanej płatności tylko przy nowo zapisanej próbie failed (#827, bez zmian).
 * Baza: atrapa transakcji z emulacją indeksu unikalnego na stripe_payment_intent_id
 * (`setWhere` z prawdziwego SQL drizzle oceniany na istniejącym wierszu).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);

const { mockGetStripe, mockIsConfigured, mockSendEmail, mockOwnerEmail } = vi.hoisted(() => ({
  mockGetStripe: vi.fn(),
  mockIsConfigured: vi.fn(),
  mockSendEmail: vi.fn(),
  mockOwnerEmail: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("@/lib/stripe", () => ({
  getStripe: (...a: unknown[]) => mockGetStripe(...a),
  isStripeWebhookConfigured: (...a: unknown[]) => mockIsConfigured(...a),
  getStripeWebhookSecret: () => (mockIsConfigured() ? "mock-webhook-secret" : null),
}));
vi.mock("@/lib/deposit-confirmation", () => ({ confirmDepositPayment: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: (...a: unknown[]) => mockSendEmail(...a),
}));
vi.mock("@/lib/server/system", () => ({
  findSalonOwnerEmail: (...a: unknown[]) => mockOwnerEmail(...a),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIOD_END = new Date(Date.now() - DAY_MS);
const PI = "pi_retry_1";

const LOCAL = {
  id: "sub-local",
  salonId: "salon-1",
  planId: "plan-basic",
  status: "active",
  stripeSubscriptionId: "sub_1",
  currentPeriodStart: new Date(PERIOD_END.getTime() - 30 * DAY_MS),
  currentPeriodEnd: PERIOD_END,
  canceledAt: null,
  scheduledPlanId: null,
  scheduledChangeAt: null,
};

// Starsza wersja API: faktura niesie payment_intent (ten sam przy każdej próbie).
const FAILED_INVOICE = {
  id: "in_1",
  subscription: "sub_1",
  billing_reason: "subscription_cycle",
  payment_intent: PI,
  amount_remaining: 6027,
  currency: "pln",
  hosted_invoice_url: "https://invoice.stripe.com/i/acct_test/in_1",
};
// Udana płatność tej samej faktury (inna kwota, żeby odróżnić źródło kwoty).
const PAID_INVOICE = {
  id: "in_1",
  subscription: "sub_1",
  billing_reason: "subscription_cycle",
  payment_intent: PI,
  amount_paid: 6150,
  currency: "pln",
};

let constructEvent: ReturnType<typeof vi.fn>;
let retrieveSubscription: ReturnType<typeof vi.fn>;

function stripeSays(status: string) {
  retrieveSubscription.mockResolvedValue({ id: "sub_1", status, cancel_at_period_end: false });
}

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  f.state.emulatePaymentsUnique = true;
  constructEvent = vi.fn();
  retrieveSubscription = vi.fn();
  stripeSays("past_due");
  mockIsConfigured.mockReturnValue(true);
  mockGetStripe.mockReturnValue({ webhooks: { constructEvent }, subscriptions: { retrieve: retrieveSubscription } });
  mockOwnerEmail.mockResolvedValue("owner@example.test");
  mockSendEmail.mockResolvedValue({ success: true });
});

afterEach(() => {
  vi.useRealTimers();
});

async function deliver(type: string, object: Record<string, unknown>, eventId: string, subStatus = "active") {
  f.selects.push([{ ...LOCAL, status: subStatus }]);
  constructEvent.mockReturnValue({ id: eventId, type, data: { object } });
  const res = await stripeWebhook(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=ok" },
      body: "{}",
    })
  );
  return res.status;
}

const failed = (eventId = "evt_fail_1") => deliver("invoice.payment_failed", FAILED_INVOICE, eventId);
const paid = (eventId = "evt_paid_1") => deliver("invoice.paid", PAID_INVOICE, eventId, "past_due");

describe("invoice.paid po nieudanej próbie tej samej faktury (ten sam payment_intent)", () => {
  it("failed → paid: jeden wiersz, status succeeded, kwota i data z udanej płatności", async () => {
    expect(await failed()).toBe(200);
    expect(f.payments.get(PI)).toEqual(expect.objectContaining({ status: "failed", amount: "60.27", paid_at: null }));

    vi.useFakeTimers({ toFake: ["Date"] });
    const paidAt = new Date("2026-12-09T10:00:00Z");
    vi.setSystemTime(paidAt);
    stripeSays("active");
    expect(await paid()).toBe(200);

    expect(f.payments.size).toBe(1);
    expect(f.payments.get(PI)).toEqual(
      expect.objectContaining({
        stripe_payment_intent_id: PI,
        status: "succeeded",
        amount: "61.50",
        currency: "PLN",
        paid_at: paidAt,
        subscription_id: "sub-local",
        salon_id: "salon-1",
      })
    );
    // E-mail tylko przy zapisanej próbie failed (#827); paid nie wysyła nic.
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  it("spóźnione invoice.payment_failed po invoice.paid → succeeded zostaje, bez e-maila", async () => {
    stripeSays("active");
    expect(await paid()).toBe(200);
    const before = { ...f.payments.get(PI) };
    expect(before).toEqual(expect.objectContaining({ status: "succeeded", amount: "61.50" }));

    // Nawet gdy Stripe chwilowo mówi past_due, próba trafia w konflikt (duplikat).
    stripeSays("past_due");
    expect(await failed("evt_fail_late")).toBe(200);

    expect(f.payments.size).toBe(1);
    expect(f.payments.get(PI)).toEqual(before);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("failed → paid → ponowione failed (redelivery) → nadal succeeded, jeden e-mail", async () => {
    await failed("evt_fail_1");
    stripeSays("active");
    await paid();
    stripeSays("past_due");
    await failed("evt_fail_1");

    expect(f.payments.get(PI)).toEqual(expect.objectContaining({ status: "succeeded", amount: "61.50" }));
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
  });

  it("ponowione invoice.paid jest idempotentne: jeden wiersz, data pierwszej zapłaty", async () => {
    await failed();
    stripeSays("active");
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = new Date("2026-12-09T10:00:00Z");
    vi.setSystemTime(first);
    expect(await paid("evt_paid_1")).toBe(200);

    vi.setSystemTime(new Date("2026-12-09T11:00:00Z"));
    expect(await paid("evt_paid_1")).toBe(200);
    expect(await paid("evt_paid_2")).toBe(200);

    expect(f.payments.size).toBe(1);
    expect(f.payments.get(PI)).toEqual(expect.objectContaining({ status: "succeeded", paid_at: first }));
    const paymentWrites = f.committed.filter((w) => w.table === "subscription_payments");
    // insert failed + jedna zmiana na succeeded; powtórki paid nic nie zapisują.
    expect(paymentWrites.map((w) => [w.op, w.values.status])).toEqual([
      ["insert", "failed"],
      ["update", "succeeded"],
    ]);
  });

  it("paid bez wcześniejszej próby → zwykły wpis succeeded (bez zmian)", async () => {
    stripeSays("active");
    await paid();
    expect(f.payments.get(PI)).toEqual(expect.objectContaining({ status: "succeeded", amount: "61.50" }));
    expect(f.committed.filter((w) => w.table === "subscription_payments").map((w) => w.op)).toEqual(["insert"]);
  });
});
