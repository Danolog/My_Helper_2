/**
 * POST /api/subscriptions/checkout — płatny plan tylko po płatności w Stripe.
 *
 * Przed poprawką endpoint przyznawał plan bez płatności:
 * - zmiana planu istniejącej aktywnej subskrypcji podmieniała `planId`
 *   i zapisywała „symulowaną” płatność `succeeded` bez Stripe;
 * - gdy Stripe nie był skonfigurowany albo wywołanie padło, tworzył
 *   (albo reaktywował z trialu) aktywną subskrypcję z płatnością `sim_pi_*`.
 *
 * Kontrakt po poprawce: endpoint nigdy nie zapisuje subskrypcji ani płatności.
 * Tworzy tylko sesję Stripe Checkout; subskrypcję zapisuje /api/subscriptions/confirm
 * po zweryfikowanej płatności (payment_status === "paid").
 * Stripe nieskonfigurowany, brak identyfikatora ceny Stripe kupowanego planu na
 * hostingu (VERCEL=1 albo K_SERVICE) albo błąd odczytu subskrypcji w Stripe → 503,
 * błąd tworzenia sesji Checkout → 502, w każdym z tych przypadków zero zapisów.
 * Zmienne VERCEL, K_SERVICE, STRIPE_PRICE_BASIC i STRIPE_PRICE_PRO są w każdym
 * przypadku ustawione jawnie (domyślnie puste).
 *
 * Kontrakt wejścia = body z UI: `{ planSlug }` z
 * src/app/(site)/pricing/page.tsx i
 * src/app/dashboard/subscription/_hooks/use-subscription-data.ts.
 * Salon wyłącznie z sesji — `salonId` w body nie jest częścią kontraktu.
 *
 * W tym pliku lista PLANS_ON_SALE z @/lib/plan-catalog jest podmieniona na
 * ["basic", "pro"]; zachowanie schematu dla prawdziwej listy sprawdza
 * __tests__/lib/plans-on-sale-schemas.test.ts.
 *
 * `isPlanPurchaseOpen()` z @/lib/features jest przełącznikiem testu
 * (`purchase.open`, domyślnie true = zakup otwarty), żeby przypadki ścieżki
 * zakupu sprawdzały zachowanie przy otwartym zakupie. Zakup zamknięty
 * (409 PURCHASE_CLOSED) — blok (j); prawdziwa wartość funkcji — tamże.
 */
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import Stripe from "stripe";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/subscriptions/checkout/route";
import { PLANS } from "@/lib/constants";
import { PURCHASE_CLOSED_CODE, PURCHASE_CLOSED_MESSAGE } from "@/lib/features";
import { DPA_ACCEPTANCE_REQUIRED_CODE, DPA_ACCEPTANCE_REQUIRED_MESSAGE, DPA_VERSION_MISMATCH_MESSAGE, TERMS_VERSION_MISMATCH_CODE } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { logger } from "@/lib/logger";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { resolveSalonAccess } from "@/lib/subscription-predicates";
import { SUBSCRIPTION_LOCK_NAMESPACE } from "@/lib/subscription-lock-namespace";
import { STRIPE_LOCKED_READ_OPTIONS } from "@/lib/subscription-locks";

const {
  selectQueue,
  selectWheres,
  accessQueue,
  accessWheres,
  mockForSalon,
  mockRaw,
  mockUpdate,
  mockInsert,
  mockTransaction,
  mockRequireAuth,
  mockIsAuthError,
  mockGetUserSalonId,
  mockGetStripe,
  mockSessionsCreate,
  mockSubscriptionsRetrieve,
  mockPricesRetrieve,
  mockSessionsList,
  mockSessionsExpire,
  mockCouponsRetrieve,
  checkoutLock,
  mockRateLimitCheck,
  billing,
  salonWheres,
  consent,
} = vi.hoisted(() => ({
  // Kolejne odczyty planu i wierszy bieżących (`tx.select()` w `forSalon(...).raw`)
  // zdejmują wyniki z kolejki (FIFO).
  selectQueue: [] as unknown[][],
  // Argumenty `.where(...)` kolejnych SELECT-ów (filtr renderowany przez PgDialect).
  selectWheres: [] as unknown[],
  // Odczyt przez repozytorium salonu (`forSalon(salonId).raw`): wszystkie
  // wiersze subskrypcji salonu z planem. Error w kolejce = odrzucone zapytanie.
  accessQueue: [] as (unknown[] | Error)[],
  accessWheres: [] as unknown[],
  mockForSalon: vi.fn(),
  mockRaw: vi.fn(),
  mockUpdate: vi.fn(),
  mockInsert: vi.fn(),
  mockTransaction: vi.fn(),
  mockRequireAuth: vi.fn(),
  mockIsAuthError: vi.fn(),
  mockGetUserSalonId: vi.fn(),
  mockGetStripe: vi.fn(),
  mockSessionsCreate: vi.fn(),
  mockSubscriptionsRetrieve: vi.fn(),
  mockPricesRetrieve: vi.fn(),
  mockSessionsList: vi.fn(),
  mockSessionsExpire: vi.fn(),
  mockCouponsRetrieve: vi.fn(),
  // `tx.execute(...)` w `forSalon(...).raw` (limit czekania i blokada zakupu salonu):
  // `queries` = wykonane zapytania, `failure` = błąd rzucany przy blokadzie (np. 55P03).
  checkoutLock: { queries: [] as unknown[], failure: null as Error | null },
  mockRateLimitCheck: vi.fn(),
  // Odczyt danych firmy salonu (`from(salons)` w `forSalon(...).raw`): wynik
  // z `billing.rows` (domyślnie komplet danych do faktury), bez kolejki.
  billing: { rows: [] as unknown[] | Error },
  salonWheres: [] as unknown[],
  // Umowa powierzenia i zapis zgody (`legal_acceptances` w `forSalon(...).raw`):
  // `dpaRows` = wynik odczytu DPA (Error = odrzucone zapytanie), `dpaWheres` = jego filtr,
  // `inserts` = wartości zapisu zgody (`values(...)`), `insertResult` = wynik `returning()`
  // (Error = odrzucony zapis). Kolejność zdarzeń trasy w `events` (odczyt DPA, zapis zgody, Stripe).
  consent: {
    dpaRows: [] as unknown[] | Error,
    dpaWheres: [] as unknown[],
    inserts: [] as unknown[],
    insertResult: [] as unknown[] | Error,
    events: [] as string[],
  },
}));

/** Salon z kompletem danych do faktury (NIP fikcyjny z poprawną sumą kontrolną). */
const BILLING_COMPLETE_SALON = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  settingsJson: { nip: "1234563218", sellerLegalName: "Anna Testowa Studio Test" },
};

vi.mock("@/lib/db", () => {
  const selectChain = () => {
    const builder: Record<string, unknown> = {};
    for (const method of ["from", "innerJoin", "orderBy", "limit"]) {
      builder[method] = () => builder;
    }
    builder.where = (cond: unknown) => {
      selectWheres.push(cond);
      return builder;
    };
    builder.then = (
      resolve: (value: unknown[]) => unknown,
      reject: (reason: unknown) => unknown,
    ) => Promise.resolve(selectQueue.shift() ?? []).then(resolve, reject);
    return builder;
  };
  // Zapis zwraca wiersz, żeby stary kod (symulacja) doszedł do końca i
  // test pokazał realny efekt: 200 + zapis, a nie wyjątek z mocka.
  const writeChain = (spy: (...a: unknown[]) => unknown) => (...args: unknown[]) => {
    spy(...args);
    const builder: Record<string, unknown> = {};
    for (const method of ["set", "values", "where", "onConflictDoNothing"]) {
      builder[method] = (...a: unknown[]) => {
        spy(method, ...a);
        return builder;
      };
    }
    builder.returning = () => Promise.resolve([{ id: "sub-written" }]);
    builder.then = (resolve: (v: unknown) => unknown, reject: (r: unknown) => unknown) =>
      Promise.resolve(undefined).then(resolve, reject);
    return builder;
  };
  const tx = {
    select: () => selectChain(),
    update: writeChain(mockUpdate),
    insert: writeChain(mockInsert),
  };
  return {
    db: {
      // Trasa czyta wyłącznie przez `forSalon(...).raw`; surowy odczyt = błąd (→ 500 i czerwony test).
      select: () => {
        throw new Error("unexpected raw db.select in checkout");
      },
      update: writeChain(mockUpdate),
      insert: writeChain(mockInsert),
      transaction: (fn: (t: typeof tx) => unknown) => {
        mockTransaction();
        return fn(tx);
      },
    },
  };
});

// Wszystkie odczyty trasy idą przez `forSalon(salonId).raw`. Zapytanie z
// `innerJoin` (wszystkie wiersze salonu z planem) bierze wynik z `accessQueue`,
// pozostałe (plan, wiersze bieżące) z `selectQueue` — w kolejności wywołań.
vi.mock("@/lib/server/repository", () => {
  const tableName = (table: unknown) =>
    typeof table === "object" && table !== null
      ? (table as Record<symbol, unknown>)[Symbol.for("drizzle:Name")]
      : undefined;
  const txChain = () => {
    const builder: Record<string, unknown> = {};
    let joined = false;
    let salonRead = false;
    let acceptanceRead = false;
    let staffRead = false;
    for (const method of ["orderBy", "limit"]) {
      builder[method] = () => builder;
    }
    builder.from = (table: unknown) => {
      salonRead = tableName(table) === "salons";
      acceptanceRead = tableName(table) === "legal_acceptances";
      staffRead = tableName(table) === "employees";
      return builder;
    };
    builder.innerJoin = () => {
      joined = true;
      return builder;
    };
    builder.where = (cond: unknown) => {
      (acceptanceRead ? consent.dpaWheres : salonRead ? salonWheres : joined ? accessWheres : selectWheres).push(cond);
      return builder;
    };
    builder.then = (
      resolve: (value: unknown[]) => unknown,
      reject: (reason: unknown) => unknown,
    ) => {
      if (staffRead) {
        staffCount.reads += 1;
        consent.events.push("staff-count");
        return Promise.resolve([{ value: staffCount.value }]).then(resolve, reject);
      }
      if (acceptanceRead) {
        consent.events.push("dpa-read");
        const rows = consent.dpaRows;
        return (rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows)).then(resolve, reject);
      }
      if (salonRead) {
        const rows = billing.rows;
        return (rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows)).then(resolve, reject);
      }
      const next = (joined ? accessQueue.shift() : selectQueue.shift()) ?? [];
      if (next instanceof Error) return Promise.reject(next).then(resolve, reject);
      return Promise.resolve(next).then(resolve, reject);
    };
    return builder;
  };
  // Zapis zgody: tylko `legal_acceptances` (inna tabela = błąd testu).
  const insert = (table: unknown) => {
    if (tableName(table) !== "legal_acceptances") throw new Error(`unexpected insert ${tableName(table)}`);
    return {
      values: (values: unknown) => {
        consent.inserts.push(values);
        return {
          returning: () => {
            consent.events.push("consent-insert");
            const result = consent.insertResult;
            return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
          },
        };
      },
    };
  };
  const execute = (query: unknown) => {
    checkoutLock.queries.push(query);
    const text = JSON.stringify((query as { queryChunks?: unknown[] }).queryChunks ?? []);
    if (text.includes("pg_advisory_xact_lock") && checkoutLock.failure) {
      return Promise.reject(checkoutLock.failure);
    }
    return Promise.resolve([]);
  };
  // Nowy obiekt transakcji przy każdym `raw` (jak w prawdziwym repozytorium):
  // kontrola kolejności blokad subskrypcji pamięta blokady per transakcja.
  const newTx = () => ({ select: () => txChain(), insert, execute });
  return {
    forSalon: (salonId: string) => {
      mockForSalon(salonId);
      return {
        raw: (fn: (t: ReturnType<typeof newTx>) => unknown) => {
          mockRaw(salonId);
          return fn(newTx());
        },
        salonId,
      };
    },
  };
});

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

vi.mock("@/lib/rate-limit", () => ({
  strictRateLimit: { check: (...a: unknown[]) => mockRateLimitCheck(...a) },
  getClientIp: () => "127.0.0.1",
}));

// Flaga publikacji dokumentów prawnych: przełącznik testu (domyślnie wartość z modułu, dziś true).
const { legalDocs } = vi.hoisted(() => ({ legalDocs: { published: true } }));
vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/legal/documents")>();
  legalDocs.published = actual.LEGAL_DOCS_PUBLISHED;
  return {
    ...actual,
    get LEGAL_DOCS_PUBLISHED() {
      return legalDocs.published;
    },
  };
});

// Przełącznik planów według wielkości salonu: domyślnie wyłączony (jak w module);
// blok „limit osób przy zakupie Basic” włącza go. Liczba osób przyjmujących
// klientów (`from(employees)` w `forSalon(...).raw`) z `staffCount.value`.
const { tiers, staffCount } = vi.hoisted(() => ({
  tiers: { enforced: false },
  staffCount: { value: 0, reads: 0 },
}));
vi.mock("@/lib/plan-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return tiers.enforced;
    },
  };
});

// Zakup planu: przełącznik testu zamiast stałej z modułu; reszta modułu prawdziwa.
const { purchase } = vi.hoisted(() => ({ purchase: { open: true } }));
vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isPlanPurchaseOpen: () => purchase.open,
}));

// Atrapa klienta Stripe — zero wywołań sieciowych.
vi.mock("@/lib/stripe", () => ({
  getStripe: (...a: unknown[]) => mockGetStripe(...a),
}));

// Prawdziwy moduł katalogu planów z PLANS_ON_SALE podmienionym na ["basic", "pro"].
vi.mock("@/lib/plan-catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan-catalog")>()),
  PLANS_ON_SALE: ["basic", "pro"],
}));

const PLAN_BASIC = {
  id: "plan-basic",
  name: "Basic",
  slug: "basic",
  priceMonthly: "49.00",
  isActive: true,
};
const PLAN_PRO = {
  id: "plan-pro",
  name: "Pro",
  slug: "pro",
  priceMonthly: "149.00",
  isActive: true,
};

function subscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    salonId: "salon-1",
    planId: PLAN_BASIC.id,
    stripeSubscriptionId: "sim_sub_1",
    stripeCustomerId: "sim_cus_1",
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    ...overrides,
  };
}

function rawCheckoutRequest(body: unknown) {
  return new Request("http://localhost:3000/api/subscriptions/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Bieżące wersje dokumentów z rejestru (to samo źródło co trasa). */
const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const DPA_VERSION = LEGAL_DOCUMENTS.dpa.version!;

// Dokładnie to, co wysyła UI (pricing + zmiana planu w panelu) po zaznaczeniu zgody.
function checkoutRequest(planSlug: string) {
  return rawCheckoutRequest({ planSlug, acceptedTermsVersion: TERMS_VERSION });
}

function stripeClient() {
  return {
    checkout: { sessions: { create: mockSessionsCreate, list: mockSessionsList, expire: mockSessionsExpire } },
    subscriptions: { retrieve: mockSubscriptionsRetrieve },
    prices: { retrieve: mockPricesRetrieve },
    coupons: { retrieve: mockCouponsRetrieve },
  };
}

/** Cena Stripe zgodna z planem (PLN, co miesiąc, aktywna) o podanej kwocie w groszach. */
function stripePrice(id: string, unitAmount: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    object: "price",
    active: true,
    currency: "pln",
    type: "recurring",
    recurring: { interval: "month", interval_count: 1 },
    unit_amount: unitAmount,
    ...overrides,
  };
}

/** Kwoty brutto cen z konfiguracji w testach: PLAN_BASIC 49.00 → 6027, PLAN_PRO 149.00 → 18327. */
const CONFIGURED_PRICE_AMOUNTS: Record<string, number> = {
  price_test_basic: 6027,
  price_basic_123: 6027,
  price_test_pro: 18327,
};

function expectNoWrites() {
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockInsert).not.toHaveBeenCalled();
  expect(mockTransaction).not.toHaveBeenCalled();
}

describe("POST /api/subscriptions/checkout", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("K_SERVICE", "");
    vi.stubEnv("STRIPE_PRICE_BASIC", "");
    vi.stubEnv("STRIPE_PRICE_PRO", "");
    purchase.open = true;
    tiers.enforced = false;
    staffCount.value = 0;
    staffCount.reads = 0;
    selectQueue.length = 0;
    selectWheres.length = 0;
    accessQueue.length = 0;
    accessWheres.length = 0;
    salonWheres.length = 0;
    billing.rows = [BILLING_COMPLETE_SALON];
    consent.dpaRows = [{ id: "dpa-acceptance-1" }];
    consent.dpaWheres.length = 0;
    consent.inserts.length = 0;
    consent.insertResult = [{ id: "terms-acceptance-1", document: "terms" }];
    consent.events.length = 0;
    mockForSalon.mockReset();
    mockRaw.mockReset();
    mockUpdate.mockReset();
    mockInsert.mockReset();
    mockTransaction.mockReset();
    mockRequireAuth
      .mockReset()
      .mockResolvedValue({ user: { id: "user-1", email: "wlasciciel@example.com" } });
    mockIsAuthError.mockReset().mockReturnValue(false);
    mockGetUserSalonId.mockReset().mockResolvedValue("salon-1");
    mockGetStripe.mockReset().mockReturnValue(null);
    mockSessionsCreate.mockReset().mockResolvedValue({
      id: "cs_test_1",
      url: "https://checkout.stripe.com/c/pay/cs_test_1",
    });
    // Bez odpowiedzi ustawionej w przypadku odczyt subskrypcji Stripe jest odrzucany.
    mockSubscriptionsRetrieve.mockReset().mockRejectedValue(new Error("unexpected subscriptions.retrieve"));
    // Otwarte sesje Checkout: domyślnie żadnej; wygaszenie bez ustawionej odpowiedzi jest odrzucane.
    mockSessionsList.mockReset().mockResolvedValue({ object: "list", data: [], has_more: false });
    mockSessionsExpire.mockReset().mockRejectedValue(new Error("unexpected checkout.sessions.expire"));
    // Kupon pilotażowy: odczyt tylko przy prawie do rabatu; bez odpowiedzi ustawionej w przypadku odrzucany.
    mockCouponsRetrieve.mockReset().mockRejectedValue(new Error("unexpected coupons.retrieve"));
    checkoutLock.queries.length = 0;
    checkoutLock.failure = null;
    // Cena z konfiguracji: domyślnie zgodna z planem; nieznany identyfikator = odrzucony odczyt.
    mockPricesRetrieve.mockReset().mockImplementation(async (id: string) => {
      const amount = CONFIGURED_PRICE_AMOUNTS[id];
      if (amount === undefined) throw new Error(`unexpected prices.retrieve ${id}`);
      return stripePrice(id, amount);
    });
    vi.mocked(logger.error).mockClear();
    vi.mocked(logger.warn).mockClear();
    mockRateLimitCheck.mockReset().mockReturnValue({ success: true, remaining: 4, reset: 60000 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("(a) zmiana planu istniejącej aktywnej subskrypcji", () => {
    it("Basic → Pro bez Stripe: 503, planId bez zmian, brak płatności", async () => {
      selectQueue.push([PLAN_PRO], [subscriptionRow()]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.success).toBe(false);
      expect(body.code).toBe("STRIPE_UNAVAILABLE");
      expect(body.error).toMatch(/płatności/i);
      expectNoWrites();
    });

    it("Basic → Pro ze Stripe (subskrypcja bez prawdziwego Stripe): sesja Checkout, zero zapisów", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_PRO], [subscriptionRow()]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.url).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      const params = mockSessionsCreate.mock.calls[0]![0];
      expect(params.mode).toBe("subscription");
      expect(params.metadata).toMatchObject({ salonId: "salon-1", planId: PLAN_PRO.id });
      expectNoWrites();
    });

    it("Basic → Pro przy opłaconej subskrypcji Stripe: 409, bez drugiej subskrypcji w Stripe", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_PRO], [subscriptionRow({ stripeSubscriptionId: "sub_1Real" })]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("PLAN_CHANGE_UNSUPPORTED");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
      expect(selectQueue).toHaveLength(0);
      expect(mockRaw.mock.calls).toEqual([["salon-1"], ["salon-1"]]);
    });

    it("ten sam plan: 409, zero zapisów", async () => {
      selectQueue.push([PLAN_BASIC], [subscriptionRow()]);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(409);
      expectNoWrites();
      // Odmowa po faktycznych odczytach planu i wierszy bieżących przez forSalon salonu z sesji.
      expect(selectQueue).toHaveLength(0);
      expect(mockRaw.mock.calls).toEqual([["salon-1"], ["salon-1"]]);
    });
  });

  // Ten sam predykat konfliktu co confirm (`isCurrentPaidStripeRow`) —
  // klient dowiaduje się o konflikcie PRZED pobraniem pieniędzy.
  describe("(e) predykat konfliktu jak w confirm: trialing z prawdziwą subskrypcją Stripe", () => {
    it("trial prowadzony przez Stripe (prawdziwe id), inny plan: 409 PLAN_CHANGE_UNSUPPORTED, bez sesji Stripe", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push(
        [PLAN_PRO],
        [subscriptionRow({ status: "trialing", stripeSubscriptionId: "sub_1RealTrial" })]
      );

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("PLAN_CHANGE_UNSUPPORTED");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it("trial prowadzony przez Stripe, ten sam plan: 409, bez sesji Stripe", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push(
        [PLAN_BASIC],
        [subscriptionRow({ status: "trialing", stripeSubscriptionId: "sub_1RealTrial" })]
      );

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(409);
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it("nasz trial z rejestracji (stripeSubscriptionId = null), ten sam plan: sesja Checkout (trial → płatny)", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_BASIC], [subscriptionRow({ status: "trialing", stripeSubscriptionId: null })]);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    });

    // Przy zakupie salon wybiera Basic albo Pro (regulamin): nasz trial na jednym
    // planie kupuje drugi; planId wiersza zmienia dopiero confirm po opłaceniu.
    it.each([
      ["trial na Pro kupuje Basic", PLAN_BASIC, PLAN_PRO.id],
      ["trial na Basic kupuje Pro", PLAN_PRO, PLAN_BASIC.id],
    ])("nasz trial z rejestracji, %s: sesja Checkout z kupowanym planem (200)", async (_name, bought, trialPlanId) => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([bought], [subscriptionRow({ status: "trialing", stripeSubscriptionId: null, planId: trialPlanId })]);

      const res = await POST(checkoutRequest(bought.slug));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(mockSessionsCreate.mock.calls[0]?.[0]?.metadata).toEqual(
        expect.objectContaining({ planId: bought.id, planSlug: bought.slug }),
      );
      expectNoWrites();
    });

    it("zapytanie o istniejące wiersze obejmuje trialing i active (nie tylko active)", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_PRO], []);

      await POST(checkoutRequest("pro"));

      // drugi SELECT = wiersze subskrypcji salonu
      const { params } = new PgDialect().sqlToQuery(selectWheres[1] as SQL);
      expect(params).toEqual(expect.arrayContaining(["salon-1", "trialing", "active"]));
    });

    it("wiersz canceled z prawdziwym id bez końca okresu (historia), Stripe canceled: nie blokuje nowego Checkoutu", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      // Zapytanie o wiersze bieżące filtruje trialing/active; gdyby atrapa
      // zwróciła historię, ta reguła jej nie liczy. Odczyt wszystkich wierszy
      // widzi ten wiersz, ale bez końca okresu nie daje on pełnego dostępu.
      const historic = subscriptionRow({ status: "canceled", stripeSubscriptionId: "sub_old" });
      selectQueue.push([PLAN_PRO], [historic]);
      accessQueue.push([{ subscription: { ...historic, createdAt: new Date("2026-01-01T00:00:00.000Z") }, plan: PLAN_BASIC }]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_old", status: "canceled" });

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
    });
  });

  // Pełny dostęp z anulowanej albo zaległej subskrypcji Stripe (reguła
  // `resolveSalonAccess` na wszystkich wierszach salonu): nowy Checkout
  // założyłby drugą subskrypcję w Stripe, więc trasa odmawia do końca dostępu.
  describe("(f) pełny dostęp z anulowanej albo zaległej subskrypcji Stripe", () => {
    const NOW = new Date("2026-11-19T10:00:00.000Z");
    const DAY = 86_400_000;

    function accessRow(overrides: Record<string, unknown> = {}) {
      return {
        subscription: subscriptionRow({
          status: "canceled",
          stripeSubscriptionId: "sub_1Real",
          createdAt: new Date("2026-10-01T10:00:00.000Z"),
          ...overrides,
        }),
        plan: PLAN_BASIC,
      };
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      mockGetStripe.mockReturnValue(stripeClient());
      // Zapytanie o wiersze bieżące (trialing/active) nie widzi canceled/past_due.
      selectQueue.push([PLAN_PRO], []);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function expectCheckoutCreated() {
      const res = await POST(checkoutRequest("pro"));
      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    }

    it("canceled z prawdziwą subskrypcją Stripe, koniec okresu w przyszłości: 409 PURCHASE_BLOCKED_UNTIL_PERIOD_END z until = koniec okresu, bez sesji Stripe i zapisów", async () => {
      const periodEnd = new Date("2026-12-01T10:00:00.000Z");
      accessQueue.push([accessRow({ currentPeriodEnd: periodEnd })]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body).toEqual({
        success: false,
        code: "PURCHASE_BLOCKED_UNTIL_PERIOD_END",
        until: "2026-12-01T10:00:00.000Z",
        error: "Subskrypcja jest anulowana, ale dostęp trwa do 01.12.2026. Nowy zakup będzie możliwy po tym terminie.",
      });
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
      // Odczyt przez repozytorium salonu z sesji, z jawnym filtrem salonu.
      expect(mockForSalon).toHaveBeenCalledWith("salon-1");
      const { params } = new PgDialect().sqlToQuery(accessWheres[0] as SQL);
      expect(params).toEqual(["salon-1"]);
    });

    it("canceled z prawdziwą subskrypcją Stripe, koniec okresu w przeszłości, Stripe canceled: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow({ currentPeriodEnd: new Date(NOW.getTime() - DAY) })]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled" });
      await expectCheckoutCreated();
    });

    it("canceled z prawdziwą subskrypcją Stripe, koniec okresu równy chwili bieżącej, Stripe canceled: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow({ currentPeriodEnd: new Date(NOW.getTime()) })]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled" });
      await expectCheckoutCreated();
    });

    it("canceled z prawdziwą subskrypcją Stripe bez końca okresu, Stripe canceled: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow({ currentPeriodEnd: null })]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled" });
      await expectCheckoutCreated();
    });

    it("canceled w okresie ze stripeSubscriptionId = null: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow({ stripeSubscriptionId: null, currentPeriodEnd: new Date(NOW.getTime() + DAY) })]);
      await expectCheckoutCreated();
    });

    it("canceled w okresie ze stripeSubscriptionId sim_…: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow({ stripeSubscriptionId: "sim_sub_1", currentPeriodEnd: new Date(NOW.getTime() + DAY) })]);
      await expectCheckoutCreated();
    });

    it("past_due z prawdziwą subskrypcją Stripe po końcu okresu, w 7 dniach karencji: 409 z until = koniec okresu + 7 dni i tekstem o zaległej płatności", async () => {
      const periodEnd = new Date("2026-11-17T10:00:00.000Z");
      accessQueue.push([accessRow({ status: "past_due", currentPeriodEnd: periodEnd })]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body).toEqual({
        success: false,
        code: "PURCHASE_BLOCKED_UNTIL_PERIOD_END",
        until: "2026-11-24T10:00:00.000Z",
        error:
          "Płatność za subskrypcję jest zaległa. Nowy zakup będzie możliwy po 24.11.2026. W sprawie zaległej płatności skontaktuj się z obsługą.",
      });
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it("past_due z prawdziwą subskrypcją Stripe po końcu okresu + 7 dni, Stripe canceled: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow({ status: "past_due", currentPeriodEnd: new Date(NOW.getTime() - 8 * DAY) })]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled" });
      await expectCheckoutCreated();
    });

    it("past_due w karencji bez prawdziwej subskrypcji Stripe (null): sesja Checkout (200)", async () => {
      accessQueue.push([
        accessRow({ status: "past_due", stripeSubscriptionId: null, currentPeriodEnd: new Date(NOW.getTime() - 2 * DAY) }),
      ]);
      await expectCheckoutCreated();
    });

    it("nowszy canceled w okresie z prawdziwą subskrypcją + starszy canceled po okresie: 409", async () => {
      accessQueue.push([
        accessRow({ id: "sub-new", createdAt: new Date("2026-10-01T10:00:00.000Z"), currentPeriodEnd: new Date(NOW.getTime() + DAY) }),
        accessRow({ id: "sub-old", createdAt: new Date("2026-08-01T10:00:00.000Z"), currentPeriodEnd: new Date(NOW.getTime() - DAY) }),
      ]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("PURCHASE_BLOCKED_UNTIL_PERIOD_END");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it("nowszy canceled po okresie + starszy canceled w okresie z prawdziwą subskrypcją, Stripe canceled: sesja Checkout (200), liczy się najnowszy wiersz", async () => {
      accessQueue.push([
        accessRow({ id: "sub-new", createdAt: new Date("2026-10-01T10:00:00.000Z"), currentPeriodEnd: new Date(NOW.getTime() - DAY) }),
        accessRow({ id: "sub-old", createdAt: new Date("2026-08-01T10:00:00.000Z"), currentPeriodEnd: new Date(NOW.getTime() + DAY) }),
      ]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled" });
      await expectCheckoutCreated();
    });

    it("wiersz bieżący trialing bez prawdziwego Stripe + starszy canceled w okresie z prawdziwą subskrypcją, Stripe canceled: sesja Checkout (200), liczy się wiersz bieżący", async () => {
      const trial = subscriptionRow({
        id: "sub-trial",
        status: "trialing",
        stripeSubscriptionId: null,
        trialEndsAt: new Date(NOW.getTime() + 10 * DAY),
        createdAt: new Date("2026-11-10T10:00:00.000Z"),
      });
      selectQueue.length = 0;
      selectQueue.push([PLAN_PRO], [trial]);
      accessQueue.push([
        { subscription: trial, plan: PLAN_BASIC },
        accessRow({ id: "sub-old", createdAt: new Date("2026-08-01T10:00:00.000Z"), currentPeriodEnd: new Date(NOW.getTime() + DAY) }),
      ]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled" });
      await expectCheckoutCreated();
    });

    it("data w tekście odmowy w strefie Europe/Warsaw: koniec okresu 23:30 UTC daje dzień następny", async () => {
      accessQueue.push([accessRow({ currentPeriodEnd: new Date("2026-12-01T23:30:00.000Z") })]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.until).toBe("2026-12-01T23:30:00.000Z");
      expect(body.error).toBe(
        "Subskrypcja jest anulowana, ale dostęp trwa do 02.12.2026. Nowy zakup będzie możliwy po tym terminie.",
      );
    });

    it("błąd odczytu wszystkich wierszy subskrypcji: 500, bez sesji Stripe i zapisów", async () => {
      accessQueue.push(new Error("connection reset"));

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(500);
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it("błąd bazy w końcowym catch: w logu tylko nazwa i kod błędu, bez komunikatu z danymi", async () => {
      accessQueue.push(
        Object.assign(new Error("Failed query: select ...\nparams: KOMUNIKAT_BAZY_Z_DANYMI"), {
          cause: { code: "57P01" },
        }),
      );

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(500);
      expect(logger.error).toHaveBeenCalledWith("Subscription checkout error", {
        errorName: "Error",
        errorCode: "57P01",
      });
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("KOMUNIKAT_BAZY_Z_DANYMI");
    });
  });

  describe("(b) Stripe nieskonfigurowany", () => {
    it("nowa subskrypcja: 503 z czytelnym komunikatem, brak aktywnej subskrypcji", async () => {
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.success).toBe(false);
      expect(body.code).toBe("STRIPE_UNAVAILABLE");
      expect(body.error).toMatch(/płatności/i);
      expect(body.url).toBeUndefined();
      expectNoWrites();
    });

    it("trial 14 dni: 503 i trial zostaje nietknięty (brak reaktywacji na active)", async () => {
      // Odczyt bieżących wierszy (trialing/active) zwraca tu pustą listę; wiersz
      // trialing w trzecim elemencie kolejki trasa nie czyta.
      selectQueue.push([PLAN_PRO], [], [subscriptionRow({ status: "trialing" })]);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(503);
      expectNoWrites();
    });
  });

  describe("(c) Stripe rzuca błąd", () => {
    it("checkout.sessions.create pada: 502, brak zapisu", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      mockSessionsCreate.mockRejectedValue(new Error("Invalid API Key provided"));
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(502);
      expect(body.success).toBe(false);
      expect(body.code).toBe("STRIPE_ERROR");
      // Treść błędu Stripe nie wycieka do klienta.
      expect(JSON.stringify(body)).not.toMatch(/API Key/);
      expectNoWrites();
    });

    it("checkout.sessions.create pada: w logu tylko nazwa i kod błędu, bez komunikatu Stripe", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      mockSessionsCreate.mockRejectedValue(
        Object.assign(new Error("Invalid customer_email: KOMUNIKAT_STRIPE_Z_DANYMI"), {
          type: "StripeInvalidRequestError",
          code: "email_invalid",
        }),
      );
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(502);
      expect(logger.error).toHaveBeenCalledWith(
        "Stripe Checkout creation failed",
        expect.objectContaining({ errorName: "Error", errorCode: "email_invalid", planSlug: "pro" }),
      );
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("KOMUNIKAT_STRIPE_Z_DANYMI");
    });
  });

  describe("ścieżka poprawna i błędy wejścia", () => {
    it("nowa subskrypcja ze Stripe: 200 z URL Checkout, zero zapisów", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body).toEqual({
        success: true,
        url: "https://checkout.stripe.com/c/pay/cs_test_1",
      });
      const params = mockSessionsCreate.mock.calls[0]![0];
      expect(params.customer_email).toBe("wlasciciel@example.com");
      expect(params.success_url).toContain("/dashboard/subscription/success?session_id=");
      expectNoWrites();
    });

    it("401 bez sesji", async () => {
      const { NextResponse } = await import("next/server");
      mockRequireAuth.mockResolvedValue(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      );
      mockIsAuthError.mockReturnValue(true);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(401);
      expectNoWrites();
    });

    it("404 gdy użytkownik nie ma salonu", async () => {
      mockGetUserSalonId.mockResolvedValue(null);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(404);
      expectNoWrites();
    });

    it("400 przy niepoprawnym planSlug", async () => {
      const res = await POST(checkoutRequest("enterprise"));

      expect(res.status).toBe(400);
      expectNoWrites();
    });

    it("404 gdy planu nie ma w bazie", async () => {
      selectQueue.push([]);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(404);
      expectNoWrites();
      // Odmowa po faktycznym odczycie planu (aktywny, slug z body) przez forSalon salonu z sesji.
      expect(mockRaw.mock.calls).toEqual([["salon-1"]]);
      const { params } = new PgDialect().sqlToQuery(selectWheres[0] as SQL);
      expect(params).toEqual(["pro", true]);
    });

    it("429 z Retry-After przy przekroczonym limicie", async () => {
      mockRateLimitCheck.mockReturnValue({ success: false, remaining: 0, reset: 30000 });

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("30");
      expectNoWrites();
    });
  });

  describe("(d) kontrakt wejścia z UI", () => {
    it("body z UI { planSlug: SOLD_PLAN_SLUG } przechodzi walidację (nie 400)", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest(SOLD_PLAN_SLUG));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    });

    it("zmiana planu z panelu { planSlug: 'basic' } przechodzi walidację", async () => {
      selectQueue.push([PLAN_BASIC], [subscriptionRow({ planId: PLAN_PRO.id })]);

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      // Bez Stripe: 503 STRIPE_UNAVAILABLE, a nie 400 ze schematu.
      expect(res.status).toBe(503);
      expect(body.code).toBe("STRIPE_UNAVAILABLE");
      expectNoWrites();
    });

    it("salonId z body jest ignorowany — metadata sesji Stripe z salonu z sesji", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(rawCheckoutRequest({ planSlug: "pro", acceptedTermsVersion: TERMS_VERSION, salonId: "cudzy-salon" }));

      expect(res.status).toBe(200);
      const params = mockSessionsCreate.mock.calls[0]![0];
      expect(params.metadata.salonId).toBe("salon-1");
      expectNoWrites();
      // Każdy odczyt przez forSalon salonu z sesji, nigdy z body; drugi forSalon
      // to transakcja blokady zakupu salonu (wygaszenie i utworzenie sesji).
      expect(mockForSalon.mock.calls).toEqual([["salon-1"], ["salon-1"]]);
      expect(mockRaw.mock.calls).toEqual([["salon-1"], ["salon-1"], ["salon-1"], ["salon-1"], ["salon-1"], ["salon-1"]]);
    });

    it("salon z sesji inny niż w body: forSalon, filtry wierszy i metadata z salonu z sesji", async () => {
      mockGetUserSalonId.mockResolvedValue("salon-session");
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(rawCheckoutRequest({ planSlug: "pro", acceptedTermsVersion: TERMS_VERSION, salonId: "salon-body" }));

      expect(res.status).toBe(200);
      expect(mockForSalon.mock.calls).toEqual([["salon-session"], ["salon-session"]]);
      expect(mockRaw.mock.calls).toEqual([
        ["salon-session"], ["salon-session"], ["salon-session"], ["salon-session"], ["salon-session"], ["salon-session"],
      ]);
      // Blokada zakupu na salon z sesji, nie z body.
      const lockQuery = checkoutLock.queries
        .map((q) => new PgDialect().sqlToQuery(q as SQL))
        .find((r) => r.sql.includes("pg_advisory_xact_lock"));
      expect(lockQuery?.params).toEqual(["salon-session"]);
      // Zgoda: salon z sesji w filtrze DPA i w zapisie, nigdy z body.
      expect(new PgDialect().sqlToQuery(consent.dpaWheres[0] as SQL).params).toEqual(["salon-session", "dpa", DPA_VERSION]);
      expect(consent.inserts).toEqual([
        [{ salonId: "salon-session", userId: "user-1", document: "terms", version: TERMS_VERSION, source: "checkout" }],
      ]);
      expect(new PgDialect().sqlToQuery(salonWheres[0] as SQL).params).toEqual(["salon-session"]);
      expect(new PgDialect().sqlToQuery(selectWheres[1] as SQL).params).toEqual(
        expect.arrayContaining(["salon-session"]),
      );
      expect(new PgDialect().sqlToQuery(accessWheres[0] as SQL).params).toEqual(["salon-session"]);
      expect(JSON.stringify([selectWheres, accessWheres, salonWheres].map((w) => w.map((c) => new PgDialect().sqlToQuery(c as SQL).params)))).not.toContain("salon-body");
      expect(mockSessionsCreate.mock.calls[0]![0].metadata.salonId).toBe("salon-session");
    });

    it("błąd odczytu planu (forSalon raw odrzuca): 500, bez Stripe i zapisów", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push(new Error("permission denied for table subscription_plans") as unknown as unknown[]);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(500);
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it("400 bez planSlug, z polem planSlug w details, bez zapytania do bazy", async () => {
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(rawCheckoutRequest({}));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.details.planSlug).toBeDefined();
      expect(selectQueue).toHaveLength(2);
      expectNoWrites();
    });

    it.each([["enterprise"], ["PRO"], [""], [123], [null]])(
      "400 przy planSlug = %j",
      async (planSlug) => {
        const res = await POST(rawCheckoutRequest({ planSlug, acceptedTermsVersion: TERMS_VERSION }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.details.planSlug).toBeDefined();
        expect(mockSessionsCreate).not.toHaveBeenCalled();
        expectNoWrites();
      },
    );

    it("400 przy body niebędącym obiektem", async () => {
      const res = await POST(rawCheckoutRequest(["pro"]));

      expect(res.status).toBe(400);
      expectNoWrites();
    });
  });

  // Trasa ustawia `expires_at` sesji Checkout na 35 minut (2100 s) po chwili
  // utworzenia sesji; `expires_at` to czas uniksowy w sekundach.
  describe("(g) czas życia sesji Checkout", () => {
    // 2026-11-19T10:00:00.000Z = 1795082400 s
    const NOW = new Date("2026-11-19T10:00:00.000Z");
    const NOW_SECONDS = 1795082400;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_BASIC], []);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    async function createdSessionParams() {
      const res = await POST(checkoutRequest("basic"));
      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      return mockSessionsCreate.mock.calls[0]![0];
    }

    it("expires_at = sekunda chwili utworzenia + 2100 (1795084500 dla 2026-11-19T10:00:00.000Z)", async () => {
      const params = await createdSessionParams();

      expect(params.expires_at).toBe(1795084500);
    });

    it("chwila z ułamkiem sekundy (10:00:59.789Z): expires_at jest liczbą całkowitą = sekunda zaokrąglona w dół + 2100", async () => {
      vi.setSystemTime(new Date("2026-11-19T10:00:59.789Z"));

      const params = await createdSessionParams();

      expect(Number.isInteger(params.expires_at)).toBe(true);
      expect(params.expires_at).toBe(1795084559);
    });

    it("expires_at minus sekunda chwili utworzenia mieści się ściśle między 1800 a 86400", async () => {
      const params = await createdSessionParams();
      const ttl = params.expires_at - NOW_SECONDS;

      expect(ttl).toBeGreaterThan(1800);
      expect(ttl).toBeLessThan(86400);
    });

    it("bez hostingu i bez STRIPE_PRICE_*: mode, line_items z price_data (unit_amount 6027 dla priceMonthly \"49.00\"), success_url, cancel_url, customer_email i metadata sesji równe oczekiwanym", async () => {
      const params = await createdSessionParams();

      expect(params.mode).toBe("subscription");
      expect(params.line_items).toEqual([
        {
          price_data: {
            currency: "pln",
            product_data: {
              name: "MyHelper Basic",
              description: "Subskrypcja miesięczna planu Basic",
            },
            unit_amount: 6027,
            recurring: { interval: "month" },
          },
          quantity: 1,
        },
      ]);
      expect(params.success_url).toBe(
        "https://app.example.test/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}",
      );
      expect(params.cancel_url).toBe("https://app.example.test/dashboard/subscription");
      expect(params.cancel_url).not.toContain("/pricing");
      expect(params.customer_email).toBe("wlasciciel@example.com");
      expect(params.metadata).toEqual({
        salonId: "salon-1",
        planId: PLAN_BASIC.id,
        planSlug: PLAN_BASIC.slug,
        userId: "user-1",
        termsAcceptanceId: "terms-acceptance-1",
      });
    });
  });

  // Identyfikatory cen Stripe z konfiguracji: bez hostingu trasa czyta
  // identyfikator kupowanego planu ze zmiennej STRIPE_PRICE_BASIC /
  // STRIPE_PRICE_PRO. Pomocnik ustawia obie zmienne (price_test_basic,
  // price_test_pro), potem obie na pusty napis (cena tworzona z planu).
  describe("(h) cena z konfiguracji Stripe", () => {
    const NOW = new Date("2026-11-19T10:00:00.000Z");
    const EXPIRES_AT = 1795084500;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
      mockGetStripe.mockReturnValue(stripeClient());
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    // Ta sama trasa dwa razy: z ceną z konfiguracji i z ceną tworzoną z planu.
    async function sessionParamsWithAndWithoutConfiguredPrice(plan: typeof PLAN_BASIC, slug: "basic" | "pro") {
      vi.stubEnv("STRIPE_PRICE_BASIC", "price_test_basic");
      vi.stubEnv("STRIPE_PRICE_PRO", "price_test_pro");
      selectQueue.push([plan], []);
      expect((await POST(checkoutRequest(slug))).status).toBe(200);

      vi.stubEnv("STRIPE_PRICE_BASIC", "");
      vi.stubEnv("STRIPE_PRICE_PRO", "");
      selectQueue.push([plan], []);
      expect((await POST(checkoutRequest(slug))).status).toBe(200);

      expect(mockSessionsCreate).toHaveBeenCalledTimes(2);
      return {
        configured: mockSessionsCreate.mock.calls[0]![0],
        adHoc: mockSessionsCreate.mock.calls[1]![0],
      };
    }

    function expectSharedParams(params: Record<string, unknown>, plan: typeof PLAN_BASIC) {
      expect(params.mode).toBe("subscription");
      expect(params.success_url).toBe(
        "https://app.example.test/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}",
      );
      expect(params.cancel_url).toBe("https://app.example.test/dashboard/subscription");
      expect(params.cancel_url).not.toContain("/pricing");
      expect(params.customer_email).toBe("wlasciciel@example.com");
      expect(params.metadata).toEqual({
        salonId: "salon-1",
        planId: plan.id,
        planSlug: plan.slug,
        userId: "user-1",
        termsAcceptanceId: "terms-acceptance-1",
      });
      expect(Number.isInteger(params.expires_at)).toBe(true);
      expect(params.expires_at).toBe(EXPIRES_AT);
    }

    it.each([
      ["basic", PLAN_BASIC, "price_test_basic"],
      ["pro", PLAN_PRO, "price_test_pro"],
    ] as const)(
      "plan %s: line_items = [{ price: identyfikator ceny planu z konfiguracji, quantity: 1 }] bez price_data; mode, success_url, cancel_url, customer_email, metadata i expires_at takie jak przy cenie tworzonej z planu",
      async (slug, plan, priceId) => {
        const { configured, adHoc } = await sessionParamsWithAndWithoutConfiguredPrice(plan, slug);

        expect(configured.line_items).toEqual([{ price: priceId, quantity: 1 }]);
        expect(configured.line_items[0]).not.toHaveProperty("price_data");
        expect(adHoc.line_items[0]).toHaveProperty("price_data");
        expect(adHoc.line_items[0]).not.toHaveProperty("price");

        expectSharedParams(configured, plan);
        expectSharedParams(adHoc, plan);
      },
    );
  });

  // Identyfikator ceny Stripe = zmienna kupowanego planu (STRIPE_PRICE_BASIC /
  // STRIPE_PRICE_PRO) po trim(). Hosting = VERCEL=1 albo K_SERVICE niepusty
  // po trim().
  // Na hostingu bez identyfikatora trasa odmawia 503 STRIPE_PRICE_NOT_CONFIGURED;
  // bez hostingu i bez identyfikatora tworzy cenę z planu w kwocie brutto.
  describe("cena Stripe kupowanego planu i odmowa na hostingu bez ceny", () => {
    const PRICE_ERROR =
      "Zakup planu jest chwilowo niedostępny. Nic nie zostało pobrane — spróbuj ponownie później.";
    const PRICE_LOG = "Subscription checkout refused: Stripe price not configured on hosting";

    beforeEach(() => {
      mockGetStripe.mockReturnValue(stripeClient());
    });

    async function expectPriceRefusal(slug: "basic" | "pro") {
      const res = await POST(checkoutRequest(slug));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body).toEqual({
        success: false,
        code: "STRIPE_PRICE_NOT_CONFIGURED",
        error: PRICE_ERROR,
      });
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled();
      expectNoWrites();
    }

    async function createdLineItems(slug: "basic" | "pro") {
      const res = await POST(checkoutRequest(slug));
      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
      return mockSessionsCreate.mock.calls[0]![0].line_items;
    }

    it("K_SERVICE ustawiony, STRIPE_PRICE_BASIC pusty, plan basic → 503 STRIPE_PRICE_NOT_CONFIGURED, sessions.create i subscriptions.retrieve niewywołane, zero zapisów", async () => {
      vi.stubEnv("K_SERVICE", "myhelper");
      selectQueue.push([PLAN_BASIC], []);

      await expectPriceRefusal("basic");
    });

    it("VERCEL=1, STRIPE_PRICE_BASIC pusty, plan basic → 503 STRIPE_PRICE_NOT_CONFIGURED, sessions.create i subscriptions.retrieve niewywołane, zero zapisów", async () => {
      vi.stubEnv("VERCEL", "1");
      selectQueue.push([PLAN_BASIC], []);

      await expectPriceRefusal("basic");
    });

    it('VERCEL=1, STRIPE_PRICE_BASIC = "   ", plan basic → 503 STRIPE_PRICE_NOT_CONFIGURED', async () => {
      vi.stubEnv("VERCEL", "1");
      vi.stubEnv("STRIPE_PRICE_BASIC", "   ");
      selectQueue.push([PLAN_BASIC], []);

      await expectPriceRefusal("basic");
    });

    it('VERCEL=1, STRIPE_PRICE_BASIC = "price_test_basic", STRIPE_PRICE_PRO pusty, plan basic → 200, line_items = [{ price: "price_test_basic", quantity: 1 }]', async () => {
      vi.stubEnv("VERCEL", "1");
      vi.stubEnv("STRIPE_PRICE_BASIC", "price_test_basic");
      selectQueue.push([PLAN_BASIC], []);

      expect(await createdLineItems("basic")).toEqual([{ price: "price_test_basic", quantity: 1 }]);
    });

    it('VERCEL=1, STRIPE_PRICE_BASIC = "price_test_basic", STRIPE_PRICE_PRO pusty, plan pro → 503 STRIPE_PRICE_NOT_CONFIGURED', async () => {
      vi.stubEnv("VERCEL", "1");
      vi.stubEnv("STRIPE_PRICE_BASIC", "price_test_basic");
      selectQueue.push([PLAN_PRO], []);

      await expectPriceRefusal("pro");
    });

    it('VERCEL=1, STRIPE_PRICE_BASIC = "  price_test_basic  ", plan basic → line_items = [{ price: "price_test_basic", quantity: 1 }]', async () => {
      vi.stubEnv("VERCEL", "1");
      vi.stubEnv("STRIPE_PRICE_BASIC", "  price_test_basic  ");
      selectQueue.push([PLAN_BASIC], []);

      expect(await createdLineItems("basic")).toEqual([{ price: "price_test_basic", quantity: 1 }]);
    });

    it.each([
      ["basic", 6027, PLAN_BASIC],
      ["pro", 18327, PLAN_PRO],
    ] as const)(
      "bez hostingu, bez STRIPE_PRICE_*, plan %s → price_data.unit_amount = %s",
      async (slug, unitAmount, plan) => {
        selectQueue.push([plan], []);

        const lineItems = await createdLineItems(slug);

        expect(lineItems).toHaveLength(1);
        expect(lineItems[0]).not.toHaveProperty("price");
        expect(lineItems[0].price_data.unit_amount).toBe(unitAmount);
      },
    );

    it.each([
      ["basic", "STRIPE_PRICE_BASIC", "price_test_basic", PLAN_BASIC],
      ["pro", "STRIPE_PRICE_PRO", "price_test_pro", PLAN_PRO],
    ] as const)(
      "bez hostingu, plan %s, ustawiony tylko %s = %s → line_items = [{ price: wartość tej zmiennej, quantity: 1 }]",
      async (slug, variable, priceId, plan) => {
        vi.stubEnv(variable, priceId);
        selectQueue.push([plan], []);

        expect(await createdLineItems(slug)).toEqual([{ price: priceId, quantity: 1 }]);
      },
    );

    it.each([
      ["K_SERVICE", "myhelper", "Cloud Run"],
      ["VERCEL", "1", "Vercel"],
    ] as const)(
      "%s=%s, STRIPE_PRICE_BASIC pusty, plan basic → logger.error z tekstem odmowy, planSlug basic i platform %s",
      async (variable, value, platform) => {
        vi.stubEnv(variable, value);
        selectQueue.push([PLAN_BASIC], []);

        await expectPriceRefusal("basic");
        expect(logger.error).toHaveBeenCalledWith(PRICE_LOG, { planSlug: "basic", platform, termsAcceptanceId: "terms-acceptance-1" });
      },
    );

    it("VERCEL=1, STRIPE_PRICE_PRO pusty, salon z wierszem canceled z prawdziwą subskrypcją Stripe po końcu okresu → 503 STRIPE_PRICE_NOT_CONFIGURED, subscriptions.retrieve niewywołane", async () => {
      vi.stubEnv("VERCEL", "1");
      selectQueue.push([PLAN_PRO], []);
      accessQueue.push([
        {
          subscription: subscriptionRow({
            id: "sub-row-old",
            status: "canceled",
            stripeSubscriptionId: "sub_old",
            currentPeriodEnd: new Date("2026-01-01T00:00:00.000Z"),
            createdAt: new Date("2025-12-01T00:00:00.000Z"),
          }),
          plan: PLAN_BASIC,
        },
      ]);

      await expectPriceRefusal("pro");
    });

    it("K_SERVICE ustawiony, STRIPE_PRICE_BASIC pusty, getStripe() → null, plan basic → 503 STRIPE_UNAVAILABLE", async () => {
      vi.stubEnv("K_SERVICE", "myhelper");
      mockGetStripe.mockReturnValue(null);
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe("STRIPE_UNAVAILABLE");
      expect(logger.error).not.toHaveBeenCalledWith(PRICE_LOG, expect.anything());
      expectNoWrites();
    });
  });

  // Wiersze salonu z prawdziwą subskrypcją Stripe i statusem innym niż
  // trialing/active: trasa czyta stan każdej z tych subskrypcji w Stripe
  // (`subscriptions.retrieve`, atrapa) i tworzy sesję Checkout tylko wtedy,
  // gdy każda jest w Stripe `canceled` albo `incomplete_expired`.
  describe("(i) poprzednia subskrypcja salonu w Stripe", () => {
    const NOW = new Date("2026-11-19T10:00:00.000Z");
    const DAY = 86_400_000;
    const LIVE_ERROR =
      "Poprzednia subskrypcja jest jeszcze otwarta w systemie płatności. Nowy zakup będzie możliwy po jej zamknięciu. Jeśli to się przedłuża, skontaktuj się z obsługą.";
    const LIVE_LOG = "Subscription checkout refused: previous Stripe subscription still live, manual handling";

    // Wiersz canceled z prawdziwą subskrypcją Stripe po końcu okresu: lokalnie
    // nic nie odmawia zakupu.
    function accessRow(overrides: Record<string, unknown> = {}) {
      return {
        subscription: subscriptionRow({
          id: "sub-row-old",
          status: "canceled",
          stripeSubscriptionId: "sub_old",
          currentPeriodEnd: new Date(NOW.getTime() - 3 * DAY),
          createdAt: new Date("2026-08-01T10:00:00.000Z"),
          ...overrides,
        }),
        plan: PLAN_BASIC,
      };
    }

    function stripeSubscription(id: string, overrides: Record<string, unknown> = {}) {
      return { id, object: "subscription", status: "canceled", cancel_at_period_end: false, ...overrides };
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      mockGetStripe.mockReturnValue(stripeClient());
      // Zapytanie o wiersze bieżące (trialing/active) nie widzi canceled/past_due.
      selectQueue.push([PLAN_PRO], []);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function expectLiveRefusal() {
      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();
      expect(res.status).toBe(409);
      expect(body).toEqual({
        success: false,
        code: "PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE",
        error: LIVE_ERROR,
      });
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    }

    async function expectCheckoutCreated() {
      const res = await POST(checkoutRequest("pro"));
      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    }

    async function expectStripeUnavailable() {
      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body).toEqual({
        success: false,
        code: "STRIPE_UNAVAILABLE",
        error: "Płatności online są chwilowo niedostępne. Plan nie został zmieniony — spróbuj ponownie później.",
      });
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    }

    it("canceled po końcu okresu, Stripe past_due z cancel_at_period_end: true: 409 PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE bez until, bez sesji Stripe i zapisów, logger.error z id wiersza i id subskrypcji", async () => {
      accessQueue.push([accessRow()]);
      mockSubscriptionsRetrieve.mockResolvedValue(
        stripeSubscription("sub_old", { status: "past_due", cancel_at_period_end: true }),
      );

      await expectLiveRefusal();
      expect(logger.error).toHaveBeenCalledWith(LIVE_LOG, {
        subscriptionId: "sub-row-old",
        stripeSubscriptionId: "sub_old",
        stripeStatus: "past_due",
        cancelAtPeriodEnd: true,
        termsAcceptanceId: "terms-acceptance-1",
      });
    });

    it("Stripe active z cancel_at_period_end: true: 409 PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE, bez sesji Stripe", async () => {
      accessQueue.push([accessRow()]);
      mockSubscriptionsRetrieve.mockResolvedValue(
        stripeSubscription("sub_old", { status: "active", cancel_at_period_end: true }),
      );

      await expectLiveRefusal();
    });

    it("Stripe canceled: sesja Checkout (200); retrieve raz, z id subskrypcji, {} i STRIPE_LOCKED_READ_OPTIONS", async () => {
      accessQueue.push([accessRow()]);
      mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription("sub_old", { status: "canceled" }));

      await expectCheckoutCreated();
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledTimes(1);
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledWith("sub_old", {}, STRIPE_LOCKED_READ_OPTIONS);
      expect(STRIPE_LOCKED_READ_OPTIONS).toEqual({ timeout: 8_000 });
    });

    it("Stripe incomplete_expired: sesja Checkout (200)", async () => {
      accessQueue.push([accessRow()]);
      mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription("sub_old", { status: "incomplete_expired" }));

      await expectCheckoutCreated();
    });

    it.each(["unpaid", "incomplete", "trialing", "paused"])(
      "Stripe %s: 409 PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE, bez sesji Stripe",
      async (stripeStatus) => {
        accessQueue.push([accessRow()]);
        mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription("sub_old", { status: stripeStatus }));

        await expectLiveRefusal();
      },
    );

    it("past_due po końcu okresu + 7 dni, Stripe past_due: 409 PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE, bez sesji Stripe", async () => {
      accessQueue.push([accessRow({ status: "past_due", currentPeriodEnd: new Date(NOW.getTime() - 8 * DAY) })]);
      mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription("sub_old", { status: "past_due" }));

      await expectLiveRefusal();
    });

    it("retrieve odrzuca StripeInvalidRequestError z code resource_missing (404): sesja Checkout (200) i logger.warn z id wiersza i id subskrypcji", async () => {
      accessQueue.push([accessRow()]);
      mockSubscriptionsRetrieve.mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          message: "No such subscription: 'sub_old'",
          type: "invalid_request_error",
          code: "resource_missing",
          statusCode: 404,
        }),
      );

      await expectCheckoutCreated();
      expect(logger.warn).toHaveBeenCalledWith(
        "Subscription checkout: previous Stripe subscription not found in Stripe, treated as ended",
        { subscriptionId: "sub-row-old", stripeSubscriptionId: "sub_old", termsAcceptanceId: "terms-acceptance-1" },
      );
    });

    it.each([
      [
        "StripeInvalidRequestError 404 bez code resource_missing",
        () =>
          new Stripe.errors.StripeInvalidRequestError({
            message: "Not found",
            type: "invalid_request_error",
            statusCode: 404,
          }),
      ],
      [
        "StripeAuthenticationError",
        () => new Stripe.errors.StripeAuthenticationError({ message: "Invalid API Key provided", type: "authentication_error" }),
      ],
      [
        "StripeConnectionError (przekroczony czas)",
        () => new Stripe.errors.StripeConnectionError({ message: "Request aborted due to timeout being reached (8000ms)", type: "api_error" }),
      ],
      [
        "StripeAPIError",
        () => new Stripe.errors.StripeAPIError({ message: "Internal error", type: "api_error", statusCode: 500 }),
      ],
    ])("retrieve odrzuca %s: 503 STRIPE_UNAVAILABLE, bez sesji Stripe i zapisów", async (_label, makeError) => {
      accessQueue.push([accessRow()]);
      mockSubscriptionsRetrieve.mockRejectedValue(makeError());

      await expectStripeUnavailable();
    });

    it("tylko wiersze ze stripeSubscriptionId null i sim_…: retrieve niewołane, sesja Checkout (200)", async () => {
      accessQueue.push([
        accessRow({ id: "sub-row-null", stripeSubscriptionId: null }),
        accessRow({ id: "sub-row-sim", stripeSubscriptionId: "sim_sub_1", createdAt: new Date("2026-07-01T10:00:00.000Z") }),
      ]);

      await expectCheckoutCreated();
      expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled();
    });

    it("dwa wiersze: nowszy zakończony w Stripe, starszy żyje w Stripe: 409 PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE; retrieve raz dla każdego z dwóch id", async () => {
      accessQueue.push([
        accessRow({ id: "sub-row-new", stripeSubscriptionId: "sub_new", createdAt: new Date("2026-10-01T10:00:00.000Z") }),
        accessRow({ id: "sub-row-old", stripeSubscriptionId: "sub_old", createdAt: new Date("2026-08-01T10:00:00.000Z") }),
      ]);
      mockSubscriptionsRetrieve.mockImplementation(async (id: string) =>
        id === "sub_new"
          ? stripeSubscription("sub_new", { status: "canceled" })
          : stripeSubscription("sub_old", { status: "past_due" }),
      );

      await expectLiveRefusal();
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledTimes(2);
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledWith("sub_new", {}, STRIPE_LOCKED_READ_OPTIONS);
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledWith("sub_old", {}, STRIPE_LOCKED_READ_OPTIONS);
      expect(logger.error).toHaveBeenCalledWith(LIVE_LOG, {
        subscriptionId: "sub-row-old",
        stripeSubscriptionId: "sub_old",
        stripeStatus: "past_due",
        cancelAtPeriodEnd: false,
        termsAcceptanceId: "terms-acceptance-1",
      });
    });

    it("dwa wiersze z tym samym id subskrypcji Stripe: retrieve raz, sesja Checkout (200) przy Stripe canceled", async () => {
      accessQueue.push([
        accessRow({ id: "sub-row-new", createdAt: new Date("2026-10-01T10:00:00.000Z") }),
        accessRow({ id: "sub-row-old", createdAt: new Date("2026-08-01T10:00:00.000Z") }),
      ]);
      mockSubscriptionsRetrieve.mockResolvedValue(stripeSubscription("sub_old", { status: "canceled" }));

      await expectCheckoutCreated();
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledTimes(1);
    });

    it.each(["trialing", "active"])(
      "wiersz %s z prawdziwym id w odczycie wszystkich wierszy i wiersz canceled po końcu okresu: retrieve tylko dla id wiersza canceled",
      async (status) => {
        accessQueue.push([
          accessRow({
            id: "sub-row-current",
            status,
            stripeSubscriptionId: "sub_current",
            trialEndsAt: new Date(NOW.getTime() + 10 * DAY),
            currentPeriodEnd: new Date(NOW.getTime() + 20 * DAY),
            createdAt: new Date("2026-11-10T10:00:00.000Z"),
          }),
          accessRow(),
        ]);
        mockSubscriptionsRetrieve.mockImplementation(async (id: string) =>
          stripeSubscription(id, { status: id === "sub_old" ? "canceled" : "active" }),
        );

        await expectCheckoutCreated();
        expect(mockSubscriptionsRetrieve.mock.calls).toEqual([["sub_old", {}, STRIPE_LOCKED_READ_OPTIONS]]);
      },
    );

    it("canceled z końcem okresu w przyszłości: 409 PURCHASE_BLOCKED_UNTIL_PERIOD_END z until, retrieve niewołane", async () => {
      accessQueue.push([accessRow({ currentPeriodEnd: new Date("2026-12-01T10:00:00.000Z") })]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("PURCHASE_BLOCKED_UNTIL_PERIOD_END");
      expect(body.until).toBe("2026-12-01T10:00:00.000Z");
      expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("wiersz bieżący z prawdziwą subskrypcją Stripe, inny plan, obok wiersza canceled z prawdziwym id: 409 PLAN_CHANGE_UNSUPPORTED, retrieve niewołane", async () => {
      const current = subscriptionRow({ id: "sub-row-current", status: "active", stripeSubscriptionId: "sub_current" });
      selectQueue.length = 0;
      selectQueue.push([PLAN_PRO], [current]);
      accessQueue.push([accessRow()]);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe("PLAN_CHANGE_UNSUPPORTED");
      expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });
  });

  // Zakup planu zamknięty (`isPlanPurchaseOpen()` = false): 409 PURCHASE_CLOSED
  // po sesji, salonie i walidacji body, przed odczytem planu, wywołaniem Stripe
  // i zapisem — także przy skonfigurowanym Stripe i cenie na hostingu.
  // Dane firmy do faktury (faktura ręczna): pełna nazwa firmy, NIP i adres
  // salonu, czytane przez forSalon salonu z sesji. Bez kompletu 409 z listą
  // braków, przed jakimkolwiek wywołaniem Stripe.
  describe("(k) dane firmy do faktury", () => {
    beforeEach(() => {
      mockGetStripe.mockReturnValue(stripeClient());
      vi.stubEnv("STRIPE_PRICE_BASIC", "price_test_basic");
      selectQueue.push([PLAN_BASIC], []);
    });

    async function expectBillingRefusal(missing: string[]) {
      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();
      expect(res.status).toBe(409);
      expect(body.success).toBe(false);
      expect(body.code).toBe("BILLING_DATA_MISSING");
      expect(body.missing).toEqual(missing);
      expect(body.error).toMatch(/^Aby kupić plan, uzupełnij w Ustawienia → Dane salonu: /);
      expect(body.url).toBeUndefined();
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockPricesRetrieve).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
      expect(logger.warn).toHaveBeenCalledWith("Subscription checkout refused: billing data missing", {
        planSlug: "basic",
        missing,
      });
      return body;
    }

    it("komplet danych: 200 z sesją Checkout, odczyt salonu przez forSalon z filtrem salonu z sesji", async () => {
      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(new PgDialect().sqlToQuery(salonWheres[0] as SQL).params).toEqual(["salon-1"]);
      expectNoWrites();
    });

    it("brak wszystkich danych: 409 z listą legalName, nip, address i polskim komunikatem", async () => {
      billing.rows = [{ address: null, settingsJson: {} }];

      const body = await expectBillingRefusal(["legalName", "nip", "address"]);
      expect(body.error).toBe(
        "Aby kupić plan, uzupełnij w Ustawienia → Dane salonu: pełna nazwa firmy, NIP, adres. Te dane trafią na fakturę. Nic nie zostało pobrane.",
      );
    });

    it("brak wiersza salonu: 409 z pełną listą braków", async () => {
      billing.rows = [];
      await expectBillingRefusal(["legalName", "nip", "address"]);
    });

    it.each([
      ["sama nazwa firmy", { ...BILLING_COMPLETE_SALON, settingsJson: { nip: "1234563218" } }, ["legalName"]],
      ["NIP z błędną sumą kontrolną", { ...BILLING_COMPLETE_SALON, settingsJson: { nip: "1234563219", sellerLegalName: "Anna Testowa Studio Test" } }, ["nip"]],
      ["pusty adres", { ...BILLING_COMPLETE_SALON, address: "   " }, ["address"]],
    ] as const)("brak: %s → 409 z jednym polem", async (_label, row, missing) => {
      billing.rows = [row];
      await expectBillingRefusal([...missing]);
    });

    it("braki danych nie wyprzedzają zamkniętego zakupu: 409 PURCHASE_CLOSED bez odczytu salonu", async () => {
      purchase.open = false;
      billing.rows = [];

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe(PURCHASE_CLOSED_CODE);
      expect(mockRaw).not.toHaveBeenCalled();
      expect(salonWheres).toHaveLength(0);
    });

    it("metadata sesji Stripe bez danych firmy salonu (tylko identyfikatory)", async () => {
      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      const params = mockSessionsCreate.mock.calls[0]![0];
      expect(params.metadata).toEqual({
        salonId: "salon-1",
        planId: PLAN_BASIC.id,
        planSlug: "basic",
        userId: "user-1",
        termsAcceptanceId: "terms-acceptance-1",
      });
      expect(JSON.stringify(params)).not.toMatch(/1234563218|Testowa/);
    });
  });

  // Cena z konfiguracji (STRIPE_PRICE_*) czytana ze Stripe przed sesją
  // Checkout: PLN, co 1 miesiąc, aktywna, kwota = brutto planu w groszach.
  // Inaczej 503 STRIPE_PRICE_MISMATCH i logger.error.
  describe("(l) zgodność ceny Stripe z planem", () => {
    const MISMATCH_LOG = "Subscription checkout refused: Stripe price does not match plan";

    beforeEach(() => {
      mockGetStripe.mockReturnValue(stripeClient());
      vi.stubEnv("STRIPE_PRICE_BASIC", "price_test_basic");
      selectQueue.push([PLAN_BASIC], []);
    });

    async function expectMismatch(reasons: string[]) {
      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body).toEqual({
        success: false,
        code: "STRIPE_PRICE_MISMATCH",
        error: "Zakup planu jest chwilowo niedostępny. Nic nie zostało pobrane — spróbuj ponownie później.",
      });
      expect(mockPricesRetrieve).toHaveBeenCalledWith("price_test_basic");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
      expect(logger.error).toHaveBeenCalledWith(
        MISMATCH_LOG,
        expect.objectContaining({ planSlug: "basic", priceId: "price_test_basic", reasons, expectedUnitAmount: 6027 }),
      );
    }

    it("cena zgodna: 200, prices.retrieve z identyfikatorem planu przed sesją Checkout", async () => {
      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockPricesRetrieve).toHaveBeenCalledWith("price_test_basic");
      expect(mockPricesRetrieve.mock.invocationCallOrder[0]!).toBeLessThan(
        mockSessionsCreate.mock.invocationCallOrder[0]!,
      );
      expect(mockSessionsCreate.mock.calls[0]![0].line_items).toEqual([{ price: "price_test_basic", quantity: 1 }]);
      expect(logger.error).not.toHaveBeenCalledWith(MISMATCH_LOG, expect.anything());
    });

    it("waluta EUR: 503 STRIPE_PRICE_MISMATCH", async () => {
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 6027, { currency: "eur" }));
      await expectMismatch(["currency"]);
    });

    it("kwota netto zamiast brutto (4900): 503 STRIPE_PRICE_MISMATCH", async () => {
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 4900));
      await expectMismatch(["amount"]);
    });

    it("cena innego planu (Pro): 503 STRIPE_PRICE_MISMATCH", async () => {
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 18327));
      await expectMismatch(["amount"]);
    });

    it.each([
      ["rok", { recurring: { interval: "year", interval_count: 1 } }],
      ["co 3 miesiące", { recurring: { interval: "month", interval_count: 3 } }],
      ["jednorazowa", { type: "one_time", recurring: null }],
    ] as const)("interwał: %s → 503 STRIPE_PRICE_MISMATCH", async (_label, overrides) => {
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 6027, overrides));
      await expectMismatch(["interval"]);
    });

    it("cena nieaktywna: 503 STRIPE_PRICE_MISMATCH", async () => {
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 6027, { active: false }));
      await expectMismatch(["inactive"]);
    });

    it("cena bez kwoty (unit_amount null): 503 STRIPE_PRICE_MISMATCH", async () => {
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 6027, { unit_amount: null }));
      await expectMismatch(["amount"]);
    });

    it("kilka niezgodności naraz: wszystkie w logu", async () => {
      mockPricesRetrieve.mockResolvedValue(
        stripePrice("price_test_basic", 100, { currency: "usd", active: false, recurring: { interval: "week", interval_count: 1 } }),
      );
      await expectMismatch(["currency", "interval", "inactive", "amount"]);
    });

    it("ceny nie ma w Stripe (resource_missing): 503 STRIPE_PRICE_MISMATCH", async () => {
      mockPricesRetrieve.mockRejectedValue(Object.assign(new Error("No such price"), { code: "resource_missing" }));
      await expectMismatch(["missing"]);
    });

    it("inny błąd odczytu ceny: 503 STRIPE_UNAVAILABLE, bez sesji", async () => {
      mockPricesRetrieve.mockRejectedValue(new Error("connection reset"));

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe("STRIPE_UNAVAILABLE");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
      expect(logger.error).toHaveBeenCalledWith("Subscription checkout refused: Stripe price read failed", {
        error: "connection reset",
        planSlug: "basic",
        termsAcceptanceId: "terms-acceptance-1",
      });
    });

    it("plan pro z ceną pro w konfiguracji (18327 przy 149.00 netto): 200", async () => {
      selectQueue.length = 0;
      selectQueue.push([PLAN_PRO], []);
      vi.stubEnv("STRIPE_PRICE_PRO", "price_test_pro");

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockPricesRetrieve).toHaveBeenCalledWith("price_test_pro");
    });

    it("cena tworzona w żądaniu (bez STRIPE_PRICE_*, poza hostingiem): bez prices.retrieve", async () => {
      vi.stubEnv("STRIPE_PRICE_BASIC", "");

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockPricesRetrieve).not.toHaveBeenCalled();
    });

    it("niezgodna cena przy poprzedniej subskrypcji w Stripe: odmowa przed odczytem subskrypcji", async () => {
      accessQueue.push([
        {
          subscription: subscriptionRow({
            status: "canceled",
            stripeSubscriptionId: "sub_old",
            currentPeriodEnd: new Date("2026-01-01T00:00:00.000Z"),
            createdAt: new Date("2025-12-01T00:00:00.000Z"),
          }),
          plan: PLAN_BASIC,
        },
      ]);
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 4900));

      await expectMismatch(["amount"]);
      expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled();
    });
  });

  describe("(j) zakup planu zamknięty", () => {
    beforeEach(() => {
      purchase.open = false;
      mockGetStripe.mockReturnValue(stripeClient());
    });

    function expectNoPurchaseSideEffects() {
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(mockSubscriptionsRetrieve).not.toHaveBeenCalled();
      expect(mockPricesRetrieve).not.toHaveBeenCalled();
      expect(mockForSalon).not.toHaveBeenCalled();
      expect(mockRaw).not.toHaveBeenCalled();
      expectNoWrites();
    }

    // Celowy wyzwalacz: od PR5 zakup jest otwarty; zaczerwieni się, gdy ktoś
    // go zamknie. Zamknięcie zakupu = świadoma zmiana tego testu w pełnym
    // procesie płatności (Leo, Ethan, Ryan). Zachowanie przy zamkniętym zakupie
    // niżej sprawdza atrapa (purchase.open = false) — trasa dalej odmawia
    // fail-closed, gdy przełącznik wróci na false.
    it("prawdziwy isPlanPurchaseOpen() zwraca true (zakup otwarty od PR5)", async () => {
      const actual = await vi.importActual<typeof import("@/lib/features")>("@/lib/features");
      expect(actual.isPlanPurchaseOpen()).toBe(true);
    });

    it.each(["basic", "pro"])(
      "plan %s przy skonfigurowanym Stripe: 409 PURCHASE_CLOSED, bez Stripe, odczytów planu i zapisów",
      async (planSlug) => {
        selectQueue.push([planSlug === "pro" ? PLAN_PRO : PLAN_BASIC], []);

        const res = await POST(checkoutRequest(planSlug));
        const body = await res.json();

        expect(res.status).toBe(409);
        expect(body).toEqual({ success: false, code: PURCHASE_CLOSED_CODE, error: PURCHASE_CLOSED_MESSAGE });
        expect(body.url).toBeUndefined();
        expectNoPurchaseSideEffects();
        // Kolejka odczytów nietknięta: trasa nie czytała planu ani wierszy salonu.
        expect(selectQueue).toHaveLength(2);
        expect(logger.warn).toHaveBeenCalledWith("Subscription checkout refused: plan purchase closed", { planSlug });
      },
    );

    it("na hostingu z ceną Stripe: nadal 409 PURCHASE_CLOSED (zamknięcie nie zależy od konfiguracji Stripe)", async () => {
      vi.stubEnv("K_SERVICE", "myhelper");
      vi.stubEnv("STRIPE_PRICE_BASIC", "price_basic_123");

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe(PURCHASE_CLOSED_CODE);
      expectNoPurchaseSideEffects();
    });

    it("komunikat po polsku: adres wsparcia, bez obietnicy terminu ani ceny", () => {
      expect(PURCHASE_CLOSED_MESSAGE).toContain(SUPPORT_CONTACT);
      expect(PURCHASE_CLOSED_MESSAGE).toMatch(/Nic nie zostało pobrane/);
      expect(PURCHASE_CLOSED_MESSAGE).not.toMatch(/wkrótce|niedługo|zł|PLN|netto|brutto|\d/i);
    });

    it("401 bez sesji: odpowiedź logowania, nie stan sprzedaży", async () => {
      const { NextResponse } = await import("next/server");
      mockRequireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      mockIsAuthError.mockReturnValue(true);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(401);
      expect(JSON.stringify(body)).not.toContain(PURCHASE_CLOSED_CODE);
      expectNoPurchaseSideEffects();
    });

    it("404 gdy użytkownik nie ma salonu (przed kontrolą zakupu)", async () => {
      mockGetUserSalonId.mockResolvedValue(null);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(404);
      expectNoPurchaseSideEffects();
    });

    it("400 przy niepoprawnym planSlug (przed kontrolą zakupu)", async () => {
      const res = await POST(checkoutRequest("enterprise"));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.code).not.toBe(PURCHASE_CLOSED_CODE);
      expectNoPurchaseSideEffects();
    });

    it("429 przy przekroczonym limicie (przed sesją i kontrolą zakupu)", async () => {
      mockRateLimitCheck.mockReturnValue({ success: false, remaining: 0, reset: 30000 });

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(429);
      expect(mockRequireAuth).not.toHaveBeenCalled();
      expectNoPurchaseSideEffects();
    });

    it("500 gdy body nie jest JSON-em (przed kontrolą zakupu)", async () => {
      const res = await POST(
        new Request("http://localhost:3000/api/subscriptions/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{nie-json",
        }),
      );

      expect(res.status).toBe(500);
      expectNoPurchaseSideEffects();
    });

    it("zakup otwarty: ta sama ścieżka daje sesję Checkout (200)", async () => {
      purchase.open = true;
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    });
  });
  describe("(m) zgoda na regulamin i umowa powierzenia przed Stripe", () => {
    beforeEach(() => {
      mockGetStripe.mockImplementation(() => {
        consent.events.push("stripe");
        return stripeClient();
      });
      selectQueue.push([PLAN_BASIC], []);
    });

    function expectNoConsentNoStripe() {
      expect(consent.inserts).toEqual([]);
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockPricesRetrieve).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expectNoWrites();
    }

    it("200: jeden wpis zgody (wersja z serwera, salon z sesji, konto z sesji) przed pierwszym wywołaniem Stripe", async () => {
      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(consent.inserts).toEqual([
        [{ salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_VERSION, source: "checkout" }],
      ]);
      expect(consent.events).toEqual(["dpa-read", "consent-insert", "stripe"]);
      expect(new PgDialect().sqlToQuery(consent.dpaWheres[0] as SQL).params).toEqual(["salon-1", "dpa", DPA_VERSION]);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    });

    it("log: id wpisu zgody obok id sesji Stripe, bez danych osobowych", async () => {
      await POST(checkoutRequest("basic"));

      expect(logger.info).toHaveBeenCalledWith("Stripe Checkout session created", {
        sessionId: "cs_test_1",
        planSlug: "basic",
        pilotDiscount: false,
        termsAcceptanceId: "terms-acceptance-1",
      });
      const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
      expect(logged).not.toContain("wlasciciel@example.com");
      expect(logged).not.toContain("user-1");
    });

    it("wersja, konto i salon z body są ignorowane: zapis z wersji serwera i sesji", async () => {
      const res = await POST(
        rawCheckoutRequest({
          planSlug: "basic",
          acceptedTermsVersion: TERMS_VERSION,
          userId: "cudze-konto",
          salonId: "cudzy-salon",
          termsVersion: "1999-01-01",
        }),
      );

      expect(res.status).toBe(200);
      expect(JSON.stringify(consent.inserts)).not.toMatch(/cudz|1999/);
      expect(consent.inserts).toEqual([
        [{ salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_VERSION, source: "checkout" }],
      ]);
    });

    it("400 bez acceptedTermsVersion (pole wyboru niezaznaczone): bez odczytów, zgody i Stripe", async () => {
      const res = await POST(rawCheckoutRequest({ planSlug: "basic" }));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.details.acceptedTermsVersion).toBeDefined();
      expect(mockRaw).not.toHaveBeenCalled();
      expectNoConsentNoStripe();
    });

    it.each([[""], ["   "], [123], [null], ["x".repeat(65)]])("400 przy acceptedTermsVersion = %j", async (acceptedTermsVersion) => {
      const res = await POST(rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion }));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.details.acceptedTermsVersion).toBeDefined();
      expectNoConsentNoStripe();
    });

    it("409 TERMS_VERSION_MISMATCH przy wersji innej niż bieżąca: bieżąca wersja w odpowiedzi, bez odczytów bazy, zgody i Stripe", async () => {
      const res = await POST(rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: "2026-01-01" }));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe(TERMS_VERSION_MISMATCH_CODE);
      expect(body.termsVersion).toBe(TERMS_VERSION);
      expect(body.error).toMatch(/Odśwież stronę/);
      expect(body.error).toMatch(/Nic nie zostało pobrane/);
      expect(mockRaw).not.toHaveBeenCalled();
      expectNoConsentNoStripe();
    });

    it("zakup zamknięty i stara wersja regulaminu: nadal 409 PURCHASE_CLOSED (bramka zakupu pierwsza)", async () => {
      purchase.open = false;

      const res = await POST(rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: "2026-01-01" }));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.code).toBe(PURCHASE_CLOSED_CODE);
      expectNoConsentNoStripe();
    });

    it("409 DPA_ACCEPTANCE_REQUIRED bez akceptacji DPA w bieżącej wersji i bez pola DPA: wersja i odnośnik do DPA, bez kontaktu, bez zgody i Stripe", async () => {
      consent.dpaRows = [];

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body).toEqual({
        success: false,
        code: DPA_ACCEPTANCE_REQUIRED_CODE,
        dpaVersion: DPA_VERSION,
        dpaHref: LEGAL_DOCUMENTS.dpa.href,
        error: DPA_ACCEPTANCE_REQUIRED_MESSAGE,
      });
      expect(DPA_ACCEPTANCE_REQUIRED_MESSAGE).toBe(
        "Zaznacz akceptację aktualnej umowy powierzenia i kup ponownie. Nic nie zostało pobrane.",
      );
      expect(DPA_ACCEPTANCE_REQUIRED_MESSAGE).not.toContain(SUPPORT_CONTACT);
      // Odczyt szuka wpisu DPA w bieżącej wersji; starsza wersja nie przechodzi.
      expect(new PgDialect().sqlToQuery(consent.dpaWheres[0] as SQL).params).toEqual(["salon-1", "dpa", DPA_VERSION]);
      expectNoConsentNoStripe();
    });

    it("(a) brak DPA i pole z bieżącą wersją DPA: dwa wpisy (DPA i regulamin, checkout, wersje z serwera) w jednym zapisie, potem Stripe; id regulaminu w metadata", async () => {
      consent.dpaRows = [];
      // Kolejność wierszy z RETURNING nie jest gwarantowana: id regulaminu wybierane po dokumencie.
      consent.insertResult = [
        { id: "dpa-acceptance-new", document: "dpa" },
        { id: "terms-acceptance-1", document: "terms" },
      ];

      const res = await POST(
        rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion: DPA_VERSION }),
      );

      expect(res.status).toBe(200);
      expect(consent.inserts).toEqual([
        [
          { salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_VERSION, source: "checkout" },
          { salonId: "salon-1", userId: "user-1", document: "dpa", version: DPA_VERSION, source: "checkout" },
        ],
      ]);
      expect(consent.events).toEqual(["dpa-read", "consent-insert", "stripe"]);
      expect(mockRaw).toHaveBeenCalledWith("salon-1");
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(mockSessionsCreate.mock.calls[0]![0].metadata.termsAcceptanceId).toBe("terms-acceptance-1");
      expectNoWrites();
    });

    it("(a') wersja DPA z białymi znakami: po trim bieżąca, zapis wersji z serwera", async () => {
      consent.dpaRows = [];
      consent.insertResult = [
        { id: "terms-acceptance-1", document: "terms" },
        { id: "dpa-acceptance-new", document: "dpa" },
      ];

      const res = await POST(
        rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion: ` ${DPA_VERSION} ` }),
      );

      expect(res.status).toBe(200);
      expect((consent.inserts[0] as unknown[])[1]).toEqual(
        expect.objectContaining({ document: "dpa", version: DPA_VERSION, source: "checkout" }),
      );
    });

    it.each([["2026-01-01"], ["1999-12-31"]])(
      "(b) brak DPA w bieżącej wersji (np. stara) i pole ze starą wersją %s: 409 z bieżącą wersją, bez zapisu i Stripe",
      async (acceptedDpaVersion) => {
        consent.dpaRows = [];

        const res = await POST(rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion }));
        const body = await res.json();

        expect(res.status).toBe(409);
        expect(body.code).toBe(DPA_ACCEPTANCE_REQUIRED_CODE);
        expect(body.dpaVersion).toBe(DPA_VERSION);
        expect(body.dpaHref).toBe(LEGAL_DOCUMENTS.dpa.href);
        expect(body.error).toBe(DPA_VERSION_MISMATCH_MESSAGE);
        expect(body.error).toBe("Umowa powierzenia zmieniła się od otwarcia strony. Odśwież stronę i zaakceptuj bieżącą wersję. Nic nie zostało pobrane.");
        expect(consent.events).toEqual(["dpa-read"]);
        expectNoConsentNoStripe();
      },
    );

    it("brak pola DPA: dotychczasowy komunikat, nie komunikat o zmianie wersji", async () => {
      consent.dpaRows = [];

      const res = await POST(rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION }));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.error).toBe(DPA_ACCEPTANCE_REQUIRED_MESSAGE);
      expect(body.error).not.toBe(DPA_VERSION_MISMATCH_MESSAGE);
      expectNoConsentNoStripe();
    });

    it("(c) DPA w bieżącej wersji już jest i przyszło pole DPA: tylko wpis regulaminu, bez drugiego wpisu DPA", async () => {
      const res = await POST(
        rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion: DPA_VERSION }),
      );

      expect(res.status).toBe(200);
      expect(consent.inserts).toEqual([
        [{ salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_VERSION, source: "checkout" }],
      ]);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
    });

    it("(d) pracownik albo recepcja (brak salonu właściciela w sesji): 404 przed odczytem i zapisem, także z polem DPA", async () => {
      mockGetUserSalonId.mockResolvedValue(null);
      consent.dpaRows = [];

      const res = await POST(
        rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion: DPA_VERSION }),
      );

      expect(res.status).toBe(404);
      expect(mockRaw).not.toHaveBeenCalled();
      expect(consent.events).toEqual([]);
      expectNoConsentNoStripe();
    });

    it("(e) salonId, konto i wersja z body pominięte przy akceptacji DPA: wpisy z salonu i konta sesji, wersje z serwera", async () => {
      consent.dpaRows = [];
      consent.insertResult = [
        { id: "terms-acceptance-1", document: "terms" },
        { id: "dpa-acceptance-new", document: "dpa" },
      ];

      const res = await POST(
        rawCheckoutRequest({
          planSlug: "basic",
          acceptedTermsVersion: TERMS_VERSION,
          acceptedDpaVersion: DPA_VERSION,
          salonId: "cudzy-salon",
          userId: "cudze-konto",
          dpaVersion: "1999-01-01",
        }),
      );

      expect(res.status).toBe(200);
      expect(mockForSalon).toHaveBeenCalledWith("salon-1");
      expect(mockForSalon).not.toHaveBeenCalledWith("cudzy-salon");
      expect(JSON.stringify(consent.inserts)).not.toMatch(/cudz|1999/);
      expect(consent.inserts).toEqual([
        [
          { salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_VERSION, source: "checkout" },
          { salonId: "salon-1", userId: "user-1", document: "dpa", version: DPA_VERSION, source: "checkout" },
        ],
      ]);
    });

    it.each([[""], ["   "], [123], [null], ["x".repeat(65)]])("400 przy acceptedDpaVersion = %j: bez odczytów, zgody i Stripe", async (acceptedDpaVersion) => {
      consent.dpaRows = [];

      const res = await POST(rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion }));
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.details.acceptedDpaVersion).toBeDefined();
      expect(mockRaw).not.toHaveBeenCalled();
      expectNoConsentNoStripe();
    });

    it("błąd zapisu pary wpisów (DPA i regulamin): 500 bez Stripe", async () => {
      consent.dpaRows = [];
      consent.insertResult = Object.assign(new Error("db"), { code: "23514" });

      const res = await POST(
        rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion: DPA_VERSION }),
      );

      expect(res.status).toBe(500);
      expect((await res.json()).code).toBe("TERMS_ACCEPTANCE_NOT_RECORDED");
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("zapis zwraca wiersz regulaminu, ale nie wiersza DPA: 500 TERMS_ACCEPTANCE_NOT_RECORDED, Stripe niewołany", async () => {
      consent.dpaRows = [];
      consent.insertResult = [{ id: "terms-acceptance-1", document: "terms" }];

      const res = await POST(
        rawCheckoutRequest({ planSlug: "basic", acceptedTermsVersion: TERMS_VERSION, acceptedDpaVersion: DPA_VERSION }),
      );

      expect(res.status).toBe(500);
      expect((await res.json()).code).toBe("TERMS_ACCEPTANCE_NOT_RECORDED");
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("dane do faktury niepełne: 409 BILLING_DATA_MISSING przed odczytem DPA i zapisem zgody", async () => {
      billing.rows = [{ address: null, settingsJson: {} }];

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("BILLING_DATA_MISSING");
      expect(consent.events).toEqual([]);
      expectNoConsentNoStripe();
    });

    it("500 przy błędzie zapisu zgody: zero wywołań Stripe, w logu bez treści błędu bazy", async () => {
      consent.insertResult = Object.assign(new Error("violates check constraint (salon-1, user-1)"), { code: "23514" });

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(body.code).toBe("TERMS_ACCEPTANCE_NOT_RECORDED");
      expect(body.error).toMatch(/Nic nie zostało pobrane/);
      expect(consent.events).toEqual(["dpa-read", "consent-insert"]);
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockPricesRetrieve).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith("Subscription checkout refused: terms acceptance not recorded", {
        planSlug: "basic",
        errorName: "Error",
        errorCode: "23514",
      });
      expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("user-1");
    });

    it("500, gdy zapis zgody nie zwrócił wiersza: zero wywołań Stripe", async () => {
      consent.insertResult = [];

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(500);
      expect(mockGetStripe).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("500 przy błędzie odczytu akceptacji DPA: bez zgody i Stripe", async () => {
      consent.dpaRows = new Error("connection reset");

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(500);
      expectNoConsentNoStripe();
    });

    it("500 przy błędzie bazy przy odczycie danych salonu do faktury: bez zgody i Stripe", async () => {
      billing.rows = new Error("connection reset");

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(500);
      expect(consent.events).toEqual([]);
      expectNoConsentNoStripe();
    });

    it("Stripe zawodzi po zapisie zgody (502): wpis zgody zapisany przed Stripe, id wpisu w logu błędu", async () => {
      mockSessionsCreate.mockRejectedValue(new Error("Stripe down"));

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(502);
      expect(consent.inserts).toHaveLength(1);
      expect(consent.events).toEqual(["dpa-read", "consent-insert", "stripe"]);
      expect(logger.error).toHaveBeenCalledWith(
        "Stripe Checkout creation failed",
        expect.objectContaining({ termsAcceptanceId: "terms-acceptance-1" }),
      );
    });

    it("Stripe nieskonfigurowany (503) po zapisie zgody: wpis zgody zostaje, id wpisu w logu odmowy", async () => {
      mockGetStripe.mockImplementation(() => {
        consent.events.push("stripe");
        return null;
      });

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(503);
      expect(consent.inserts).toHaveLength(1);
      expect(logger.warn).toHaveBeenCalledWith("Subscription checkout refused: Stripe not configured", {
        planSlug: "basic",
        termsAcceptanceId: "terms-acceptance-1",
      });
    });

    it("odmowy po zapisie zgody (cena nieustawiona na hostingu, zła cena, poprzednia subskrypcja otwarta): id wpisu zgody w każdym logu", async () => {
      vi.stubEnv("K_SERVICE", "myhelper");
      expect((await POST(checkoutRequest("basic"))).status).toBe(503);
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: Stripe price not configured on hosting",
        expect.objectContaining({ termsAcceptanceId: "terms-acceptance-1" }),
      );

      vi.stubEnv("STRIPE_PRICE_BASIC", "price_test_basic");
      mockPricesRetrieve.mockResolvedValue(stripePrice("price_test_basic", 4900));
      selectQueue.push([PLAN_BASIC], []);
      expect((await POST(checkoutRequest("basic"))).status).toBe(503);
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: Stripe price does not match plan",
        expect.objectContaining({ termsAcceptanceId: "terms-acceptance-1" }),
      );

      mockPricesRetrieve.mockRejectedValue(new Error("connection reset"));
      selectQueue.push([PLAN_BASIC], []);
      expect((await POST(checkoutRequest("basic"))).status).toBe(503);
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: Stripe price read failed",
        expect.objectContaining({ termsAcceptanceId: "terms-acceptance-1" }),
      );

      vi.stubEnv("K_SERVICE", "");
      vi.stubEnv("STRIPE_PRICE_BASIC", "");
      const oldRow = {
        subscription: subscriptionRow({
          status: "canceled",
          stripeSubscriptionId: "sub_1Real",
          currentPeriodEnd: new Date("2020-01-01T00:00:00.000Z"),
          createdAt: new Date("2019-12-01T00:00:00.000Z"),
        }),
        plan: PLAN_BASIC,
      };
      selectQueue.push([PLAN_BASIC], []);
      accessQueue.push([oldRow]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "active", cancel_at_period_end: true });
      expect((await POST(checkoutRequest("basic"))).status).toBe(409);
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: previous Stripe subscription still live, manual handling",
        expect.objectContaining({ termsAcceptanceId: "terms-acceptance-1" }),
      );

      mockSubscriptionsRetrieve.mockRejectedValue(new Error("connection reset"));
      selectQueue.push([PLAN_BASIC], []);
      accessQueue.push([oldRow]);
      expect((await POST(checkoutRequest("basic"))).status).toBe(503);
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: Stripe subscription read failed",
        expect.objectContaining({ termsAcceptanceId: "terms-acceptance-1" }),
      );
      // Same identyfikatory: bez e-maila i konta z sesji.
      const logged = JSON.stringify([vi.mocked(logger.error).mock.calls, vi.mocked(logger.warn).mock.calls]);
      expect(logged).not.toContain("wlasciciel@example.com");
      expect(logged).not.toContain("user-1");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("konto pracownika albo recepcji (nie właściciel): salon tylko z własności, 404 bez odczytów, zgody i Stripe", async () => {
      // getUserSalonId zwraca wyłącznie salon, którego właścicielem jest konto z sesji.
      mockGetUserSalonId.mockResolvedValue(null);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(404);
      expect(mockForSalon).not.toHaveBeenCalled();
      expectNoConsentNoStripe();
    });

    it("401 bez sesji: bez zgody i Stripe", async () => {
      const { NextResponse } = await import("next/server");
      mockRequireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
      mockIsAuthError.mockReturnValue(true);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(401);
      expectNoConsentNoStripe();
    });

    it("dokumenty nieopublikowane: 503 TERMS_UNAVAILABLE, bez odczytów, zgody i Stripe", async () => {
      legalDocs.published = false;
      try {
        const res = await POST(checkoutRequest("basic"));

        expect(res.status).toBe(503);
        expect((await res.json()).code).toBe("TERMS_UNAVAILABLE");
        expect(mockRaw).not.toHaveBeenCalled();
        expectNoConsentNoStripe();
      } finally {
        legalDocs.published = true;
      }
    });
  });
  // Salon w trybie tylko do odczytu (okres próbny po terminie, zaległa płatność
  // po okresie łaski) może kupić plan: trasa zakupu nie woła
  // requireWritableSalon, więc tryb tylko do odczytu nie blokuje wyjścia z niego.
  describe("(n) zakup z trybu tylko do odczytu", () => {
    const NOW = new Date("2026-11-19T10:00:00.000Z");
    const DAY = 86_400_000;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      mockGetStripe.mockReturnValue(stripeClient());
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("okres próbny po terminie (expired, tylko do odczytu): 200, sesja Checkout i wpis zgody", async () => {
      const trialEndsAt = new Date(NOW.getTime() - DAY);
      const createdAt = new Date(NOW.getTime() - 15 * DAY);
      // Warunek wstępny: ten sam stan dostępu liczą bramki zapisu panelu.
      expect(
        resolveSalonAccess(
          [{ status: "trialing", planSlug: "basic", trialEndsAt, currentPeriodStart: null, currentPeriodEnd: null, createdAt, pilotEndsAt: null }],
          NOW,
        ),
      ).toMatchObject({ state: "expired", mode: "read_only" });
      const trialRow = subscriptionRow({
        status: "trialing",
        stripeSubscriptionId: null,
        stripeCustomerId: null,
        trialEndsAt,
        createdAt,
      });
      selectQueue.push([PLAN_BASIC], [trialRow]);
      accessQueue.push([{ subscription: trialRow, plan: PLAN_BASIC }]);

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body).toEqual({ success: true, url: "https://checkout.stripe.com/c/pay/cs_test_1" });
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(consent.inserts).toHaveLength(1);
      expectNoWrites();
    });

    it("zaległa płatność po okresie łaski (past_due, tylko do odczytu), subskrypcja w Stripe canceled: 200", async () => {
      const currentPeriodEnd = new Date(NOW.getTime() - 8 * DAY);
      const createdAt = new Date("2026-09-01T10:00:00.000Z");
      expect(
        resolveSalonAccess(
          [{ status: "past_due", planSlug: "basic", trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd, createdAt, pilotEndsAt: null }],
          NOW,
        ),
      ).toMatchObject({ state: "past_due", mode: "read_only" });
      // Bieżących wierszy (trialing/active) brak.
      selectQueue.push([PLAN_BASIC], []);
      accessQueue.push([
        {
          subscription: subscriptionRow({
            status: "past_due",
            stripeSubscriptionId: "sub_1Real",
            stripeCustomerId: "cus_1Real",
            currentPeriodEnd,
            createdAt,
          }),
          plan: PLAN_BASIC,
        },
      ]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Real", status: "canceled", cancel_at_period_end: false });

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockSubscriptionsRetrieve).toHaveBeenCalledTimes(1);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expectNoWrites();
    });
  });

  // Ryzyko z recenzji #845: salon otwiera Checkout jednego planu, wraca i otwiera
  // drugi; opłacone obie dałyby drugą subskrypcję w Stripe. Nowa sesja zakupu
  // powstaje dopiero po wygaszeniu otwartych sesji zakupu planu tego salonu,
  // pod blokadą zakupu salonu (dwa równoczesne żądania nie zostawią dwóch sesji).
  describe("(o) jedna otwarta sesja zakupu planu na salon", () => {
    function openSession(id: string, overrides: Record<string, unknown> = {}) {
      return {
        id,
        object: "checkout.session",
        status: "open",
        mode: "subscription",
        metadata: { salonId: "salon-1", planId: PLAN_BASIC.id, planSlug: "basic" },
        ...overrides,
      };
    }

    function purchaseFromTrial(bought = PLAN_PRO) {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([bought], [subscriptionRow({ status: "trialing", stripeSubscriptionId: null })]);
    }

    it("poprzednia otwarta sesja salonu (Basic) jest wygaszana przed utworzeniem nowej (Pro)", async () => {
      purchaseFromTrial();
      mockSessionsList.mockResolvedValue({ object: "list", data: [openSession("cs_old_basic")], has_more: false });
      mockSessionsExpire.mockResolvedValue(openSession("cs_old_basic", { status: "expired" }));

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockSessionsList).toHaveBeenCalledWith(
        expect.objectContaining({ status: "open" }),
        expect.objectContaining({ timeout: expect.any(Number) }),
      );
      expect(mockSessionsExpire).toHaveBeenCalledTimes(1);
      expect(mockSessionsExpire.mock.calls[0]![0]).toBe("cs_old_basic");
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(mockSessionsExpire.mock.invocationCallOrder[0]!).toBeLessThan(
        mockSessionsCreate.mock.invocationCallOrder[0]!,
      );
      expectNoWrites();
    });

    it("wygasza tylko sesje zakupu planu tego salonu: nie cudzego salonu, nie zadatku, nie zamkniętej", async () => {
      purchaseFromTrial();
      mockSessionsList.mockResolvedValue({
        object: "list",
        data: [
          openSession("cs_other_salon", { metadata: { salonId: "salon-2", planId: PLAN_BASIC.id } }),
          openSession("cs_deposit", { mode: "payment", metadata: { kind: "deposit", salonId: "salon-1" } }),
          openSession("cs_no_metadata", { metadata: null }),
          openSession("cs_already_complete", { status: "complete" }),
          openSession("cs_mine"),
        ],
        has_more: false,
      });
      mockSessionsExpire.mockResolvedValue(openSession("cs_mine", { status: "expired" }));

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockSessionsExpire.mock.calls.map((c) => c[0])).toEqual(["cs_mine"]);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
    });

    it("lista otwartych sesji na kilku stronach: czyta kolejne strony (starting_after) i wygasza sesję z drugiej", async () => {
      purchaseFromTrial();
      mockSessionsList
        .mockResolvedValueOnce({
          object: "list",
          data: [openSession("cs_other_1", { metadata: { salonId: "salon-2" } })],
          has_more: true,
        })
        .mockResolvedValueOnce({ object: "list", data: [openSession("cs_mine_page_2")], has_more: false });
      mockSessionsExpire.mockResolvedValue(openSession("cs_mine_page_2", { status: "expired" }));

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockSessionsList).toHaveBeenCalledTimes(2);
      expect(mockSessionsList.mock.calls[1]![0]).toEqual(expect.objectContaining({ starting_after: "cs_other_1" }));
      expect(mockSessionsExpire.mock.calls.map((c) => c[0])).toEqual(["cs_mine_page_2"]);
    });

    it("brak otwartych sesji: bez wygaszania, nowa sesja (200)", async () => {
      purchaseFromTrial();

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockSessionsList).toHaveBeenCalledTimes(1);
      expect(mockSessionsExpire).not.toHaveBeenCalled();
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
    });

    it("błąd wygaszania poprzedniej sesji: 503, nowej sesji nie ma, „Nic nie zostało pobrane”, log z samymi id", async () => {
      purchaseFromTrial();
      mockSessionsList.mockResolvedValue({ object: "list", data: [openSession("cs_old_basic")], has_more: false });
      mockSessionsExpire.mockRejectedValue(
        Object.assign(new Error("Stripe API unavailable"), { type: "StripeConnectionError" }),
      );

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.success).toBe(false);
      expect(body.code).toBe("PREVIOUS_CHECKOUT_NOT_EXPIRED");
      expect(body.error).toContain("Nic nie zostało pobrane");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining("previous checkout session not expired"),
        expect.objectContaining({ sessionId: "cs_old_basic", planSlug: "pro", termsAcceptanceId: "terms-acceptance-1" }),
      );
      expectNoWrites();
    });

    it("błąd odczytu otwartych sesji: 503, nowej sesji nie ma", async () => {
      purchaseFromTrial();
      mockSessionsList.mockRejectedValue(new Error("Stripe API unavailable"));

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe("PREVIOUS_CHECKOUT_NOT_EXPIRED");
      expect(body.error).toContain("Nic nie zostało pobrane");
      expect(mockSessionsExpire).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("odczyt, wygaszenie i utworzenie sesji pod blokadą zakupu salonu (przestrzeń checkout, klucz = salon z sesji)", async () => {
      purchaseFromTrial();

      await POST(checkoutRequest("pro"));

      const rendered = checkoutLock.queries.map((q) => new PgDialect().sqlToQuery(q as SQL));
      expect(rendered.some((r) => r.sql.includes("lock_timeout"))).toBe(true);
      const lock = rendered.find((r) => r.sql.includes("pg_advisory_xact_lock"));
      expect(lock?.sql).toContain(String(SUBSCRIPTION_LOCK_NAMESPACE.checkout));
      expect(lock?.params).toEqual(["salon-1"]);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
    });

    it("blokada zakupu zajęta (drugie równoczesne żądanie, lock_timeout 55P03): 503, bez odczytu sesji i bez nowej sesji", async () => {
      purchaseFromTrial();
      checkoutLock.failure = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe("CHECKOUT_IN_PROGRESS");
      expect(body.error).toContain("Nic nie zostało pobrane");
      expect(mockSessionsList).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });

    it("odmowa przed Stripe (ten sam plan aktywny, 409) nie wygasza otwartych sesji", async () => {
      mockGetStripe.mockReturnValue(stripeClient());
      selectQueue.push([PLAN_BASIC], [subscriptionRow()]);
      mockSessionsList.mockResolvedValue({ object: "list", data: [openSession("cs_old_basic")], has_more: false });

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(409);
      expect(mockSessionsList).not.toHaveBeenCalled();
      expect(mockSessionsExpire).not.toHaveBeenCalled();
    });

    describe("łączny limit czasu sekcji pod blokadą i zawężona lista", () => {
      // Zegar trasy (Date.now) przesuwany przez atrapy Stripe: `clock.advance(ms)` = wolna odpowiedź.
      const START_MS = Date.UTC(2026, 10, 19, 10, 0, 0);
      let nowMs = START_MS;
      const clock = { advance: (ms: number) => { nowMs += ms; } };

      beforeEach(() => {
        nowMs = START_MS;
        vi.spyOn(Date, "now").mockImplementation(() => nowMs);
      });

      afterEach(() => {
        vi.mocked(Date.now).mockRestore();
      });

      it("lista otwartych sesji tylko z created.gte = teraz − (czas życia sesji 2100 s + 60 s)", async () => {
        purchaseFromTrial();

        const res = await POST(checkoutRequest("pro"));

        expect(res.status).toBe(200);
        expect(mockSessionsList).toHaveBeenCalledWith(
          expect.objectContaining({ status: "open", created: { gte: Math.floor(START_MS / 1000) - 2160 } }),
          expect.anything(),
        );
      });

      it("wywołania Stripe pod blokadą: limit nie dłuższy niż pozostały budżet 20 s i bez ponowień SDK", async () => {
        purchaseFromTrial();
        mockSessionsList.mockImplementation(async () => {
          clock.advance(15_000);
          return { object: "list", data: [], has_more: false };
        });

        const res = await POST(checkoutRequest("pro"));

        expect(res.status).toBe(200);
        expect(mockSessionsList.mock.calls[0]![1]).toEqual({ timeout: 8_000, maxNetworkRetries: 0 });
        expect(mockSessionsCreate.mock.calls[0]![1]).toEqual({ timeout: 5_000, maxNetworkRetries: 0 });
      });

      it("budżet 20 s wyczerpany przy odczycie stron: 503 CHECKOUT_TIMEOUT, bez kolejnej strony, wygaszania i nowej sesji", async () => {
        purchaseFromTrial();
        mockSessionsList.mockImplementation(async () => {
          clock.advance(21_000);
          return { object: "list", data: [openSession("cs_other", { metadata: { salonId: "salon-2" } })], has_more: true };
        });

        const res = await POST(checkoutRequest("pro"));
        const body = await res.json();

        expect(res.status).toBe(503);
        expect(body.code).toBe("CHECKOUT_TIMEOUT");
        expect(body.error).toContain("Nic nie zostało pobrane");
        expect(mockSessionsList).toHaveBeenCalledTimes(1);
        expect(mockSessionsExpire).not.toHaveBeenCalled();
        expect(mockSessionsCreate).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith(
          expect.stringContaining("time budget"),
          expect.objectContaining({ planSlug: "pro", termsAcceptanceId: "terms-acceptance-1" }),
        );
        expectNoWrites();
      });

      it("budżet wyczerpany po wygaszeniu poprzedniej sesji: 503 CHECKOUT_TIMEOUT, sessions.create niewołane", async () => {
        purchaseFromTrial();
        mockSessionsList.mockResolvedValue({ object: "list", data: [openSession("cs_old_basic")], has_more: false });
        mockSessionsExpire.mockImplementation(async () => {
          clock.advance(20_000);
          return openSession("cs_old_basic", { status: "expired" });
        });

        const res = await POST(checkoutRequest("pro"));
        const body = await res.json();

        expect(res.status).toBe(503);
        expect(body.code).toBe("CHECKOUT_TIMEOUT");
        expect(mockSessionsExpire).toHaveBeenCalledTimes(1);
        expect(mockSessionsCreate).not.toHaveBeenCalled();
      });
    });
  });

  // Zakup Pro działa jak zakup Basic: ta sama trasa, cena STRIPE_PRICE_PRO na
  // hostingu (jak na produkcji), niezależnie od wyłącznika AI_IN_PLAN. Trasa
  // zakupu nie czyta AI_IN_PLAN; strażnik importu jest w
  // __tests__/lint/subscription-purchase-ai-flag-guard.test.ts.
  describe("zakup Pro jak Basic: cena STRIPE_PRICE_PRO, niezależnie od AI_IN_PLAN", () => {
    const DAY_MS = 86_400_000;
    const PRO_PRICE_ID = "price_live_pro";
    const BASIC_PRICE_ID = "price_live_basic";
    /** Plan Pro z ceną z katalogu (79 zł netto). */
    const PLAN_PRO_ON_SALE = { ...PLAN_PRO, priceMonthly: PLANS.pro.priceMonthly.toFixed(2) };

    beforeEach(() => {
      vi.stubEnv("VERCEL", "1");
      vi.stubEnv("STRIPE_PRICE_BASIC", BASIC_PRICE_ID);
      vi.stubEnv("STRIPE_PRICE_PRO", PRO_PRICE_ID);
      mockGetStripe.mockReturnValue(stripeClient());
      mockPricesRetrieve.mockImplementation(async (id: string) => {
        if (id === PRO_PRICE_ID) return stripePrice(id, PLANS.pro.priceMonthlyGrossGrosze);
        if (id === BASIC_PRICE_ID) return stripePrice(id, PLANS.basic.priceMonthlyGrossGrosze);
        throw new Error(`unexpected prices.retrieve ${id}`);
      });
    });

    const SALON_STATES: Array<[name: string, arrange: () => void]> = [
      [
        "okres próbny z rejestracji (wiersz Basic, bez subskrypcji Stripe)",
        () => {
          const trial = subscriptionRow({
            status: "trialing",
            stripeSubscriptionId: null,
            stripeCustomerId: null,
            planId: PLAN_BASIC.id,
            trialEndsAt: new Date(Date.now() + 7 * DAY_MS),
          });
          selectQueue.push([PLAN_PRO_ON_SALE], [trial]);
          accessQueue.push([{ subscription: { ...trial, createdAt: new Date(Date.now() - 7 * DAY_MS) }, plan: PLAN_BASIC }]);
        },
      ],
      [
        "salon bez subskrypcji",
        () => {
          selectQueue.push([PLAN_PRO_ON_SALE], []);
          accessQueue.push([]);
        },
      ],
      [
        "po anulowaniu (okres zakończony, subskrypcja w Stripe canceled)",
        () => {
          const ended = subscriptionRow({
            status: "canceled",
            stripeSubscriptionId: "sub_old",
            stripeCustomerId: "cus_old",
            planId: PLAN_BASIC.id,
            currentPeriodStart: new Date(Date.now() - 60 * DAY_MS),
            currentPeriodEnd: new Date(Date.now() - 30 * DAY_MS),
            canceledAt: new Date(Date.now() - 45 * DAY_MS),
          });
          selectQueue.push([PLAN_PRO_ON_SALE], [ended]);
          accessQueue.push([{ subscription: { ...ended, createdAt: new Date(Date.now() - 90 * DAY_MS) }, plan: PLAN_BASIC }]);
          mockSubscriptionsRetrieve.mockResolvedValue({
            id: "sub_old",
            object: "subscription",
            status: "canceled",
            cancel_at_period_end: false,
          });
        },
      ],
    ];

    const AI_FLAG: Array<[name: string, value: string | undefined]> = [
      ['AI_IN_PLAN="on"', "on"],
      ["AI_IN_PLAN nieustawione", undefined],
    ];

    const CASES = SALON_STATES.flatMap(([state, arrange]) =>
      AI_FLAG.map(([flag, value]) => [state, flag, arrange, value] as const),
    );

    it.each(CASES)("%s, %s: 200, sesja Checkout z ceną STRIPE_PRICE_PRO i planem Pro", async (_state, _flag, arrange, aiFlag) => {
      vi.stubEnv("AI_IN_PLAN", aiFlag);
      expect(process.env.AI_IN_PLAN).toBe(aiFlag);
      arrange();

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.url).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
      expect(mockPricesRetrieve).toHaveBeenCalledWith(PRO_PRICE_ID);
      expect(mockPricesRetrieve).not.toHaveBeenCalledWith(BASIC_PRICE_ID);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      const params = mockSessionsCreate.mock.calls[0]![0];
      expect(params.mode).toBe("subscription");
      expect(params.line_items).toEqual([{ price: PRO_PRICE_ID, quantity: 1 }]);
      expect(params.metadata).toEqual(expect.objectContaining({ planId: PLAN_PRO.id, planSlug: "pro" }));
      expectNoWrites();
    });

    it.each(AI_FLAG)("%s: zakup Basic przechodzi tą samą ścieżką z ceną STRIPE_PRICE_BASIC (punkt odniesienia)", async (_flag, aiFlag) => {
      vi.stubEnv("AI_IN_PLAN", aiFlag);
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate.mock.calls[0]![0].line_items).toEqual([{ price: BASIC_PRICE_ID, quantity: 1 }]);
    });

    it("na hostingu bez STRIPE_PRICE_PRO zakup Pro dostaje 503 STRIPE_PRICE_NOT_CONFIGURED, nie 409", async () => {
      vi.stubEnv("AI_IN_PLAN", "on");
      vi.stubEnv("STRIPE_PRICE_PRO", "");
      selectQueue.push([PLAN_PRO_ON_SALE], []);

      const res = await POST(checkoutRequest("pro"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe("STRIPE_PRICE_NOT_CONFIGURED");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });
  });

  describe("limit osób przy zakupie Basic (przełącznik planów włączony)", () => {
    beforeEach(() => {
      tiers.enforced = true;
      mockGetStripe.mockReturnValue(stripeClient());
    });

    it("basic przy 3 osobach przyjmujących klientów → 409 EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN przed Stripe i przed zapisem zgody", async () => {
      staffCount.value = 3;
      selectQueue.push([PLAN_BASIC], [subscriptionRow({ status: "trialing", stripeSubscriptionId: null })]);

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body).toEqual({
        success: false,
        code: "EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN",
        staff: 3,
        limit: 2,
        error:
          "Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich teraz 3. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach. Nic nie zostało pobrane.",
      });
      expect(mockPricesRetrieve).not.toHaveBeenCalled();
      expect(mockSessionsList).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(consent.inserts).toEqual([]);
      expect(consent.events).toEqual(["staff-count"]);
      expectNoWrites();
    });

    it("basic przy 2 osobach → sesja Checkout (200); liczenie przed zapisem zgody", async () => {
      staffCount.value = 2;
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(consent.events.slice(0, 3)).toEqual(["staff-count", "dpa-read", "consent-insert"]);
    });

    it("pro przy 3 osobach → sesja Checkout (200), bez liczenia osób", async () => {
      staffCount.value = 3;
      selectQueue.push([PLAN_PRO], []);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      expect(staffCount.reads).toBe(0);
    });

    it("przełącznik wyłączony: basic przy 3 osobach → sesja Checkout (200), bez liczenia osób", async () => {
      tiers.enforced = false;
      staffCount.value = 3;
      selectQueue.push([PLAN_BASIC], []);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(staffCount.reads).toBe(0);
    });
  });
  // Kupon pilotażowy 50% na pierwsze 6 opłat (pilotaż P2). Prawo do rabatu
  // liczy `pilotDiscountFor` z wierszy odczytu zakupu (ten sam odczyt co
  // purchaseBlock), z surowego pilot_ends_at — nie z SalonAccess.pilot.
  // Rabat dodaje wyłącznie serwer (`discounts`), nigdy pole kodu w Stripe.
  describe("(p) rabat pilotażowy", () => {
    // Koniec pilotażu: ostatnia milisekunda 10.02.2027 w Warszawie (23:00 UTC).
    const PILOT_END = new Date("2027-02-10T22:59:59.999Z");
    const SET_AT = new Date("2026-12-10T09:00:00.000Z");
    const CREATED_AT = new Date("2026-12-01T09:00:00.000Z");
    const PILOT = { pilotEndsAt: PILOT_END, pilotSetAt: SET_AT, pilotSetBy: "admin-1", pilotAcceptedOn: "2026-12-09" };
    const VALID_COUPON = {
      id: "pilot-50-6m",
      object: "coupon",
      valid: true,
      percent_off: 50,
      amount_off: null,
      duration: "repeating",
      duration_in_months: 6,
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      mockGetStripe.mockReturnValue(stripeClient());
      mockCouponsRetrieve.mockReset().mockResolvedValue(VALID_COUPON);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Wiersz okresu próbnego salonu (nasz trial, bez Stripe) w odczycie wierszy bieżących i wszystkich wierszy. */
    function trialPurchase(bought: typeof PLAN_BASIC, overrides: Record<string, unknown> = {}, extraRows: unknown[] = []) {
      const trialRow = subscriptionRow({
        status: "trialing",
        stripeSubscriptionId: null,
        stripeCustomerId: null,
        trialEndsAt: PILOT_END,
        createdAt: CREATED_AT,
        ...overrides,
      });
      const current = trialRow.status === "trialing" || trialRow.status === "active" ? [trialRow] : [];
      selectQueue.push([bought], current);
      accessQueue.push([{ subscription: trialRow, plan: PLAN_BASIC }, ...extraRows]);
    }

    function createParams() {
      expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
      return mockSessionsCreate.mock.calls[0]![0] as Record<string, unknown> & { metadata: Record<string, string> };
    }

    it.each([
      ["Basic", PLAN_BASIC],
      ["Pro", PLAN_PRO],
    ])("pilotaż trwa, zakup %s: sesja z kuponem pilot-50-6m, bez pola kodu, metadata pilotDiscount", async (_n, plan) => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(plan, PILOT);

      const res = await POST(checkoutRequest(plan.slug));

      expect(res.status).toBe(200);
      const params = createParams();
      expect(params.discounts).toEqual([{ coupon: "pilot-50-6m" }]);
      expect(params).not.toHaveProperty("allow_promotion_codes");
      expect(params.metadata.pilotDiscount).toBe("1");
      expect(mockCouponsRetrieve).toHaveBeenCalledTimes(1);
      expect(mockCouponsRetrieve.mock.calls[0]![0]).toBe("pilot-50-6m");
      expectNoWrites();
    });

    it("salon bez pilotażu: sesja bez discounts i bez pola kodu, kupon nieczytany", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC);

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      const params = createParams();
      expect(params).not.toHaveProperty("discounts");
      expect(params).not.toHaveProperty("allow_promotion_codes");
      expect(params.metadata).not.toHaveProperty("pilotDiscount");
      expect(mockCouponsRetrieve).not.toHaveBeenCalled();
    });

    it("salon bez pilotażu wysyła coupon/discounts w body: sesja bez rabatu (rabat tylko z serwera)", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC);

      const res = await POST(
        rawCheckoutRequest({
          planSlug: "basic",
          acceptedTermsVersion: TERMS_VERSION,
          coupon: "pilot-50-6m",
          discounts: [{ coupon: "pilot-50-6m" }],
          allow_promotion_codes: true,
        }),
      );

      expect(res.status).toBe(200);
      const params = createParams();
      expect(params).not.toHaveProperty("discounts");
      expect(params).not.toHaveProperty("allow_promotion_codes");
      expect(mockCouponsRetrieve).not.toHaveBeenCalled();
    });

    it("30. dzień po końcu pilotażu (okres próbny wygasł, tylko odczyt): rabat", async () => {
      // 12.03.2027, 21:00 w Warszawie — ostatni dzień okna.
      vi.setSystemTime(new Date("2027-03-12T20:00:00.000Z"));
      trialPurchase(PLAN_PRO, PILOT);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(createParams().discounts).toEqual([{ coupon: "pilot-50-6m" }]);
    });

    it("31. dzień po końcu pilotażu: pełna cena, kupon nieczytany", async () => {
      // 13.03.2027, 01:00 w Warszawie — pierwszy dzień po oknie.
      vi.setSystemTime(new Date("2027-03-13T00:00:00.000Z"));
      trialPurchase(PLAN_PRO, PILOT);

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(200);
      expect(createParams()).not.toHaveProperty("discounts");
      expect(mockCouponsRetrieve).not.toHaveBeenCalled();
    });

    it("pilotaż wyłączony wcześniej: okno 30 dni od chwili wyłączenia, nie od planowanego końca", async () => {
      const disabledAt = new Date("2027-01-05T12:00:00.000Z");
      // 06.02 jest po 30 dniach od wyłączenia (do 04.02), ale przed planowanym końcem 10.02.
      vi.setSystemTime(new Date("2027-02-06T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC, { ...PILOT, pilotEndsAt: disabledAt });

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(createParams()).not.toHaveProperty("discounts");
    });

    it("drugi zakup (wcześniejsza opłacona subskrypcja Stripe salonu, zakończona): pełna cena", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      const paidBefore = subscriptionRow({
        id: "sub-old",
        status: "canceled",
        stripeSubscriptionId: "sub_1Paid",
        currentPeriodEnd: new Date("2026-12-20T10:00:00.000Z"),
        createdAt: new Date("2026-11-01T10:00:00.000Z"),
      });
      trialPurchase(PLAN_BASIC, PILOT, [{ subscription: paidBefore, plan: PLAN_BASIC }]);
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Paid", status: "canceled", cancel_at_period_end: false });

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(createParams()).not.toHaveProperty("discounts");
      expect(mockCouponsRetrieve).not.toHaveBeenCalled();
    });

    it("zakup po zwrocie: wiersz pilotażu z prawdziwym Stripe, anulowany (oznaczenie zostaje) → pełna cena", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC, {
        ...PILOT,
        status: "canceled",
        stripeSubscriptionId: "sub_1Refunded",
        currentPeriodEnd: new Date("2027-01-10T10:00:00.000Z"),
      });
      mockSubscriptionsRetrieve.mockResolvedValue({ id: "sub_1Refunded", status: "canceled", cancel_at_period_end: false });

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(200);
      expect(createParams()).not.toHaveProperty("discounts");
      expect(mockCouponsRetrieve).not.toHaveBeenCalled();
    });

    it("kupon nie istnieje w Stripe (resource_missing): 503 PILOT_DISCOUNT_UNAVAILABLE, bez sesji, log pól", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC, PILOT);
      mockCouponsRetrieve.mockRejectedValue(Object.assign(new Error("No such coupon"), { code: "resource_missing" }));

      const res = await POST(checkoutRequest("basic"));
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe("PILOT_DISCOUNT_UNAVAILABLE");
      expect(body.error).toContain("Nic nie zostało pobrane");
      expect(body.error).toContain(SUPPORT_CONTACT);
      expect(mockSessionsList).not.toHaveBeenCalled();
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: pilot coupon does not match pilot terms",
        expect.objectContaining({ couponId: "pilot-50-6m", reasons: ["missing"] }),
      );
    });

    it.each([
      ["nieważny", { valid: false }, ["invalid"]],
      ["40%", { percent_off: 40 }, ["percent"]],
      ["kwotowy", { percent_off: null, amount_off: 2450 }, ["percent", "amount"]],
      ["na zawsze", { duration: "forever", duration_in_months: null }, ["duration"]],
      ["3 miesiące", { duration_in_months: 3 }, ["duration"]],
      ["zawężony do produktów", { applies_to: { products: ["prod_x"] } }, ["applies_to"]],
    ])("kupon niezgodny (%s): 503 PILOT_DISCOUNT_UNAVAILABLE, bez sesji — nigdy pełna cena po cichu", async (_n, overrides, reasons) => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_PRO, PILOT);
      mockCouponsRetrieve.mockResolvedValue({ ...VALID_COUPON, ...overrides });

      const res = await POST(checkoutRequest("pro"));

      expect(res.status).toBe(503);
      expect((await res.json()).code).toBe("PILOT_DISCOUNT_UNAVAILABLE");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        "Subscription checkout refused: pilot coupon does not match pilot terms",
        expect.objectContaining({ reasons }),
      );
    });

    it("kupon czytany z rozwinięciem applies_to (zawężenie do produktów jest widoczne tylko tak)", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC, PILOT);

      await POST(checkoutRequest("basic"));

      expect(mockCouponsRetrieve.mock.calls[0]![1]).toEqual({ expand: ["applies_to"] });
    });

    it("inny błąd odczytu kuponu: 503 STRIPE_UNAVAILABLE, bez sesji", async () => {
      vi.setSystemTime(new Date("2027-01-20T10:00:00.000Z"));
      trialPurchase(PLAN_BASIC, PILOT);
      mockCouponsRetrieve.mockRejectedValue(new Error("connection reset"));

      const res = await POST(checkoutRequest("basic"));

      expect(res.status).toBe(503);
      expect((await res.json()).code).toBe("STRIPE_UNAVAILABLE");
      expect(mockSessionsCreate).not.toHaveBeenCalled();
    });
  });
});
