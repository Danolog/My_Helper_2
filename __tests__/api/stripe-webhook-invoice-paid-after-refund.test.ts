/**
 * Webhook Stripe — spóźnione `invoice.paid` po pełnym zwrocie odnowienia
 * (dług z recenzji Ethana do #857).
 *
 * Pełny zwrot kończy umowę od razu (regulamin 14.3): `endAccessAfterFullRefund`
 * zapisuje `canceled` i `currentPeriodEnd = least(okres, teraz)`. Gdy potem
 * dotrze (albo zostanie ponowione) `invoice.paid` tej samej faktury odnowienia,
 * gałąź wiersza końcowego w `handleInvoicePaid` zapisywała
 * `greatest(stored, koniec linii)` — okres wracał, salon odzyskiwał pełny
 * dostęp, a `purchaseBlock` blokował nowy zakup.
 *
 * Reguła (recenzja Ethana #859): subskrypcja zakończona w Stripe (`canceled` /
 * `incomplete_expired`) ze znacznikiem pełnego zwrotu
 * (`cancellation_details.comment = "full_refund"`) i podanym `ended_at` → okres
 * z faktury ucięty do `ended_at` przed zapisem (`greatest` zostaje, więc zapisany
 * okres nigdy się nie skraca). `canceled_at` nie jest używane (przy
 * `cancel_at_period_end` to data rezygnacji). Zakończona BEZ znacznika (koniec
 * windykacji, anulowanie w panelu) → pełny opłacony okres jak przed #859
 * i warn `PAID_PERIOD_AFTER_ENDED_NO_REFUND_MARK` dla operatora. Naturalny
 * koniec (`ended_at` = koniec okresu), `cancel_at_period_end` i brak `ended_at`
 * → pełny okres z faktury, jak dotąd.
 *
 * Prawdziwy Postgres: __tests__/pg/subscription-locks.pg.test.ts (r5, r6).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { purchaseBlock, resolveSalonAccess, type SalonPurchaseAccessRow } from "@/lib/subscription-predicates";
import { logger } from "@/lib/logger";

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

const DAY_MS = 86_400_000;
const sec = (d: Date) => Math.floor(d.getTime() / 1000);
/** Data utworzenia wiersza liczona raz (porównania stanu nie zależą od upływu milisekund). */
const CREATED_AT = new Date(Date.now() - 40 * DAY_MS);

let constructEvent: ReturnType<typeof vi.fn>;
let retrieveSubscription: ReturnType<typeof vi.fn>;
let cancelSubscription: ReturnType<typeof vi.fn>;

function stripeClient() {
  constructEvent = vi.fn();
  retrieveSubscription = vi.fn().mockResolvedValue({ id: "sub_1", status: "active", cancel_at_period_end: false });
  // Anulowanie od razu (pełny zwrot): Stripe ustawia canceled_at i ended_at na chwilę anulowania,
  // a cancellation_details zapisuje z wywołania (to, co faktycznie wysyłamy).
  cancelSubscription = vi
    .fn()
    .mockImplementation(async (_id: string, params?: { cancellation_details?: { comment?: string | null } }) => {
    const at = sec(new Date());
    const canceled = {
      id: "sub_1",
      status: "canceled",
      cancel_at_period_end: false,
      canceled_at: at,
      ended_at: at,
      cancellation_details: { comment: params?.cancellation_details?.comment ?? null },
    };
    retrieveSubscription.mockResolvedValue(canceled);
    return canceled;
  });
  mockGetStripe.mockReturnValue({
    webhooks: { constructEvent },
    subscriptions: { retrieve: retrieveSubscription, cancel: cancelSubscription },
    invoicePayments: { list: vi.fn().mockResolvedValue({ data: [{ id: "inpay_1", invoice: "in_renewal" }] }) },
    invoices: {
      retrieve: vi.fn().mockResolvedValue({
        id: "in_renewal",
        billing_reason: "subscription_cycle",
        parent: { subscription_details: { subscription: "sub_1" } },
      }),
    },
  });
}

let eventSeq = 0;
async function deliver(type: string, object: Record<string, unknown>) {
  constructEvent.mockReturnValue({ id: `evt_${++eventSeq}`, type, data: { object } });
  const res = await stripeWebhook(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=ok" },
      body: "{}",
    })
  );
  return res.status;
}

const fullRefund = () =>
  deliver("charge.refunded", {
    id: "ch_1",
    object: "charge",
    amount: 6027,
    amount_refunded: 6027,
    refunded: true,
    currency: "pln",
    payment_intent: "pi_renewal",
  });

/** Faktura odnowienia opłacająca okres [start, end]. */
const renewalPaid = (period: { start: Date; end: Date }) =>
  deliver("invoice.paid", {
    id: "in_renewal",
    amount_paid: 6027,
    currency: "pln",
    billing_reason: "subscription_cycle",
    subscription: "sub_1",
    payment_intent: "pi_renewal",
    lines: {
      data: [{ period: { start: sec(period.start), end: sec(period.end) }, price: { id: "price_basic_test" } }],
      has_more: false,
    },
  });

type Row = {
  id: string;
  salonId: string;
  planId: string;
  status: string;
  stripeSubscriptionId: string;
  canceledAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  scheduledPlanId: null;
  scheduledChangeAt: null;
};

const row = (overrides: Partial<Row> = {}): Row => ({
  id: "sub-local",
  salonId: "salon-1",
  planId: "plan-basic",
  status: "active",
  stripeSubscriptionId: "sub_1",
  canceledAt: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  scheduledPlanId: null,
  scheduledChangeAt: null,
  ...overrides,
});

const dialect = new PgDialect();
const COL_END = String.raw`(?:"salon_subscriptions"\.)?"current_period_end"`;
const COL_START = String.raw`(?:"salon_subscriptions"\.)?"current_period_start"`;
const LEAST_OR_GREATEST = new RegExp(`^(least|greatest)\\(${COL_END}, \\$1::timestamp\\)$`);
const START_CASE = new RegExp(
  `^case when ${COL_END} is null or \\$1::timestamp > ${COL_END} then \\$2::timestamp else ${COL_START} end$`
);

/**
 * Zapis pola okresu policzony tak jak w Postgresie na wierszu sprzed zapisu:
 * `least` / `greatest` pomijają NULL, `case` ze ścisłym `>`. Inny SQL → wyjątek.
 */
function evalPeriodValue(value: unknown, before: Row): Date | null {
  if (value === null || value instanceof Date) return value;
  const { sql, params } = dialect.sqlToQuery(value as SQL);
  const stored = before.currentPeriodEnd;
  const m = LEAST_OR_GREATEST.exec(sql);
  if (m) {
    const at = new Date(params[0] as string);
    if (!stored) return at;
    const pickStored = m[1] === "least" ? stored.getTime() < at.getTime() : stored.getTime() > at.getTime();
    return pickStored ? stored : at;
  }
  if (START_CASE.test(sql)) {
    const end = new Date(params[0] as string);
    return !stored || end.getTime() > stored.getTime() ? new Date(params[1] as string) : before.currentPeriodStart;
  }
  throw new Error(`pole okresu: nieoczekiwany SQL ${sql}`);
}

/** Wiersz po zatwierdzonych zapisach (UPDATE-y nałożone po kolei, wartości SQL policzone na wierszu sprzed zapisu). */
function rowAfter(start: Row): Row {
  return f.committed
    .filter((w) => w.table === "salon_subscriptions" && w.op === "update")
    .reduce<Row>((r, w) => {
      const v = w.values as Record<string, unknown>;
      return {
        ...r,
        ...(v as Partial<Row>),
        currentPeriodStart:
          "currentPeriodStart" in v ? evalPeriodValue(v.currentPeriodStart, r) : r.currentPeriodStart,
        currentPeriodEnd: "currentPeriodEnd" in v ? evalPeriodValue(v.currentPeriodEnd, r) : r.currentPeriodEnd,
      };
    }, start);
}

/** Wywołania logger.warn zaczynające się od kodu `code` (kontekst logu). */
const warnsWith = (code: string) =>
  vi
    .mocked(logger.warn)
    .mock.calls.filter(([msg]) => String(msg).startsWith(code))
    .map(([, context]) => context as Record<string, unknown>);
/** Ucięcie okresu faktury do ended_at (anulowanie ze znacznikiem pełnego zwrotu). */
const cappedWarns = () => warnsWith("PAID_PERIOD_CAPPED_AT_ENDED");
/** Subskrypcja zakończona bez znacznika zwrotu, faktura za okres po ended_at — pełny okres, sprawdzenie ręczne. */
const noMarkWarns = () => warnsWith("PAID_PERIOD_AFTER_ENDED_NO_REFUND_MARK");
/** Znacznik anulowania po pełnym zwrocie (FULL_REFUND_CANCEL_COMMENT w trasie webhooka). */
const REFUND_MARK = { comment: "full_refund" };

function accessRow(r: Row): SalonPurchaseAccessRow {
  return {
    status: r.status,
    planSlug: "basic",
    trialEndsAt: null,
    currentPeriodStart: r.currentPeriodStart,
    currentPeriodEnd: r.currentPeriodEnd,
    createdAt: CREATED_AT,
    stripeSubscriptionId: r.stripeSubscriptionId,
    pilotEndsAt: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  f.reset();
  stripeClient();
  vi.stubEnv("STRIPE_PRICE_BASIC", "price_basic_test");
  vi.stubEnv("STRIPE_PRICE_PRO", "price_pro_test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("spóźnione invoice.paid po pełnym zwrocie odnowienia", () => {
  it("zwrot odnowienia, potem invoice.paid tej faktury → okres nie wraca, tylko odczyt, zakup odblokowany", async () => {
    const renewal = { start: new Date(Date.now() - 3 * DAY_MS), end: new Date(Date.now() + 27 * DAY_MS) };
    // Wiersz po zapisanym odnowieniu: opłacony okres do renewal.end.
    const paid = row({ currentPeriodStart: renewal.start, currentPeriodEnd: renewal.end });
    expect(resolveSalonAccess([accessRow(paid)], new Date()).mode).toBe("full");

    f.selects.push([paid]);
    expect(await fullRefund()).toBe(200);
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(cancelSubscription.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ cancellation_details: REFUND_MARK })
    );
    const refunded = rowAfter(paid);
    expect(refunded.status).toBe("canceled");
    expect(refunded.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(Date.now());

    f.committed.length = 0;
    f.selects.push([refunded]);
    expect(await renewalPaid(renewal)).toBe(200);

    const after = rowAfter(refunded);
    const now = new Date();
    expect(after.status).toBe("canceled");
    expect(after.currentPeriodEnd!.getTime()).toBeLessThanOrEqual(refunded.currentPeriodEnd!.getTime());
    expect(resolveSalonAccess([accessRow(after)], now)).toEqual(
      expect.objectContaining({ mode: "read_only", state: "canceled" })
    );
    expect(purchaseBlock([accessRow(after)], now)).toBeNull();
    // Płatność nadal zapisana (historia pieniędzy), tylko okres nie wraca.
    expect(f.committed.some((w) => w.table === "subscription_payments")).toBe(true);
    // Ucięcie okresu faktury widoczne w logu: same identyfikatory i daty okresu.
    const warns = cappedWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({
      eventId: expect.any(String),
      invoiceId: "in_renewal",
      stripeSubscriptionId: "sub_1",
      subscriptionId: "sub-local",
      salonId: "salon-1",
      invoicePeriodStart: new Date(sec(renewal.start) * 1000).toISOString(),
      invoicePeriodEnd: new Date(sec(renewal.end) * 1000).toISOString(),
      cappedPeriodEnd: expect.any(String),
    });
    expect(Date.parse(String(warns[0]?.cappedPeriodEnd))).toBeLessThanOrEqual(Date.now());
    expect(noMarkWarns()).toHaveLength(0);
  });

  it("ponowione invoice.paid tej faktury drugi raz → stan bez zmian", async () => {
    const renewal = { start: new Date(Date.now() - 3 * DAY_MS), end: new Date(Date.now() + 27 * DAY_MS) };
    const paid = row({ currentPeriodStart: renewal.start, currentPeriodEnd: renewal.end });
    f.selects.push([paid]);
    expect(await fullRefund()).toBe(200);
    const refunded = rowAfter(paid);

    f.committed.length = 0;
    f.selects.push([refunded]);
    expect(await renewalPaid(renewal)).toBe(200);
    const once = rowAfter(refunded);

    f.committed.length = 0;
    f.selects.push([once]);
    expect(await renewalPaid(renewal)).toBe(200);
    expect(rowAfter(once)).toEqual(once);
    expect(resolveSalonAccess([accessRow(once)], new Date()).mode).toBe("read_only");
  });

  it("zapisany okres nigdy nie jest skracany: ended_at wcześniej niż zapisany koniec → koniec bez zmian", async () => {
    const storedEnd = new Date(Date.now() + 5 * DAY_MS);
    const before = row({ status: "canceled", canceledAt: new Date(), currentPeriodStart: new Date(Date.now() - DAY_MS), currentPeriodEnd: storedEnd });
    const endedAt = sec(new Date(Date.now() - DAY_MS));
    retrieveSubscription.mockResolvedValue({
      id: "sub_1",
      status: "canceled",
      canceled_at: endedAt,
      ended_at: endedAt,
      cancellation_details: REFUND_MARK,
    });

    f.selects.push([before]);
    expect(await renewalPaid({ start: new Date(Date.now() - 2 * DAY_MS), end: new Date(Date.now() + 28 * DAY_MS) })).toBe(200);

    const after = rowAfter(before);
    expect(after.currentPeriodEnd).toEqual(storedEnd);
    expect(after.currentPeriodStart).toEqual(before.currentPeriodStart);
  });

  it("znacznik pełnego zwrotu, ended_at przed początkiem okresu faktury, wiersz bez okresu → początek nie przekracza końca (oba = ended_at)", async () => {
    const before = row({ status: "canceled", canceledAt: new Date() });
    const endedAt = sec(new Date(Date.now() - DAY_MS));
    retrieveSubscription.mockResolvedValue({
      id: "sub_1",
      status: "canceled",
      ended_at: endedAt,
      cancellation_details: REFUND_MARK,
    });

    f.selects.push([before]);
    expect(await renewalPaid({ start: new Date(Date.now() + DAY_MS), end: new Date(Date.now() + 31 * DAY_MS) })).toBe(200);

    const after = rowAfter(before);
    expect(after.currentPeriodEnd).toEqual(new Date(endedAt * 1000));
    expect(after.currentPeriodStart).toEqual(new Date(endedAt * 1000));
    expect(resolveSalonAccess([accessRow(after)], new Date()).mode).toBe("read_only");
    expect(cappedWarns()).toHaveLength(1);
    expect(cappedWarns()[0]?.cappedPeriodEnd).toBe(new Date(endedAt * 1000).toISOString());
    expect(noMarkWarns()).toHaveLength(0);
  });
});

describe("subskrypcja zakończona bez znacznika pełnego zwrotu — pełny opłacony okres i warn", () => {
  it("incomplete_expired bez znacznika, ended_at przed okresem faktury → pełny okres z faktury, jeden warn bez ucięcia", async () => {
    const before = row({ status: "canceled", canceledAt: new Date() });
    const endedAt = sec(new Date(Date.now() - DAY_MS));
    const period = { start: new Date(Date.now() + DAY_MS), end: new Date(Date.now() + 31 * DAY_MS) };
    retrieveSubscription.mockResolvedValue({ id: "sub_1", status: "incomplete_expired", ended_at: endedAt });

    f.selects.push([before]);
    expect(await renewalPaid(period)).toBe(200);

    const after = rowAfter(before);
    expect(after.currentPeriodEnd).toEqual(new Date(sec(period.end) * 1000));
    expect(after.currentPeriodStart).toEqual(new Date(sec(period.start) * 1000));
    expect(cappedWarns()).toHaveLength(0);
    const warns = noMarkWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual({
      eventId: expect.any(String),
      invoiceId: "in_renewal",
      stripeSubscriptionId: "sub_1",
      subscriptionId: "sub-local",
      salonId: "salon-1",
      invoicePeriodStart: new Date(sec(period.start) * 1000).toISOString(),
      invoicePeriodEnd: new Date(sec(period.end) * 1000).toISOString(),
      endedAt: new Date(endedAt * 1000).toISOString(),
    });
  });

  it("regresja: koniec windykacji (canceled od razu, bez zwrotu, ended_at w przeszłości) + spóźnione invoice.paid → pełny opłacony okres, mode full, jeden warn", async () => {
    const period = { start: new Date(Date.now() - 2 * DAY_MS), end: new Date(Date.now() + 28 * DAY_MS) };
    const endedAt = sec(new Date(Date.now() - DAY_MS));
    const before = row({
      status: "canceled",
      canceledAt: new Date(endedAt * 1000),
      currentPeriodStart: new Date(Date.now() - 32 * DAY_MS),
      currentPeriodEnd: period.start,
    });
    retrieveSubscription.mockResolvedValue({
      id: "sub_1",
      status: "canceled",
      cancel_at_period_end: false,
      canceled_at: endedAt,
      ended_at: endedAt,
      cancellation_details: { comment: null },
    });

    f.selects.push([before]);
    expect(await renewalPaid(period)).toBe(200);

    const after = rowAfter(before);
    expect(after.status).toBe("canceled");
    expect(after.currentPeriodEnd).toEqual(new Date(sec(period.end) * 1000));
    expect(after.currentPeriodStart).toEqual(new Date(sec(period.start) * 1000));
    expect(resolveSalonAccess([accessRow(after)], new Date())).toEqual(
      expect.objectContaining({ mode: "full", state: "canceled" })
    );
    expect(cappedWarns()).toHaveLength(0);
    expect(noMarkWarns()).toHaveLength(1);
  });
});

describe("spóźnione invoice.paid — pełny okres zostaje (kontrola)", () => {
  it("cancel_at_period_end (Stripe active, canceled_at = data rezygnacji) + spóźnione invoice.paid → pełny okres, pełny dostęp", async () => {
    const period = { start: new Date(Date.now() - 2 * DAY_MS), end: new Date(Date.now() + 28 * DAY_MS) };
    const resignedAt = new Date(Date.now() - DAY_MS);
    const before = row({
      status: "canceled",
      canceledAt: resignedAt,
      currentPeriodStart: new Date(Date.now() - 32 * DAY_MS),
      currentPeriodEnd: period.start,
    });
    retrieveSubscription.mockResolvedValue({
      id: "sub_1",
      status: "active",
      cancel_at_period_end: true,
      canceled_at: sec(resignedAt),
      ended_at: null,
    });

    f.selects.push([before]);
    expect(await renewalPaid(period)).toBe(200);

    const after = rowAfter(before);
    expect(after.status).toBe("canceled");
    expect(after.currentPeriodEnd).toEqual(new Date(sec(period.end) * 1000));
    expect(after.currentPeriodStart).toEqual(new Date(sec(period.start) * 1000));
    expect(resolveSalonAccess([accessRow(after)], new Date())).toEqual(
      expect.objectContaining({ mode: "full", state: "canceled" })
    );
    expect(cappedWarns()).toHaveLength(0);
  });

  it("naturalny koniec (ended_at = koniec okresu, canceled_at = wcześniejsza rezygnacja) → koniec okresu z faktury, nie z canceled_at", async () => {
    const period = { start: new Date(Date.now() - 31 * DAY_MS), end: new Date(Date.now() - DAY_MS) };
    const before = row({
      status: "canceled",
      canceledAt: new Date(Date.now() - 10 * DAY_MS),
      currentPeriodStart: new Date(Date.now() - 61 * DAY_MS),
      currentPeriodEnd: period.start,
    });
    retrieveSubscription.mockResolvedValue({
      id: "sub_1",
      status: "canceled",
      cancel_at_period_end: true,
      canceled_at: sec(new Date(Date.now() - 10 * DAY_MS)),
      ended_at: sec(period.end),
    });

    f.selects.push([before]);
    expect(await renewalPaid(period)).toBe(200);

    const after = rowAfter(before);
    expect(after.currentPeriodEnd).toEqual(new Date(sec(period.end) * 1000));
    expect(after.currentPeriodStart).toEqual(new Date(sec(period.start) * 1000));
    expect(cappedWarns()).toHaveLength(0);
    expect(noMarkWarns()).toHaveLength(0);
  });

  it("Stripe canceled bez ended_at (null) → dotychczasowe zachowanie: pełny okres z faktury", async () => {
    const period = { start: new Date(Date.now() - 2 * DAY_MS), end: new Date(Date.now() + 28 * DAY_MS) };
    const before = row({ status: "canceled", canceledAt: new Date(), currentPeriodEnd: period.start });
    retrieveSubscription.mockResolvedValue({ id: "sub_1", status: "canceled", canceled_at: sec(new Date()), ended_at: null });

    f.selects.push([before]);
    expect(await renewalPaid(period)).toBe(200);

    const after = rowAfter(before);
    expect(after.currentPeriodEnd).toEqual(new Date(sec(period.end) * 1000));
    expect(resolveSalonAccess([accessRow(after)], new Date()).mode).toBe("full");
    expect(cappedWarns()).toHaveLength(0);
  });
});
