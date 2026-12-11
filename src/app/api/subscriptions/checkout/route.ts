import { NextResponse } from "next/server";
import { eq, and, inArray, desc } from "drizzle-orm";
import type Stripe from "stripe";
import { validateBody, subscriptionCheckoutSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { BILLING_DATA_MISSING_CODE, billingDataMessage, missingBillingFields } from "@/lib/billing-data";
import { isPlanPurchaseOpen, PURCHASE_CLOSED_CODE, PURCHASE_CLOSED_MESSAGE } from "@/lib/features";
import { getUserSalonId } from "@/lib/get-user-salon";
import { hostingPlatform } from "@/lib/hosting";
import { recordLegalAcceptances, requiredLegalVersions } from "@/lib/legal/acceptance";
import {
  DPA_ACCEPTANCE_REQUIRED_CODE,
  DPA_ACCEPTANCE_REQUIRED_MESSAGE,
  DPA_VERSION_MISMATCH_MESSAGE,
  TERMS_VERSION_MISMATCH_CODE,
  TERMS_VERSION_MISMATCH_MESSAGE,
} from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { logger } from "@/lib/logger";
import { grossGrosze } from "@/lib/plan-price";
import { strictRateLimit, getClientIp } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { legalAcceptances, subscriptionPlans, salonSubscriptions, salons } from "@/lib/schema";
import { employeeLimitExceededForPlanResponse, planEmployeeLimit, staffOverPlanLimit } from "@/lib/server/plan-gate";
// Salon wyłącznie z sesji: wszystkie odczyty przez forSalon (rola aplikacji, RLS salonu), wiersze salonu z jawnym eq(salonId); plan z tabeli bez salonu (rola aplikacji ma na niej SELECT)
import { forSalon } from "@/lib/server/repository";
import { getStripe } from "@/lib/stripe";
import { PILOT_COUPON_ID, PILOT_DISCOUNT_UNAVAILABLE_CODE, pilotCouponMismatches } from "@/lib/stripe-pilot-coupon";
import { stripePriceIdForPlan } from "@/lib/stripe-plan-price";
import {
  isSubscriptionLockFailure,
  retrieveStripeSubscriptionLocked,
  STRIPE_LOCKED_READ_OPTIONS,
  withSalonCheckoutLock,
} from "@/lib/subscription-locks";
import {
  CURRENT_LOCAL_STATUSES,
  hasRealStripeSubscription,
  isCurrentLocalStatus,
  isCurrentPaidStripeRow,
  pilotDiscountFor,
  purchaseBlock,
  toSalonPurchaseAccessRow,
} from "@/lib/subscription-predicates";
import { isStripeSubscriptionEnded } from "@/lib/subscription-sync";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const warsawDate = new Intl.DateTimeFormat("pl-PL", {
  timeZone: "Europe/Warsaw",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

// Czas życia sesji Checkout (`expires_at`, sekundy). Stripe przyjmuje od
// 30 minut do 24 godzin od utworzenia sesji; 5 minut ponad dolną granicę to
// zapas na opóźnienie żądania i różnicę zegarów.
const CHECKOUT_SESSION_TTL_SECONDS = 35 * 60;

// Odczyt otwartych sesji Checkout konta Stripe stronami (100 = maksimum API).
// Sesje żyją najwyżej 35 minut (zadatki: krócej albo wyłączone), więc otwartych
// jest kilka, nie tysiące. Więcej niż 10 stron = coś nienormalnego: odmowa
// zamiast niepełnego przeszukania (nowa sesja obok niewygaszonej starej).
const OPEN_SESSIONS_PAGE_SIZE = 100;
const OPEN_SESSIONS_MAX_PAGES = 10;

// Lista otwartych sesji tylko z okna, w którym sesja zakupu może być jeszcze
// otwarta: czas życia sesji + minuta zapasu na różnicę zegarów. Starsze
// otwarte sesje (np. zadatki z dłuższym czasem życia) nie zajmują stron.
const OPEN_SESSIONS_CREATED_WINDOW_SECONDS = CHECKOUT_SESSION_TTL_SECONDS + 60;

// Łączny budżet czasu wywołań Stripe pod blokadą zakupu (lista, wygaszenie,
// utworzenie). Sekcja trzyma połączenie z puli (`max: 5` na instancję), więc
// wolny Stripe nie może jej zająć na minuty. Każde wywołanie dostaje limit
// min(8 s, pozostały budżet) i bez ponowień SDK (domyślnie 2 — każde ponowienie
// to kolejny pełny limit, budżet przestałby obowiązywać). Budżet wyczerpany
// przed wywołaniem → 503 CHECKOUT_TIMEOUT, nowej sesji nie ma.
const CHECKOUT_LOCKED_SECTION_BUDGET_MS = 20_000;

/** Budżet sekcji pod blokadą zakupu wyczerpany przed kolejnym wywołaniem Stripe. */
class CheckoutTimeBudgetExceededError extends Error {
  constructor() {
    super("Checkout lock section time budget exceeded");
    this.name = "CheckoutTimeBudgetExceededError";
  }
}

interface LockedStripeCallOptions {
  timeout: number;
  maxNetworkRetries: 0;
}

/**
 * Budżet czasu liczony od chwili utworzenia. `nextCallOptions()` daje opcje
 * żądania Stripe z limitem nie dłuższym niż pozostały czas albo rzuca
 * `CheckoutTimeBudgetExceededError`, gdy czasu nie zostało.
 */
function startLockedSectionBudget(budgetMs: number) {
  const deadline = Date.now() + budgetMs;
  return {
    nextCallOptions(): LockedStripeCallOptions {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new CheckoutTimeBudgetExceededError();
      return { timeout: Math.min(STRIPE_LOCKED_READ_OPTIONS.timeout, remaining), maxNetworkRetries: 0 };
    },
  };
}

type LockedSectionBudget = ReturnType<typeof startLockedSectionBudget>;

type ExpireOpenSessionsOutcome =
  | { ok: true; expiredSessionIds: string[] }
  | { ok: false; sessionId: string | null; error: unknown };

/** Otwarta sesja zakupu planu (nie zadatku) tego salonu — metadata z tej trasy. */
function isOpenPlanPurchaseSessionOf(session: Stripe.Checkout.Session, salonId: string): boolean {
  return (
    session.status === "open" &&
    session.mode === "subscription" &&
    session.metadata?.kind !== "deposit" &&
    session.metadata?.salonId === salonId
  );
}

/**
 * Wygasza otwarte sesje zakupu planu salonu (`checkout.sessions.expire`), żeby
 * salon nie mógł opłacić dwóch sesji (np. Basic i Pro) i dostać drugiej
 * subskrypcji w Stripe. Sesji nie zapisujemy w bazie, a Checkout nie ma
 * klienta Stripe (`customer_email`), więc źródłem jest lista otwartych sesji
 * konta (`status: "open"`) z filtrem po `metadata.salonId`.
 * Pierwszy błąd odczytu albo wygaszenia przerywa: wynik `ok: false` i trasa
 * NIE tworzy nowej sesji (salon ponawia, nic nie zostało pobrane).
 */
async function expireOpenPlanCheckoutSessions(
  stripe: Stripe,
  salonId: string,
  budget: LockedSectionBudget,
): Promise<ExpireOpenSessionsOutcome> {
  const toExpire: string[] = [];
  const createdSince = Math.floor(Date.now() / 1000) - OPEN_SESSIONS_CREATED_WINDOW_SECONDS;
  try {
    let startingAfter: string | undefined;
    let pages = 0;
    let hasMore = true;
    while (hasMore) {
      if (pages >= OPEN_SESSIONS_MAX_PAGES) {
        throw new Error("Too many open Checkout sessions to scan");
      }
      const page = await stripe.checkout.sessions.list(
        {
          status: "open",
          created: { gte: createdSince },
          limit: OPEN_SESSIONS_PAGE_SIZE,
          ...(startingAfter ? { starting_after: startingAfter } : {}),
        },
        budget.nextCallOptions(),
      );
      pages += 1;
      for (const session of page.data) {
        if (isOpenPlanPurchaseSessionOf(session, salonId)) toExpire.push(session.id);
      }
      const last = page.data[page.data.length - 1];
      hasMore = page.has_more && last !== undefined;
      startingAfter = last?.id;
    }
  } catch (error) {
    return { ok: false, sessionId: null, error };
  }
  for (const sessionId of toExpire) {
    try {
      await stripe.checkout.sessions.expire(sessionId, {}, budget.nextCallOptions());
    } catch (error) {
      return { ok: false, sessionId, error };
    }
  }
  return { ok: true, expiredSessionIds: toExpire };
}

/**
 * Niezgodności ceny Stripe z planem: waluta PLN, cena cykliczna co 1 miesiąc,
 * aktywna, kwota = brutto planu w groszach. Pusta lista = cena zgodna.
 */
function stripePriceMismatches(price: Stripe.Price, expectedUnitAmount: number): string[] {
  const reasons: string[] = [];
  if (price.currency !== "pln") reasons.push("currency");
  if (price.type !== "recurring" || price.recurring?.interval !== "month" || price.recurring.interval_count !== 1) {
    reasons.push("interval");
  }
  if (!price.active) reasons.push("inactive");
  if (price.unit_amount !== expectedUnitAmount) reasons.push("amount");
  return reasons;
}

/** 503 przy cenie Stripe nieustawionej albo niezgodnej z planem: nic nie zostało pobrane. */
function priceUnavailableResponse(code: "STRIPE_PRICE_NOT_CONFIGURED" | "STRIPE_PRICE_MISMATCH") {
  return NextResponse.json(
    {
      success: false,
      code,
      error:
        "Zakup planu jest chwilowo niedostępny. Nic nie zostało pobrane — spróbuj ponownie później.",
    },
    { status: 503 },
  );
}

/**
 * 503 przy kuponie pilotażowym brakującym albo niezgodnym z warunkami: salon
 * pilotażowy nie dostanie sesji z pełną ceną wbrew porozumieniu.
 */
function pilotDiscountUnavailableResponse() {
  return NextResponse.json(
    {
      success: false,
      code: PILOT_DISCOUNT_UNAVAILABLE_CODE,
      error: `Zakup planu z rabatem pilotażowym jest chwilowo niedostępny. Nic nie zostało pobrane — spróbuj ponownie później albo napisz na ${SUPPORT_CONTACT}.`,
    },
    { status: 503 },
  );
}

function stripeUnavailableResponse() {
  return NextResponse.json(
    {
      success: false,
      code: "STRIPE_UNAVAILABLE",
      error:
        "Płatności online są chwilowo niedostępne. Plan nie został zmieniony — spróbuj ponownie później.",
    },
    { status: 503 },
  );
}

/**
 * POST /api/subscriptions/checkout
 *
 * Creates a Stripe Checkout Session for a subscription plan. The session's
 * `expires_at` is set to 35 minutes after the moment it is created.
 *
 * 409 PURCHASE_CLOSED: plan purchase is closed (`isPlanPurchaseOpen()` in
 * src/lib/features.ts). Checked after the session (401), the salon (404) and
 * the body (400), before the plan read, any Stripe call and any write — so a
 * closed purchase does not depend on whether a Stripe key is configured.
 * Anonymous callers get 401, not the purchase state.
 *
 * This endpoint NEVER writes a subscription or a payment. The subscription
 * is created/updated only by /api/subscriptions/confirm after Stripe reports
 * the Checkout Session as paid. Stripe not configured → 503 STRIPE_UNAVAILABLE;
 * error while building the line item or creating the Checkout Session → 502;
 * in every case nothing is granted.
 *
 * Price: the Stripe price ID of the purchased plan (STRIPE_PRICE_BASIC /
 * STRIPE_PRICE_PRO, trimmed). On hosting (`hostingPlatform()`: Vercel or
 * Cloud Run) without that ID → 503 STRIPE_PRICE_NOT_CONFIGURED, checked
 * right after the Stripe client and before any Stripe call. Off hosting
 * without that ID the price is created in the request: monthly, PLN,
 * `unit_amount` = gross amount in grosze (`grossGrosze` of the plan's net
 * `priceMonthly`).
 *
 * 503 STRIPE_PRICE_MISMATCH: the configured price read from Stripe
 * (`prices.retrieve`, a read, not a payment) is not PLN, not recurring every
 * 1 month, not active, or its `unit_amount` differs from `grossGrosze` of the
 * plan's net price; a price Stripe reports as missing counts as a mismatch,
 * any other read error → 503 STRIPE_UNAVAILABLE. Checked right after the price
 * ID, before reading previous subscriptions and before the Checkout Session.
 *
 * 409 EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN (with `staff`, `limit`): plan tiers
 * enforced (`PLAN_TIERS_ENFORCED`) and the purchased plan has an employee
 * limit (Basic) lower than the salon's active staff who take clients
 * (`staffOverPlanLimit`). Checked after the purchase blocks, before the
 * billing data, the consent write and any Stripe call. Pro is never refused.
 *
 * 409 BILLING_DATA_MISSING (with `missing`: field keys from
 * src/lib/billing-data.ts): the salon has no full company name, valid NIP or
 * address — data needed for the (manual) invoice. Checked after the purchase
 * blocks, before any Stripe call.
 *
 * 409 PURCHASE_BLOCKED_UNTIL_PERIOD_END (with `until`): the salon still has
 * full access from a canceled or past_due row with a real Stripe
 * subscription (`resolveSalonAccess` over all salon rows). A new Checkout
 * would create a second Stripe subscription while access from the first one
 * lasts; a new purchase is possible after `until`.
 *
 * 409 PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE (no `until`): a salon row with
 * a real Stripe subscription and a status other than trialing/active points
 * to a Stripe subscription that is not in a final Stripe state (`canceled`,
 * `incomplete_expired`). Each such subscription is read from Stripe before
 * the Checkout Session is created; a subscription Stripe reports as missing
 * (`resource_missing`) counts as ended, any other read error → 503
 * STRIPE_UNAVAILABLE.
 *
 * Rabat pilotażowy (`pilotDiscountFor` z tych samych wierszy salonu co
 * PURCHASE_BLOCKED_UNTIL_PERIOD_END): salon miał pilotaż, żaden wiersz salonu
 * nie ma prawdziwej subskrypcji Stripe (pierwszy zakup) i zakup jest najpóźniej
 * 30. dnia po końcu pilotażu → sesja dostaje `discounts: [{ coupon:
 * PILOT_COUPON_ID }]` i `metadata.pilotDiscount = "1"`. Przed sesją trasa
 * czyta kupon (`coupons.retrieve` z `expand: ["applies_to"]`, odczyt, nie
 * płatność): brak (`resource_missing`) albo warunki inne niż 50% przez 6
 * miesięcy bez zawężenia do produktów → 503 PILOT_DISCOUNT_UNAVAILABLE bez
 * sesji; inny błąd odczytu → 503 STRIPE_UNAVAILABLE. `allow_promotion_codes`
 * nie jest ustawiane nigdy.
 *
 * Zgoda na regulamin (zakup planu):
 * - 409 TERMS_VERSION_MISMATCH (with `termsVersion`): `acceptedTermsVersion` differs
 *   from the current terms version from the server (src/lib/legal/documents.ts).
 *   Checked right after PURCHASE_CLOSED, before any database read. Documents not
 *   published → 503 TERMS_UNAVAILABLE (no consent possible); published without a
 *   version → 500 (configuration error).
 * - DPA (umowa powierzenia): the salon has no `legal_acceptances` row for the DPA in
 *   the current version and `acceptedDpaVersion` equals the current DPA version from the
 *   server → the DPA row (document `dpa`, source `checkout`, version from the server) is
 *   written together with the terms row, in one insert of the same forSalon transaction,
 *   then Stripe as usual. A salon that already has the current DPA gets no new DPA row,
 *   whatever the field says.
 * - 409 DPA_ACCEPTANCE_REQUIRED (with `dpaVersion`, `dpaHref`): no current DPA row and
 *   `acceptedDpaVersion` missing or different from the current version. Checked after
 *   the billing data, before any Stripe call; nothing written. The panel then shows the
 *   DPA field and sends both versions with the next request. When the field came but
 *   differs from the current version (page opened before the DPA changed), the message is
 *   DPA_VERSION_MISMATCH_MESSAGE ("refresh the page"); same code, status and fields.
 * - The consent row (`legal_acceptances`, document `terms`, source `checkout`,
 *   version from the server, salon from the session's owned salon, user from the
 *   session) is written by `recordLegalAcceptances` in its own short forSalon
 *   transaction, together with the DPA read, committed BEFORE any Stripe call: the
 *   row stays when Stripe fails afterwards. A failed write → 500
 *   TERMS_ACCEPTANCE_NOT_RECORDED and no Stripe call. The row id
 *   (`termsAcceptanceId`) is logged with every later refusal and next to the Stripe
 *   session id, and goes into the Checkout Session `metadata` (an id only, no
 *   personal data).
 *
 * Jedna otwarta sesja zakupu planu na salon: przed utworzeniem nowej sesji
 * trasa wygasza otwarte sesje zakupu planu tego salonu (lista otwartych sesji
 * Stripe, filtr `metadata.salonId`, `checkout.sessions.expire`). Odczyt,
 * wygaszenie i utworzenie idą pod blokadą zakupu salonu
 * (`withSalonCheckoutLock`), więc dwa równoczesne żądania nie zostawią dwóch
 * otwartych sesji. Błąd odczytu albo wygaszenia → 503
 * PREVIOUS_CHECKOUT_NOT_EXPIRED bez nowej sesji; blokada zajęta (drugie
 * żądanie czeka dłużej niż limit) → 503 CHECKOUT_IN_PROGRESS. Lista obejmuje
 * tylko sesje utworzone w oknie czasu życia sesji + 1 min (`created.gte`).
 * Wywołania Stripe pod blokadą mają łączny budżet 20 s (każde: limit
 * min(8 s, reszta budżetu), bez ponowień SDK); budżet wyczerpany przed
 * kolejnym wywołaniem → 503 CHECKOUT_TIMEOUT bez nowej sesji. Druga opłacona
 * sesja, która mimo to dojdzie (np. opłacona przed wygaszeniem), jest
 * anulowana w webhooku (`/api/stripe/webhook`).
 *
 * Only the salon owner reaches the consent write: the salon comes from
 * `getUserSalonId()` (salon whose `ownerId` is the session user), so an employee or
 * receptionist account gets 404 before any read or write.
 *
 * Request body: { planSlug, acceptedTermsVersion, acceptedDpaVersion? } — planSlug one of PLANS_ON_SALE
 * (src/lib/plan-catalog.ts)
 * Response:     { url: string }
 */
export async function POST(request: Request) {
  // Rate limit: payment checkout is a sensitive operation
  const ip = getClientIp(request);
  const rateLimitResult = strictRateLimit.check(ip);
  if (!rateLimitResult.success) {
    return NextResponse.json(
      { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rateLimitResult.reset / 1000)) } }
    );
  }

  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;
    const { user } = authResult;

    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 },
      );
    }

    const body: unknown = await request.json();
    const validationError = validateBody(subscriptionCheckoutSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    // salonId z body (jesli ktos go wysle) schemat pomija (nieznane pola
    // znikaja z wyniku parse) — salon wylacznie z sesji (wyzej).
    const { planSlug, acceptedTermsVersion, acceptedDpaVersion } = subscriptionCheckoutSchema.parse(body);

    // Zakup planu zamknięty: odmowa przed odczytem planu, wywołaniem Stripe
    // i zapisem. Po sesji, żeby anonim nie poznał stanu sprzedaży.
    if (!isPlanPurchaseOpen()) {
      logger.warn("Subscription checkout refused: plan purchase closed", { planSlug });
      return NextResponse.json(
        { success: false, code: PURCHASE_CLOSED_CODE, error: PURCHASE_CLOSED_MESSAGE },
        { status: 409 },
      );
    }

    // Wersje dokumentów z serwera (rejestr dokumentów). Dokument opublikowany bez
    // wersji rzuca błąd konfiguracji (→ 500), a nieopublikowane dokumenty znaczą, że
    // zgody nie da się złożyć — zakup odmówiony, nic nie zostało pobrane.
    const legalVersions = requiredLegalVersions();
    if (!legalVersions) {
      logger.error("Subscription checkout refused: legal documents not published", { planSlug });
      return NextResponse.json(
        {
          success: false,
          code: "TERMS_UNAVAILABLE",
          error: "Zakup planu jest chwilowo niedostępny. Nic nie zostało pobrane — spróbuj ponownie później.",
        },
        { status: 503 },
      );
    }
    // Zgoda dotyczy bieżącej wersji regulaminu; inna wersja (strona otwarta przed
    // zmianą regulaminu) to brak zgody na obecne warunki.
    if (acceptedTermsVersion !== legalVersions.terms) {
      logger.warn("Subscription checkout refused: terms version mismatch", { planSlug });
      return NextResponse.json(
        {
          success: false,
          code: TERMS_VERSION_MISMATCH_CODE,
          termsVersion: legalVersions.terms,
          error: TERMS_VERSION_MISMATCH_MESSAGE,
        },
        { status: 409 },
      );
    }

    const salon = forSalon(salonId);

    // Plan z bazy. `subscription_plans` nie ma kolumny salonu ani RLS, więc
    // bez filtra salonu; transakcja salonu daje tylko rolę aplikacji.
    const [plan] = await salon.raw((tx) =>
      tx
        .select()
        .from(subscriptionPlans)
        .where(
          and(
            eq(subscriptionPlans.slug, planSlug),
            eq(subscriptionPlans.isActive, true),
          ),
        ),
    );

    if (!plan) {
      return NextResponse.json(
        { success: false, error: "Plan nie zostal znaleziony" },
        { status: 404 },
      );
    }

    // Bieżące wiersze salonu (trialing/active). Ten sam predykat konfliktu co
    // confirm (`isCurrentPaidStripeRow`): wiersz z prawdziwą subskrypcją
    // Stripe — także trial prowadzony przez Stripe — blokuje nowy Checkout
    // TUTAJ, przed pobraniem pieniędzy, a nie dopiero 409 w confirm.
    const currentRows = (
      await salon.raw((tx) =>
        tx
          .select()
          .from(salonSubscriptions)
          .where(
            and(
              eq(salonSubscriptions.salonId, salonId),
              inArray(salonSubscriptions.status, [...CURRENT_LOCAL_STATUSES]),
            ),
          ),
      )
    ).filter((s) => isCurrentLocalStatus(s.status));

    const paidStripeRow = currentRows.find(isCurrentPaidStripeRow);
    const samePlanActive = currentRows.find((s) => s.status === "active" && s.planId === plan.id);
    if (samePlanActive || paidStripeRow?.planId === plan.id) {
      return NextResponse.json(
        {
          success: false,
          error: "Salon posiada juz aktywna subskrypcje tego planu.",
        },
        { status: 409 },
      );
    }
    // Zmiana planu opłaconej subskrypcji Stripe wymaga
    // stripe.subscriptions.update (proracja + synchronizacja planId z
    // webhooka) — do decyzji architektonicznej. Nowy Checkout założyłby
    // drugą subskrypcję w Stripe (podwójne obciążenie), więc odmawiamy.
    if (paidStripeRow) {
      return NextResponse.json(
        {
          success: false,
          code: "PLAN_CHANGE_UNSUPPORTED",
          error:
            "Zmiana planu opłaconej subskrypcji nie jest jeszcze dostępna online. Skontaktuj się z obsługą.",
        },
        { status: 409 },
      );
    }
    // Wiersz bez prawdziwego Stripe (nasz trial z rejestracji, dawne `sim_*`):
    // nowy plan tylko przez Checkout, planId zmienia confirm po opłaceniu —
    // ten sam wiersz, bez drugiego.

    // Dostęp z wszystkich wierszy salonu (ta sama reguła co bramki):
    // pełny dostęp z wiersza canceled/past_due z prawdziwą subskrypcją Stripe
    // znaczy, że nowy Checkout założyłby drugą subskrypcję w Stripe, gdy
    // dostęp z pierwszej jeszcze trwa (canceled — druga opłata za te same
    // dni; past_due — stara subskrypcja w Stripe nie jest zakończona). Warunek
    // i termin liczy `purchaseBlock`; odmawiamy do `block.until` (termin
    // pełnego dostępu), bez wywołania Stripe i bez zapisu.
    const salonRows = await salon.raw(async (tx) => {
      return tx
        .select({
          subscription: salonSubscriptions,
          plan: subscriptionPlans,
        })
        .from(salonSubscriptions)
        .innerJoin(
          subscriptionPlans,
          eq(salonSubscriptions.planId, subscriptionPlans.id),
        )
        .where(eq(salonSubscriptions.salonId, salonId))
        .orderBy(desc(salonSubscriptions.createdAt), desc(salonSubscriptions.id));
    });
    const accessRows = salonRows.map(({ subscription, plan: rowPlan }) => ({
      ...toSalonPurchaseAccessRow(subscription, rowPlan.slug),
      id: subscription.id,
    }));
    const now = new Date();
    // Rabat pilotażowy z tych samych wierszy i tej samej chwili co odmowa zakupu
    // (ta sama reguła co pole `pilotDiscount` w /api/subscriptions/current).
    // Liczy się chwila otwarcia sesji: sesja otwarta ostatniego dnia okna
    // i opłacona po nim (najwyżej 35 min) zachowuje rabat — cenę, którą salon
    // zaakceptował przy zgodzie.
    const pilotDiscount = pilotDiscountFor(
      salonRows.map(({ subscription }) => subscription),
      now,
    );
    const block = purchaseBlock(accessRows, now);
    if (block) {
      const untilText = warsawDate.format(block.until);
      return NextResponse.json(
        {
          success: false,
          code: "PURCHASE_BLOCKED_UNTIL_PERIOD_END",
          until: block.until.toISOString(),
          error:
            block.state === "canceled"
              ? `Subskrypcja jest anulowana, ale dostęp trwa do ${untilText}. Nowy zakup będzie możliwy po tym terminie.`
              : `Płatność za subskrypcję jest zaległa. Nowy zakup będzie możliwy po ${untilText}. W sprawie zaległej płatności skontaktuj się z obsługą.`,
        },
        { status: 409 },
      );
    }

    // Plan z limitem osób (Basic, przy włączonym przełączniku planów): salon
    // z większą liczbą osób przyjmujących klientów nie przejdzie na niego,
    // także z okresu próbnego na zakresie Pro. Odmowa przed zapisem zgody
    // i przed jakimkolwiek wywołaniem Stripe; decyzję, kto zostaje, podejmuje
    // salon (dezaktywacja nadmiarowych osób) albo wybiera Pro.
    // Bez limitu (Pro albo przełącznik wyłączony) — bez transakcji liczenia.
    const staffOverLimit =
      planEmployeeLimit(plan.slug) === null
        ? null
        : await salon.raw((tx) => staffOverPlanLimit(tx, salonId, plan.slug));
    if (staffOverLimit) {
      logger.warn("Subscription checkout refused: employee count exceeds plan limit", {
        salonId,
        planSlug: plan.slug,
        staff: staffOverLimit.staff,
        limit: staffOverLimit.limit,
      });
      return employeeLimitExceededForPlanResponse(staffOverLimit, { nothingCharged: true });
    }

    // Dane firmy do faktury (faktura ręczna): bez pełnej nazwy firmy, NIP albo
    // adresu odmowa przed jakimkolwiek wywołaniem Stripe, z listą braków.
    const [billingSource] = await salon.raw((tx) =>
      tx
        .select({ address: salons.address, settingsJson: salons.settingsJson })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1),
    );
    const missingBilling = missingBillingFields(billingSource);
    if (missingBilling.length > 0) {
      logger.warn("Subscription checkout refused: billing data missing", {
        planSlug: plan.slug,
        missing: missingBilling,
      });
      return NextResponse.json(
        {
          success: false,
          code: BILLING_DATA_MISSING_CODE,
          missing: missingBilling,
          error: billingDataMessage(missingBilling),
        },
        { status: 409 },
      );
    }

    // Umowa powierzenia w bieżącej wersji i zapis zgody na regulamin: jedna krótka
    // transakcja salonu, zatwierdzona przed jakimkolwiek wywołaniem Stripe. Wpis
    // zgody zostaje, gdy Stripe potem zawiedzie (zgodę salon złożył); błąd zapisu
    // kończy żądanie 500 bez wywołania Stripe. Bez DPA w bieżącej wersji akceptację
    // DPA niesie pole `acceptedDpaVersion` równe bieżącej wersji: wtedy wpis DPA
    // (wersja z serwera) w tym samym insercie co regulamin.
    let termsAcceptanceId: string;
    let dpaAcceptanceId: string | null = null;
    try {
      const consent = await salon.raw(async (tx) => {
        const [dpa] = await tx
          .select({ id: legalAcceptances.id })
          .from(legalAcceptances)
          .where(
            and(
              eq(legalAcceptances.salonId, salonId),
              eq(legalAcceptances.document, "dpa"),
              eq(legalAcceptances.version, legalVersions.dpa),
            ),
          )
          .limit(1);
        const acceptDpaNow = !dpa && acceptedDpaVersion === legalVersions.dpa;
        if (!dpa && !acceptDpaNow) return { recorded: false as const };
        const [id, dpaId] = await recordLegalAcceptances(tx, {
          salonId,
          userId: user.id,
          acceptance: acceptDpaNow
            ? { source: "checkout", termsVersion: legalVersions.terms, dpaVersion: legalVersions.dpa }
            : { source: "checkout", termsVersion: legalVersions.terms },
        });
        if (!id) throw new Error("legal_acceptances: brak wiersza po zapisie zgody");
        if (acceptDpaNow && !dpaId) throw new Error("legal_acceptances: brak wiersza DPA po zapisie zgody");
        return { recorded: true as const, id, dpaId: acceptDpaNow ? (dpaId ?? null) : null };
      });
      if (!consent.recorded) {
        logger.warn("Subscription checkout refused: DPA acceptance missing", {
          planSlug: plan.slug,
          dpaFieldSent: acceptedDpaVersion !== undefined,
        });
        return NextResponse.json(
          {
            success: false,
            code: DPA_ACCEPTANCE_REQUIRED_CODE,
            dpaVersion: legalVersions.dpa,
            dpaHref: LEGAL_DOCUMENTS.dpa.href,
            // Pole przyszło, ale z inną wersją niż bieżąca (stara karta): komunikat z prośbą o odświeżenie.
            error: acceptedDpaVersion !== undefined ? DPA_VERSION_MISMATCH_MESSAGE : DPA_ACCEPTANCE_REQUIRED_MESSAGE,
          },
          { status: 409 },
        );
      }
      termsAcceptanceId = consent.id;
      dpaAcceptanceId = consent.dpaId;
    } catch (consentError) {
      // Bez treści błędu bazy (może zawierać wartości wiersza): nazwa i kod wystarczą.
      logger.error("Subscription checkout refused: terms acceptance not recorded", {
        planSlug: plan.slug,
        errorName: consentError instanceof Error ? consentError.name : typeof consentError,
        errorCode:
          typeof consentError === "object" && consentError !== null
            ? ((consentError as { code?: unknown }).code ?? null)
            : null,
      });
      return NextResponse.json(
        {
          success: false,
          code: "TERMS_ACCEPTANCE_NOT_RECORDED",
          error: "Nie udało się zapisać zgody na regulamin. Nic nie zostało pobrane — spróbuj ponownie.",
        },
        { status: 500 },
      );
    }

    if (dpaAcceptanceId) {
      logger.info("Subscription checkout: DPA accepted at checkout", {
        planSlug: plan.slug,
        termsAcceptanceId,
        dpaAcceptanceId,
      });
    }

    // Attempt to create a real Stripe Checkout Session
    const stripe = getStripe();
    if (!stripe) {
      logger.warn("Subscription checkout refused: Stripe not configured", {
        planSlug: plan.slug,
        termsAcceptanceId,
      });
      return stripeUnavailableResponse();
    }

    // Identyfikator ceny Stripe kupowanego planu. Na hostingu (Vercel, Cloud
    // Run) bez niego trasa odmawia tutaj: przed odczytami subskrypcji w Stripe,
    // bez sesji Checkout i bez zapisu. Poza hostingiem cena powstaje w żądaniu
    // (niżej).
    const priceId = stripePriceIdForPlan(plan.slug);
    const platform = hostingPlatform();
    if (!priceId && platform) {
      logger.error("Subscription checkout refused: Stripe price not configured on hosting", {
        planSlug: plan.slug,
        platform,
        termsAcceptanceId,
      });
      return priceUnavailableResponse("STRIPE_PRICE_NOT_CONFIGURED");
    }

    // Cena z konfiguracji musi odpowiadać planowi (PLN, co miesiąc, aktywna,
    // kwota brutto planu). Zły identyfikator w STRIPE_PRICE_* pobrałby inną
    // kwotę bez śladu, więc odmowa i logger.error przed sesją Checkout.
    // Odczyt ceny, nie płatność.
    if (priceId) {
      const expectedUnitAmount = grossGrosze(plan.priceMonthly);
      let reasons: string[];
      let price: Stripe.Price | null = null;
      try {
        price = await stripe.prices.retrieve(priceId);
        reasons = stripePriceMismatches(price, expectedUnitAmount);
      } catch (priceError) {
        if (
          typeof priceError === "object" &&
          priceError !== null &&
          (priceError as { code?: unknown }).code === "resource_missing"
        ) {
          reasons = ["missing"];
        } else {
          logger.error("Subscription checkout refused: Stripe price read failed", {
            error: priceError instanceof Error ? priceError.message : priceError,
            planSlug: plan.slug,
            termsAcceptanceId,
          });
          return stripeUnavailableResponse();
        }
      }
      if (reasons.length > 0) {
        logger.error("Subscription checkout refused: Stripe price does not match plan", {
          planSlug: plan.slug,
          priceId,
          reasons,
          currency: price?.currency ?? null,
          interval: price?.recurring?.interval ?? null,
          intervalCount: price?.recurring?.interval_count ?? null,
          active: price?.active ?? null,
          unitAmount: price?.unit_amount ?? null,
          expectedUnitAmount,
          termsAcceptanceId,
        });
        return priceUnavailableResponse("STRIPE_PRICE_MISMATCH");
      }
    }

    // Kupon pilotażowy (salon z prawem do rabatu): parametry kuponu w Stripe
    // muszą odpowiadać porozumieniu z salonem. Brak albo inne warunki → 503 bez
    // sesji: nigdy pełna cena po cichu ani inny rabat niż obiecany. Odczyt
    // kuponu, nie płatność; `applies_to` przychodzi tylko z rozwinięciem.
    if (pilotDiscount.eligible) {
      let couponReasons: string[];
      try {
        const coupon = await stripe.coupons.retrieve(PILOT_COUPON_ID, { expand: ["applies_to"] });
        couponReasons = pilotCouponMismatches(coupon);
      } catch (couponError) {
        if (
          typeof couponError === "object" &&
          couponError !== null &&
          (couponError as { code?: unknown }).code === "resource_missing"
        ) {
          couponReasons = ["missing"];
        } else {
          logger.error("Subscription checkout refused: Stripe coupon read failed", {
            planSlug: plan.slug,
            couponId: PILOT_COUPON_ID,
            termsAcceptanceId,
            ...toErrorIdentity(couponError),
          });
          return stripeUnavailableResponse();
        }
      }
      if (couponReasons.length > 0) {
        logger.error("Subscription checkout refused: pilot coupon does not match pilot terms", {
          planSlug: plan.slug,
          couponId: PILOT_COUPON_ID,
          reasons: couponReasons,
          termsAcceptanceId,
        });
        return pilotDiscountUnavailableResponse();
      }
    }

    // Poprzednie subskrypcje Stripe salonu: wiersze z prawdziwą subskrypcją
    // Stripe i statusem innym niż trialing/active (z odczytu wszystkich
    // wierszy wyżej, każde id raz). Stan każdej czytamy wprost ze Stripe,
    // równolegle, bez blokady i poza transakcją. Nowy Checkout tylko wtedy,
    // gdy każda jest w stanie końcowym (`canceled`/`incomplete_expired`);
    // zaplanowane anulowanie (`cancel_at_period_end`) nim nie jest. Brak
    // subskrypcji w Stripe (`resource_missing`) = zakończona. Każdy inny błąd
    // odczytu → 503, bez sesji.
    const previousStripeSubscriptions = new Map<string, string>();
    for (const row of accessRows) {
      if (
        row.stripeSubscriptionId &&
        hasRealStripeSubscription(row.stripeSubscriptionId) &&
        !isCurrentLocalStatus(row.status) &&
        !previousStripeSubscriptions.has(row.stripeSubscriptionId)
      ) {
        previousStripeSubscriptions.set(row.stripeSubscriptionId, row.id);
      }
    }
    if (previousStripeSubscriptions.size > 0) {
      let liveSubscriptions: {
        subscriptionId: string;
        stripeSubscriptionId: string;
        stripeStatus: string;
        cancelAtPeriodEnd: boolean;
      }[];
      try {
        const states = await Promise.all(
          [...previousStripeSubscriptions].map(async ([stripeSubscriptionId, subscriptionId]) => {
            try {
              const stripeSub = await retrieveStripeSubscriptionLocked(stripe, stripeSubscriptionId);
              return {
                subscriptionId,
                stripeSubscriptionId,
                ended: isStripeSubscriptionEnded(stripeSub.status),
                stripeStatus: stripeSub.status,
                cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
              };
            } catch (retrieveError) {
              if (
                typeof retrieveError === "object" &&
                retrieveError !== null &&
                (retrieveError as { code?: unknown }).code === "resource_missing"
              ) {
                logger.warn("Subscription checkout: previous Stripe subscription not found in Stripe, treated as ended", {
                  subscriptionId,
                  stripeSubscriptionId,
                  termsAcceptanceId,
                });
                return { subscriptionId, stripeSubscriptionId, ended: true, stripeStatus: "", cancelAtPeriodEnd: false };
              }
              throw retrieveError;
            }
          }),
        );
        liveSubscriptions = states.filter((s) => !s.ended);
      } catch (stripeError) {
        logger.error("Subscription checkout refused: Stripe subscription read failed", {
          error: stripeError instanceof Error ? stripeError.message : stripeError,
          planSlug: plan.slug,
          termsAcceptanceId,
        });
        return stripeUnavailableResponse();
      }
      if (liveSubscriptions.length > 0) {
        for (const live of liveSubscriptions) {
          logger.error("Subscription checkout refused: previous Stripe subscription still live, manual handling", {
            subscriptionId: live.subscriptionId,
            stripeSubscriptionId: live.stripeSubscriptionId,
            stripeStatus: live.stripeStatus,
            cancelAtPeriodEnd: live.cancelAtPeriodEnd,
            termsAcceptanceId,
          });
        }
        return NextResponse.json(
          {
            success: false,
            code: "PURCHASE_BLOCKED_STRIPE_SUBSCRIPTION_LIVE",
            error:
              "Poprzednia subskrypcja jest jeszcze otwarta w systemie płatności. Nowy zakup będzie możliwy po jej zamknięciu. Jeśli to się przedłuża, skontaktuj się z obsługą.",
          },
          { status: 409 },
        );
      }
    }

    // Price: the purchased plan's Stripe price ID, or (only off hosting —
    // on hosting the route refused above) a price created in the request
    let lineItem: {
      price?: string;
      price_data?: {
        currency: string;
        product_data: { name: string; description: string };
        unit_amount: number;
        recurring: { interval: "month" };
      };
      quantity: number;
    };

    if (priceId) {
      lineItem = { price: priceId, quantity: 1 };
    } else {
      // Price created in the request: gross amount in grosze from the
      // plan's net monthly price (e.g. "49.00" → 6027)
      const unitAmount = grossGrosze(plan.priceMonthly);
      lineItem = {
        price_data: {
          currency: "pln",
          product_data: {
            name: `MyHelper ${plan.name}`,
            description: `Subskrypcja miesięczna planu ${plan.name}`,
          },
          unit_amount: unitAmount,
          recurring: { interval: "month" },
        },
        quantity: 1,
      };
    }

    const origin =
      process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

    // Jedna otwarta sesja zakupu planu na salon (recenzja #845, regulamin 12.3
    // „nie obciążymy bez zgody”): otwarte sesje zakupu salonu wygaszamy PRZED
    // utworzeniem nowej, a całość idzie pod blokadą zakupu salonu, żeby dwa
    // równoczesne żądania nie zostawiły dwóch otwartych sesji. Kolejność
    // „najpierw wygaś, potem utwórz”: błąd wygaszania kończy się brakiem nowej
    // sesji (salon ponawia), nigdy dwiema otwartymi naraz.
    let outcome:
      | { kind: "created"; checkoutSession: Stripe.Checkout.Session; expiredSessionIds: string[] }
      | { kind: "previous-not-expired"; sessionId: string | null; error: unknown }
      | { kind: "time-budget-exceeded"; stage: "expire" | "create" }
      | { kind: "create-failed"; error: unknown };
    try {
      outcome = await withSalonCheckoutLock(salonId, async () => {
        const budget = startLockedSectionBudget(CHECKOUT_LOCKED_SECTION_BUDGET_MS);
        const expired = await expireOpenPlanCheckoutSessions(stripe, salonId, budget);
        if (!expired.ok) {
          if (expired.error instanceof CheckoutTimeBudgetExceededError) {
            return { kind: "time-budget-exceeded" as const, stage: "expire" as const };
          }
          return { kind: "previous-not-expired" as const, sessionId: expired.sessionId, error: expired.error };
        }
        let createOptions: LockedStripeCallOptions;
        try {
          createOptions = budget.nextCallOptions();
        } catch {
          return { kind: "time-budget-exceeded" as const, stage: "create" as const };
        }
        try {
          const checkoutSession = await stripe.checkout.sessions.create(
            {
              mode: "subscription",
              payment_method_types: ["card"],
              line_items: [lineItem],
              success_url: `${origin}/dashboard/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
              cancel_url: `${origin}/dashboard/subscription`,
              customer_email: user.email,
              expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_TTL_SECONDS,
              // Rabat pilotażowy wyłącznie z serwera; pola kodu promocyjnego
              // (`allow_promotion_codes`) sesja nie ma nigdy.
              ...(pilotDiscount.eligible ? { discounts: [{ coupon: PILOT_COUPON_ID }] } : {}),
              // Same identyfikatory (bez danych osobowych): wpis zgody łączy sesję
              // płatności z zaakceptowaną wersją regulaminu.
              metadata: {
                salonId: salonId,
                planId: plan.id,
                planSlug: plan.slug,
                userId: user.id,
                termsAcceptanceId,
                ...(pilotDiscount.eligible ? { pilotDiscount: "1" } : {}),
              },
            },
            // Pod blokadą (połączenie z bazą zajęte): limit z budżetu sekcji zamiast domyślnych 80 s SDK.
            createOptions,
          );
          return { kind: "created" as const, checkoutSession, expiredSessionIds: expired.expiredSessionIds };
        } catch (stripeError) {
          return { kind: "create-failed" as const, error: stripeError };
        }
      });
    } catch (lockError) {
      if (!isSubscriptionLockFailure(lockError)) throw lockError;
      // Inne żądanie zakupu tego salonu trzyma blokadę dłużej niż limit czekania.
      logger.warn("Subscription checkout refused: another checkout of this salon in progress", {
        planSlug: plan.slug,
        termsAcceptanceId,
      });
      return NextResponse.json(
        {
          success: false,
          code: "CHECKOUT_IN_PROGRESS",
          error:
            "Trwa otwieranie innej płatności za plan. Nic nie zostało pobrane — spróbuj ponownie za chwilę.",
        },
        { status: 503 },
      );
    }

    if (outcome.kind === "previous-not-expired") {
      // Poprzednia sesja mogła zostać otwarta: bez nowej, żeby nie było dwóch.
      // W logu tylko identyfikatory i nazwa/kod błędu (komunikat Stripe może nieść dane).
      logger.error("Subscription checkout refused: previous checkout session not expired — nothing charged", {
        sessionId: outcome.sessionId,
        planSlug: plan.slug,
        termsAcceptanceId,
        ...toErrorIdentity(outcome.error),
      });
      return NextResponse.json(
        {
          success: false,
          code: "PREVIOUS_CHECKOUT_NOT_EXPIRED",
          error:
            "Nie udało się zamknąć poprzedniej płatności za plan. Nic nie zostało pobrane — spróbuj ponownie za chwilę.",
        },
        { status: 503 },
      );
    }

    if (outcome.kind === "time-budget-exceeded") {
      // Stripe odpowiadał za wolno: sekcja pod blokadą przerwana przed kolejnym
      // wywołaniem, nowa sesja nie powstała (wcześniej wygaszone sesje zostają wygaszone).
      logger.error("Subscription checkout refused: Stripe calls under checkout lock exceeded time budget — nothing created", {
        stage: outcome.stage,
        budgetMs: CHECKOUT_LOCKED_SECTION_BUDGET_MS,
        planSlug: plan.slug,
        termsAcceptanceId,
      });
      return NextResponse.json(
        {
          success: false,
          code: "CHECKOUT_TIMEOUT",
          error:
            "System płatności odpowiada zbyt wolno. Nic nie zostało pobrane — spróbuj ponownie za chwilę.",
        },
        { status: 503 },
      );
    }

    if (outcome.kind === "create-failed") {
      // Tylko nazwa i kod błędu: komunikat Stripe (np. błąd walidacji) może nieść dane osobowe.
      logger.error("Stripe Checkout creation failed", {
        planSlug: plan.slug,
        termsAcceptanceId,
        ...toErrorIdentity(outcome.error),
      });
      return NextResponse.json(
        {
          success: false,
          code: "STRIPE_ERROR",
          error:
            "Nie udało się połączyć z systemem płatności. Plan nie został zmieniony — spróbuj ponownie później.",
        },
        { status: 502 },
      );
    }

    if (outcome.expiredSessionIds.length > 0) {
      logger.info("Subscription checkout: previous open checkout sessions expired", {
        expiredSessionIds: outcome.expiredSessionIds,
        planSlug: plan.slug,
        termsAcceptanceId,
      });
    }

    logger.info("Stripe Checkout session created", {
      sessionId: outcome.checkoutSession.id,
      planSlug: plan.slug,
      pilotDiscount: pilotDiscount.eligible,
      termsAcceptanceId,
    });

    return NextResponse.json({
      success: true,
      url: outcome.checkoutSession.url,
    });
  } catch (error) {
    // Sama nazwa i kod: błąd bazy niesie w komunikacie parametry zapytania.
    logger.error("Subscription checkout error", { ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udalo sie utworzyc sesji platnosci" },
      { status: 500 },
    );
  }
}
