/**
 * Webhook Stripe — `charge.refunded`: pełny zwrot płatności za plan kończy
 * subskrypcję od razu (regulamin 14.3: odstąpienie w 14 dni = pełny zwrot
 * i koniec umowy ze skutkiem natychmiastowym).
 *
 * Problem z produkcji (09.12): pełny zwrot w panelu Stripe nie kończył
 * subskrypcji — Stripe pobrałby kolejną opłatę, a panel pokazywał plan.
 *
 * Powiązanie zwrot → subskrypcja: w wersji API biblioteki (2026-01-28.clover)
 * Charge nie ma pola `invoice`; fakturę płatności zwraca
 * `invoicePayments.list({ payment: { type: "payment_intent", payment_intent } })`,
 * a subskrypcję — `invoice.parent.subscription_details.subscription`.
 * Zdarzenia z punktu końcowego na starszej wersji API mają jeszcze
 * `charge.invoice` — wtedy bez listy płatności faktur.
 *
 * Kody HTTP: 200 (anulowano, już zakończona, zwrot częściowy, płatność nie za
 * plan), 400 (brak podpisu), 500 (błąd Stripe przy anulowaniu, subskrypcja
 * nadal żywa — Stripe ponowi zdarzenie; tak jak anulowanie podwójnego zakupu).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import { logger } from "@/lib/logger";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { purchaseBlock, resolveSalonAccess, type SalonPurchaseAccessRow } from "@/lib/subscription-predicates";

const f = await vi.hoisted(async () =>
  (await import("./subscription-db-fake")).createSubscriptionDbFake()
);

const { mockGetStripe } = vi.hoisted(() => ({ mockGetStripe: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: f.db }));
vi.mock("@/lib/stripe", () => ({
  getStripe: (...a: unknown[]) => mockGetStripe(...a),
  getStripeWebhookSecret: () => "mock-webhook-secret",
}));
vi.mock("@/lib/deposit-confirmation", () => ({ confirmDepositPayment: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const ACTIVE = { id: "sub_1", status: "active", cancel_at_period_end: false, canceled_at: null };
const CANCELED = { id: "sub_1", status: "canceled", cancel_at_period_end: false, canceled_at: 1785888000 };
const LOCAL = {
  id: "sub-local",
  salonId: "salon-1",
  planId: "plan-basic",
  status: "active",
  stripeSubscriptionId: "sub_1",
  canceledAt: null,
};

let constructEvent: ReturnType<typeof vi.fn>;
let retrieveSubscription: ReturnType<typeof vi.fn>;
let cancelSubscription: ReturnType<typeof vi.fn>;
let listInvoicePayments: ReturnType<typeof vi.fn>;
let retrieveInvoice: ReturnType<typeof vi.fn>;

/** Płatność za plan: payment_intent → płatność faktury → faktura subskrypcji (nowe API). */
function stripeClient() {
  constructEvent = vi.fn();
  retrieveSubscription = vi.fn().mockResolvedValue(ACTIVE);
  cancelSubscription = vi.fn().mockImplementation(async () => {
    retrieveSubscription.mockResolvedValue(CANCELED);
    return CANCELED;
  });
  listInvoicePayments = vi.fn().mockResolvedValue({ data: [{ id: "inpay_1", invoice: "in_1" }] });
  retrieveInvoice = vi.fn().mockResolvedValue({
    id: "in_1",
    billing_reason: "subscription_create",
    parent: { subscription_details: { subscription: "sub_1" } },
  });
  mockGetStripe.mockReturnValue({
    webhooks: { constructEvent },
    subscriptions: { retrieve: retrieveSubscription, cancel: cancelSubscription },
    invoicePayments: { list: listInvoicePayments },
    invoices: { retrieve: retrieveInvoice },
  });
}

function charge(overrides: Record<string, unknown> = {}) {
  return {
    id: "ch_1",
    object: "charge",
    amount: 6027,
    amount_refunded: 6027,
    refunded: true,
    currency: "pln",
    payment_intent: "pi_1",
    ...overrides,
  };
}

async function deliver(object: Record<string, unknown>, type = "charge.refunded") {
  constructEvent.mockReturnValue({ id: "evt_r1", type, data: { object } });
  const res = await stripeWebhook(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=ok" },
      body: JSON.stringify({}),
    })
  );
  return { status: res.status, body: await res.json() };
}

const subWrites = () => f.committed.filter((w) => w.table === "salon_subscriptions");

const DAY_MS = 86_400_000;
/**
 * Data utworzenia wiersza (tydzień temu) liczona raz: `accessAfter` wołany dwa razy w jednym teście
 * daje ten sam `createdAt`, więc porównanie stanu przed/po nie zależy od upływu milisekund (CI pod coverage).
 */
const CREATED_AT = new Date(Date.now() - 7 * DAY_MS);
/** Koniec opłaconego okresu za ~3 tygodnie (salon odstępuje w 14 dni od zakupu). */
const periodEnd = () => new Date(Date.now() + 21 * DAY_MS);

type LocalRow = Omit<typeof LOCAL, "canceledAt"> & { currentPeriodEnd?: Date | null; canceledAt: Date | null };

/**
 * Wartość `currentPeriodEnd` z zapisu: Date albo SQL `least(current_period_end, $1::timestamp)`
 * (refundedPeriodEndSql) policzony na zapisanym końcu okresu tak jak w Postgresie (`least` pomija NULL).
 * Inny SQL → wyjątek, nie zgadywanie. Prawdziwy Postgres: __tests__/pg/subscription-locks.pg.test.ts (r1–r4).
 */
function periodEndValue(value: unknown, stored: Date | null | undefined): Date | null {
  if (value === undefined) return stored ?? null;
  if (value === null || value instanceof Date) return value;
  const { sql, params } = new PgDialect().sqlToQuery(value as SQL);
  if (!/^least\((?:"salon_subscriptions"\.)?"current_period_end", \$1::timestamp\)$/.test(sql)) {
    throw new Error(`currentPeriodEnd: nieoczekiwany SQL ${sql}`);
  }
  const at = new Date(params[0] as string);
  return stored && stored.getTime() < at.getTime() ? stored : at;
}

/** Wiersz po zapisach handlera (zatwierdzone UPDATE-y nałożone po kolei) → wiersz dostępu. */
function accessAfter(row: LocalRow): SalonPurchaseAccessRow {
  const merged = subWrites().reduce<Record<string, unknown>>(
    (r, w) => ({
      ...r,
      ...w.values,
      currentPeriodEnd: periodEndValue(w.values.currentPeriodEnd, r.currentPeriodEnd as Date | null | undefined),
    }),
    { ...row }
  );
  return {
    status: merged.status as string,
    planSlug: "basic",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: (merged.currentPeriodEnd as Date | null | undefined) ?? null,
    createdAt: CREATED_AT,
    stripeSubscriptionId: row.stripeSubscriptionId,
    pilotEndsAt: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  stripeClient();
});

describe("webhook charge.refunded — pełny zwrot płatności za plan", () => {
  it("anuluje subskrypcję raz, natychmiast, bez proraty i bez faktury; salon od razu canceled", async () => {
    f.selects.push([LOCAL]);

    const { status } = await deliver(charge());

    expect(status).toBe(200);
    expect(listInvoicePayments).toHaveBeenCalledWith({
      payment: { type: "payment_intent", payment_intent: "pi_1" },
      limit: 1,
    });
    expect(retrieveInvoice).toHaveBeenCalledWith("in_1");
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(cancelSubscription).toHaveBeenCalledWith("sub_1", {
      invoice_now: false,
      prorate: false,
      cancellation_details: { comment: "full_refund" },
    });
    // Stan lokalny ze Stripe pod blokadą (jak customer.subscription.deleted), bez czekania na drugie zdarzenie.
    expect(subWrites()).toEqual([
      expect.objectContaining({ op: "update", values: expect.objectContaining({ status: "canceled" }) }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("PLAN_REFUND_SUBSCRIPTION_CANCELED"),
      { eventId: "evt_r1", chargeId: "ch_1", invoiceId: "in_1", stripeSubscriptionId: "sub_1" }
    );
  });

  it("zdarzenie ze starszej wersji API (charge.invoice) → faktura bez listy płatności faktur", async () => {
    f.selects.push([LOCAL]);

    expect((await deliver(charge({ invoice: "in_1" }))).status).toBe(200);

    expect(listInvoicePayments).not.toHaveBeenCalled();
    expect(retrieveInvoice).toHaveBeenCalledWith("in_1");
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
  });

  it("faktura w starym formacie (invoice.subscription) → ta sama subskrypcja", async () => {
    retrieveInvoice.mockResolvedValue({ id: "in_1", subscription: "sub_1" });
    f.selects.push([LOCAL]);

    expect((await deliver(charge())).status).toBe(200);
    expect(cancelSubscription.mock.calls.map((c) => c[0])).toEqual(["sub_1"]);
  });

  it("pełny zwrot rozpoznany po kwocie (amount_refunded === amount, bez pola refunded) → anulowanie", async () => {
    f.selects.push([LOCAL]);
    expect((await deliver(charge({ refunded: undefined, amount_refunded: 6027 }))).status).toBe(200);
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
  });

  it("brak wiersza salonu dla subskrypcji → anulowanie w Stripe i tak, 200 + warn", async () => {
    f.selects.push([]);

    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(subWrites()).toEqual([]);
  });
});

describe("webhook charge.refunded — bez anulowania, 200", () => {
  it("zwrot częściowy → logger.warn z samymi id, bez anulowania i bez zapisu", async () => {
    expect((await deliver(charge({ amount_refunded: 2411, refunded: false }))).status).toBe(200);

    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(f.committed).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("PLAN_PAYMENT_PARTIAL_REFUND"),
      {
        eventId: "evt_r1",
        chargeId: "ch_1",
        invoiceId: "in_1",
        stripeSubscriptionId: "sub_1",
        amount: 6027,
        amountRefunded: 2411,
      }
    );
  });

  it("płatność nie za plan (zadatek/bon: brak płatności faktury) → pominięta", async () => {
    listInvoicePayments.mockResolvedValue({ data: [] });

    expect((await deliver(charge())).status).toBe(200);

    expect(listInvoicePayments).toHaveBeenCalledWith({
      payment: { type: "payment_intent", payment_intent: "pi_1" },
      limit: 1,
    });
    expect(retrieveInvoice).not.toHaveBeenCalled();
    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(f.committed).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("charge bez payment_intent i bez invoice → pominięta, bez wywołań Stripe", async () => {
    expect((await deliver(charge({ payment_intent: null }))).status).toBe(200);
    expect(listInvoicePayments).not.toHaveBeenCalled();
    expect(cancelSubscription).not.toHaveBeenCalled();
  });

  it("faktura bez subskrypcji (jednorazowa) → pominięta", async () => {
    retrieveInvoice.mockResolvedValue({ id: "in_1", parent: null });
    expect((await deliver(charge())).status).toBe(200);
    expect(retrieveInvoice).toHaveBeenCalledWith("in_1");
    expect(retrieveSubscription).not.toHaveBeenCalled();
    expect(cancelSubscription).not.toHaveBeenCalled();
  });

  it("subskrypcja już canceled (np. podwójny zakup, powtórzone zdarzenie) → 200, bez drugiego anulowania", async () => {
    retrieveSubscription.mockResolvedValue(CANCELED);
    // wiersz po wcześniejszym zakończeniu: canceled, okres już minął
    f.selects.push([{ ...LOCAL, status: "canceled", currentPeriodEnd: new Date(Date.now() - 60_000) }]);

    expect((await deliver(charge())).status).toBe(200);

    expect(retrieveSubscription).toHaveBeenCalledWith("sub_1");
    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(subWrites()).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("to samo zdarzenie dostarczone dwa razy → anulowanie raz", async () => {
    f.selects.push([LOCAL]);
    expect((await deliver(charge())).status).toBe(200);
    f.selects.push([{ ...LOCAL, status: "canceled" }]);
    expect((await deliver(charge())).status).toBe(200);
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
  });

  it("subskrypcji nie ma w Stripe (resource_missing) → 200, bez anulowania, warn", async () => {
    retrieveSubscription.mockRejectedValue(
      Object.assign(new Error("No such subscription"), { type: "StripeInvalidRequestError", code: "resource_missing" })
    );

    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(f.committed).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("PLAN_REFUND_SUBSCRIPTION_MISSING"),
      expect.objectContaining({ eventId: "evt_r1", stripeSubscriptionId: "sub_1" })
    );
  });

  it("równoległa dostawa: cancel zwraca błąd, a subskrypcja jest już canceled → 200, bez error", async () => {
    cancelSubscription.mockImplementation(async () => {
      retrieveSubscription.mockResolvedValue(CANCELED);
      throw Object.assign(new Error("already canceled"), { type: "StripeInvalidRequestError" });
    });
    f.selects.push([LOCAL]);

    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("inny typ zdarzenia z obiektem charge (charge.succeeded) → nieobsługiwany, 200", async () => {
    expect((await deliver(charge(), "charge.succeeded")).status).toBe(200);
    expect(listInvoicePayments).not.toHaveBeenCalled();
  });
});

describe("webhook charge.refunded — 400/500", () => {
  it("500: Stripe niedostępny przy anulowaniu, subskrypcja nadal aktywna → error z samymi id, Stripe ponowi", async () => {
    cancelSubscription.mockRejectedValue(
      Object.assign(new Error("Stripe API unavailable"), { type: "StripeConnectionError" })
    );

    expect((await deliver(charge())).status).toBe(500);

    expect(f.committed).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("PLAN_REFUND_CANCEL_FAILED"),
      expect.objectContaining({ eventId: "evt_r1", chargeId: "ch_1", stripeSubscriptionId: "sub_1" })
    );
  });

  it("ponowienie po błędzie anulowania → anuluje", async () => {
    cancelSubscription
      .mockRejectedValueOnce(Object.assign(new Error("Stripe API unavailable"), { type: "StripeConnectionError" }))
      .mockImplementationOnce(async () => {
        retrieveSubscription.mockResolvedValue(CANCELED);
        return CANCELED;
      });

    expect((await deliver(charge())).status).toBe(500);
    f.selects.push([LOCAL]);
    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(2);
    expect(subWrites()).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ status: "canceled" }) }),
    ]);
  });

  it("500: błąd odczytu płatności faktury → Stripe ponowi, bez anulowania", async () => {
    listInvoicePayments.mockRejectedValue(Object.assign(new Error("timeout"), { type: "StripeConnectionError" }));
    expect((await deliver(charge())).status).toBe(500);
    expect(cancelSubscription).not.toHaveBeenCalled();
  });

  it("400: brak podpisu → nic nie anulowane", async () => {
    const res = await stripeWebhook(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: "{}" }));
    expect(res.status).toBe(400);
    expect(cancelSubscription).not.toHaveBeenCalled();
  });
});

describe("webhook charge.refunded — pełny zwrot kończy dostęp od razu (B1 z recenzji #857)", () => {
  it("(a) aktywny plan z opłaconym okresem → tylko odczyt, można kupić ponownie", async () => {
    const row: LocalRow = { ...LOCAL, currentPeriodEnd: periodEnd() };
    f.selects.push([row]);
    // przed zwrotem: pełny dostęp
    expect(resolveSalonAccess([accessAfter(row)], new Date()).mode).toBe("full");

    expect((await deliver(charge())).status).toBe(200);

    const after = accessAfter(row);
    const now = new Date();
    expect(after.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(resolveSalonAccess([after], now)).toEqual(
      expect.objectContaining({ mode: "read_only", state: "canceled" })
    );
    expect(purchaseBlock([after], now)).toBeNull();
    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]!.values).toEqual(
      expect.objectContaining({ status: "canceled", canceledAt: new Date(CANCELED.canceled_at * 1000) })
    );
  });

  it("(b) wiersz już canceled z cancel_at_period_end → tylko odczyt, zakup odblokowany, canceledAt bez zmian", async () => {
    const canceledAt = new Date(Date.now() - DAY_MS);
    const row: LocalRow = { ...LOCAL, status: "canceled", canceledAt, currentPeriodEnd: periodEnd() };
    retrieveSubscription.mockResolvedValue({ ...ACTIVE, cancel_at_period_end: true });
    f.selects.push([row]);
    // przed zwrotem: pełny dostęp do końca okresu i blokada zakupu
    expect(purchaseBlock([accessAfter(row)], new Date())).not.toBeNull();

    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    const after = accessAfter(row);
    const now = new Date();
    expect(resolveSalonAccess([after], now)).toEqual(
      expect.objectContaining({ mode: "read_only", state: "canceled" })
    );
    expect(purchaseBlock([after], now)).toBeNull();
    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]!.values).toEqual(expect.objectContaining({ status: "canceled", canceledAt }));
  });

  it("(c) zwrot częściowy → currentPeriodEnd bez zmian, pełny dostęp zostaje", async () => {
    const row: LocalRow = { ...LOCAL, currentPeriodEnd: periodEnd() };
    f.selects.push([row]);

    expect((await deliver(charge({ amount_refunded: 2411, refunded: false }))).status).toBe(200);

    expect(subWrites()).toEqual([]);
    expect(accessAfter(row).currentPeriodEnd).toEqual(row.currentPeriodEnd);
    expect(resolveSalonAccess([accessAfter(row)], new Date()).mode).toBe("full");
  });

  it("subskrypcja zakończona w Stripe przed zwrotem, wiersz canceled z opłaconym okresem → okres ucięty, bez drugiego anulowania", async () => {
    retrieveSubscription.mockResolvedValue(CANCELED);
    const row: LocalRow = { ...LOCAL, status: "canceled", canceledAt: new Date(), currentPeriodEnd: periodEnd() };
    f.selects.push([row]);

    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).not.toHaveBeenCalled();
    const now = new Date();
    expect(resolveSalonAccess([accessAfter(row)], now).mode).toBe("read_only");
    expect(purchaseBlock([accessAfter(row)], now)).toBeNull();
  });

  it("idempotencja: to samo zdarzenie drugi raz (wiersz po pierwszym zapisie) → bez zapisu, stan bez zmian", async () => {
    const row: LocalRow = { ...LOCAL, currentPeriodEnd: periodEnd() };
    f.selects.push([row]);
    expect((await deliver(charge())).status).toBe(200);
    const afterFirst = accessAfter(row);
    expect(subWrites()).toHaveLength(1);

    f.selects.push([{ ...row, ...subWrites()[0]!.values, currentPeriodEnd: afterFirst.currentPeriodEnd }]);
    expect((await deliver(charge())).status).toBe(200);

    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(subWrites()).toHaveLength(1);
    expect(accessAfter(row)).toEqual(afterFirst);
  });

  it("500: Stripe pod blokadą nie pokazuje końca subskrypcji → bez zapisu, error, Stripe ponowi", async () => {
    cancelSubscription.mockResolvedValue(CANCELED); // odczyt dalej pokazuje active
    f.selects.push([{ ...LOCAL, currentPeriodEnd: periodEnd() }]);

    expect((await deliver(charge())).status).toBe(500);

    expect(subWrites()).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("PLAN_REFUND_NOT_ENDED_UNDER_LOCK"),
      expect.objectContaining({ stripeSubscriptionId: "sub_1", stripeStatus: "active" })
    );
  });

  it("customer.subscription.deleted (anulowanie bez zwrotu) → okres honorowany, pełny dostęp do końca okresu", async () => {
    retrieveSubscription.mockResolvedValue(CANCELED);
    const row: LocalRow = { ...LOCAL, currentPeriodEnd: periodEnd() };
    f.selects.push([row]);

    expect((await deliver({ id: "sub_1", object: "subscription" }, "customer.subscription.deleted")).status).toBe(200);

    expect(subWrites()).toHaveLength(1);
    expect(subWrites()[0]!.values).not.toHaveProperty("currentPeriodEnd");
    const access = resolveSalonAccess([accessAfter(row)], new Date());
    expect(access).toEqual(expect.objectContaining({ mode: "full", state: "canceled", until: row.currentPeriodEnd }));
  });
});
