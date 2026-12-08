/**
 * Webhook Stripe `invoice.payment_failed` — e-mail do właściciela salonu (B2 PR3).
 *
 * - stan ze Stripe past_due + nowo zapisana próba → jeden e-mail (karta
 *   odrzucona, termin okresu łaski, link do opłacenia faktury, bez danych karty),
 * - ponowienie tego samego zdarzenia (konflikt na stripe_payment_intent_id) → bez drugiego e-maila,
 * - błąd wysyłki / wyjątek / brak właściciela albo adresu → log, webhook 200,
 * - Stripe mówi active (późne zdarzenie) albo próba bez zapisu → bez e-maila.
 * Baza: atrapa transakcji (subscription-db-fake); adres właściciela i wysyłka zamockowane.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import { logger } from "@/lib/logger";
import {
  PAYMENT_FAILED_EMAIL_SUBJECT,
  renderPaymentFailedEmail,
} from "@/lib/subscription-payment-failed";
import { PAST_DUE_GRACE_DAYS } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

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
const OWNER = "owner@example.test";
const PAY_URL = "https://invoice.stripe.com/i/acct_test/test_invoice_1";
// Koniec opłaconego okresu tuż przed „teraz”: okres łaski trwa.
const PERIOD_END = new Date(Date.now() - DAY_MS);
const GRACE_END = new Date(PERIOD_END.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS);
const DATE_PL = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/Warsaw",
});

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

const INVOICE = {
  id: "in_1",
  subscription: "sub_1",
  billing_reason: "subscription_cycle",
  amount_remaining: 6027,
  currency: "pln",
  hosted_invoice_url: PAY_URL,
};

let constructEvent: ReturnType<typeof vi.fn>;
let retrieveSubscription: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  constructEvent = vi.fn();
  retrieveSubscription = vi.fn().mockResolvedValue({ id: "sub_1", status: "past_due", cancel_at_period_end: false });
  mockIsConfigured.mockReturnValue(true);
  mockGetStripe.mockReturnValue({ webhooks: { constructEvent }, subscriptions: { retrieve: retrieveSubscription } });
  mockOwnerEmail.mockResolvedValue(OWNER);
  mockSendEmail.mockResolvedValue({ success: true });
});

async function deliver(object: Record<string, unknown>, eventId = "evt_fail_1") {
  constructEvent.mockReturnValue({ id: eventId, type: "invoice.payment_failed", data: { object } });
  const res = await stripeWebhook(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=ok" },
      body: JSON.stringify({}),
    })
  );
  return { status: res.status, body: await res.json() };
}

const failedPayments = () => f.committed.filter((w) => w.table === "subscription_payments");

describe("invoice.payment_failed — e-mail do właściciela salonu", () => {
  it("past_due, nowa próba → jeden e-mail: karta odrzucona, termin łaski, link do faktury, bez danych karty", async () => {
    f.selects.push([LOCAL]);

    const { status } = await deliver(INVOICE);

    expect(status).toBe(200);
    expect(failedPayments()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ status: "failed", stripePaymentIntentId: "stripe_pi_failed_evt_fail_1" }) }),
    ]);
    expect(mockOwnerEmail).toHaveBeenCalledWith("salon-1");
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const msg = mockSendEmail.mock.calls[0]![0] as Record<string, string | boolean>;
    expect(msg).toEqual(
      expect.objectContaining({
        to: OWNER,
        salonId: "salon-1",
        subject: PAYMENT_FAILED_EMAIL_SUBJECT,
      })
    );
    const text = String(msg.text);
    expect(text).toContain("płatność kartą została odrzucona");
    expect(text).toContain(`masz ${PAST_DUE_GRACE_DAYS} dni`);
    expect(text).toContain(DATE_PL.format(GRACE_END));
    expect(text).toContain(PAY_URL);
    expect(text).toContain(SUPPORT_CONTACT);
    expect(String(msg.html)).toContain(PAY_URL);
    // Bez danych karty i bez kwoty.
    expect(text).not.toMatch(/\*{4}|\b\d{4}\b.*karta|visa|mastercard|60[.,]27/i);
    // Link do faktury nie trafia do logów.
    const logged = JSON.stringify([
      (logger.info as ReturnType<typeof vi.fn>).mock.calls,
      (logger.warn as ReturnType<typeof vi.fn>).mock.calls,
      (logger.error as ReturnType<typeof vi.fn>).mock.calls,
    ]);
    expect(logged).not.toContain(PAY_URL);
    expect(logged).not.toContain(OWNER);
  });

  it("ponowienie tego samego zdarzenia (konflikt na próbie) → bez drugiego e-maila", async () => {
    f.selects.push([LOCAL]);
    expect((await deliver(INVOICE)).status).toBe(200);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);

    // Stripe ponawia to samo zdarzenie: wiersz próby już jest (ON CONFLICT DO NOTHING → brak wiersza).
    f.state.paymentInsertResult = [];
    f.selects.push([{ ...LOCAL, status: "past_due" }]);
    expect((await deliver(INVOICE)).status).toBe(200);

    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      "Payment failed e-mail not sent for this event",
      expect.objectContaining({ eventId: "evt_fail_1", reason: "attempt_already_notified" })
    );
  });

  it("kolejna próba Stripe (nowe zdarzenie) → kolejny e-mail", async () => {
    f.selects.push([LOCAL]);
    await deliver(INVOICE, "evt_fail_1");
    f.selects.push([{ ...LOCAL, status: "past_due" }]);
    await deliver(INVOICE, "evt_fail_2");
    expect(mockSendEmail).toHaveBeenCalledTimes(2);
  });

  it("błąd wysyłki (dostawca) → 200 + logger.error, stan i próba zapisane", async () => {
    mockSendEmail.mockResolvedValue({ success: false, error: "provider_http_500_application_error" });
    f.selects.push([LOCAL]);

    const { status, body } = await deliver(INVOICE);

    expect(status).toBe(200);
    expect(body).toEqual({ received: true });
    expect(failedPayments()).toHaveLength(1);
    expect(logger.error).toHaveBeenCalledWith(
      "Payment failed e-mail NOT sent",
      expect.objectContaining({ salonId: "salon-1", reason: "provider_http_500_application_error" })
    );
  });

  it("wyjątek przy wysyłce → 200 + logger.error", async () => {
    mockSendEmail.mockRejectedValue(new Error("boom"));
    f.selects.push([LOCAL]);

    expect((await deliver(INVOICE)).status).toBe(200);
    expect(logger.error).toHaveBeenCalledWith(
      "Payment failed e-mail NOT sent",
      expect.objectContaining({ reason: "exception" })
    );
  });

  it("błąd bazy w transakcji → 500, ani odczyt adresu właściciela, ani wysyłka nie są wołane", async () => {
    f.state.failNextSubscriptionWrite = { code: "57P01" };
    f.selects.push([LOCAL]);

    const { status } = await deliver(INVOICE);

    expect(status).toBe(500);
    expect(f.committed).toEqual([]);
    expect(mockOwnerEmail).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("błąd odczytu adresu właściciela → 200 + logger.error, bez wysyłki", async () => {
    mockOwnerEmail.mockRejectedValue(Object.assign(new Error("db down"), { code: "57P01" }));
    f.selects.push([LOCAL]);

    expect((await deliver(INVOICE)).status).toBe(200);
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      "Payment failed e-mail NOT sent",
      expect.objectContaining({ reason: "exception" })
    );
  });

  it("brak właściciela albo adresu → log warn, bez wysyłki, 200", async () => {
    mockOwnerEmail.mockResolvedValue(null);
    f.selects.push([LOCAL]);

    expect((await deliver(INVOICE)).status).toBe(200);
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "Payment failed e-mail NOT sent — salon owner has no e-mail address",
      expect.objectContaining({ eventId: "evt_fail_1", salonId: "salon-1", subscriptionId: "sub-local" })
    );
  });

  it("salon demonstracyjny (wysyłka pominięta) → info, bez logger.error", async () => {
    mockSendEmail.mockResolvedValue({ success: false, error: "demo_salon", skipped: "demo_salon" });
    f.selects.push([LOCAL]);

    expect((await deliver(INVOICE)).status).toBe(200);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("Payment failed e-mail skipped — demo salon", expect.any(Object));
  });

  it("Stripe mówi active (późne zdarzenie) → bez e-maila", async () => {
    retrieveSubscription.mockResolvedValue({ id: "sub_1", status: "active" });
    f.selects.push([LOCAL]);

    expect((await deliver(INVOICE)).status).toBe(200);
    expect(mockOwnerEmail).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("nieczytelna kwota (próba bez zapisu, brak klucza idempotencji) → bez e-maila + info", async () => {
    f.selects.push([LOCAL]);

    expect((await deliver({ ...INVOICE, amount_remaining: undefined })).status).toBe(200);
    expect(failedPayments()).toEqual([]);
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      "Payment failed e-mail not sent for this event",
      expect.objectContaining({ reason: "attempt_not_recorded" })
    );
  });

  it("brak wiersza subskrypcji → 200, bez e-maila", async () => {
    f.selects.push([]);
    expect((await deliver(INVOICE)).status).toBe(200);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});

describe("renderPaymentFailedEmail", () => {
  const now = new Date("2026-12-08T12:00:00Z");

  it("po okresie łaski: zdanie o trybie tylko do odczytu zamiast terminu", () => {
    const { text } = renderPaymentFailedEmail({ graceEndsAt: new Date("2026-12-01T00:00:00Z"), payUrl: PAY_URL, now });
    expect(text).toContain("Panel jest teraz w trybie tylko do odczytu");
    expect(text).not.toContain(`masz ${PAST_DUE_GRACE_DAYS} dni`);
  });

  it("bez terminu łaski (brak końca okresu): tryb tylko do odczytu", () => {
    const { text } = renderPaymentFailedEmail({ graceEndsAt: null, payUrl: PAY_URL, now });
    expect(text).toContain("Panel jest teraz w trybie tylko do odczytu");
  });

  it("link spoza http(s) albo brak linku → bez przycisku i bez linku, kontakt zostaje", () => {
    for (const payUrl of ["javascript:alert(1)", null]) {
      const { html, text } = renderPaymentFailedEmail({ graceEndsAt: new Date("2026-12-12T00:00:00Z"), payUrl, now });
      expect(html).not.toContain("javascript:");
      expect(html).not.toContain("Opłać fakturę");
      expect(text).toContain(SUPPORT_CONTACT);
      expect(text).toContain("12 grudnia 2026");
    }
  });
});
