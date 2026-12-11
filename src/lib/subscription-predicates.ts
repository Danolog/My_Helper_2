/**
 * Wspólne predykaty subskrypcji salonu. Ten sam warunek konfliktu
 * w `subscriptions/checkout` (przed utworzeniem sesji Stripe) i w
 * `confirmSubscriptionCheckout` (po płatności): dzięki temu 409 w confirm
 * jest ostatnią linią obrony, a nie miejscem, gdzie klient dowiaduje się
 * o konflikcie już po pobraniu pieniędzy. Tu też wybór wiersza i stan
 * dostępu salonu (`pickSalonAccessRow`, `resolveSalonAccess`).
 *
 * Bez importu `db` — używają go też atrapy w testach.
 */
import { addDaysToDayKey, dayKeyInSalonZone, salonDayEnd } from "@/lib/salon-clock";

/** Stany „bieżącej” subskrypcji: co najwyżej jeden taki wiersz na salon (indeks `salon_subscriptions_salon_current_uq`). */
export const CURRENT_LOCAL_STATUSES = ["trialing", "active"] as const;

export function isCurrentLocalStatus(status: string): boolean {
  return (CURRENT_LOCAL_STATUSES as readonly string[]).includes(status);
}

/**
 * Prawdziwa subskrypcja w Stripe (nie null i nie identyfikator z dawnej
 * symulacji `sim_*`). Nasz trial z rejestracji ma `null`.
 */
export function hasRealStripeSubscription(stripeSubscriptionId: string | null | undefined): boolean {
  return !!stripeSubscriptionId && !stripeSubscriptionId.startsWith("sim_");
}

/**
 * Wiersz bieżący (trialing/active) z prawdziwą subskrypcją Stripe — za taki
 * Stripe pobiera albo pobierze opłaty. Nowy Checkout obok niego założyłby
 * drugą subskrypcję (podwójne obciążenie), a nadpisanie osierociłoby go.
 */
export function isCurrentPaidStripeRow(row: { status: string; stripeSubscriptionId: string | null }): boolean {
  return isCurrentLocalStatus(row.status) && hasRealStripeSubscription(row.stripeSubscriptionId);
}

/** Dni pełnego dostępu dla wiersza `past_due` (liczone od `currentPeriodEnd`). */
export const PAST_DUE_GRACE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Koniec okresu łaski wiersza `past_due`: `currentPeriodEnd` + `PAST_DUE_GRACE_DAYS`. */
export function pastDueGraceEndsAt(currentPeriodEnd: Date): Date {
  return new Date(currentPeriodEnd.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS);
}

export type SalonAccessState =
  | "trialing"
  | "expired"
  | "active"
  | "past_due"
  | "canceled"
  | "inactive"
  | "none"
  | "unavailable";

export type SalonAccessMode = "full" | "read_only";

/**
 * Stan dostępu salonu. `planSlug` jest ustawiony tylko przy pełnym dostępie;
 * `until` to koniec pełnego dostępu (null, gdy brak terminu albo tylko odczyt).
 * `pilot` — salon pilotażowy w trwającym pilotażu (`isPilotRunning`); pole
 * wymagane celowo: każde miejsce budujące dostęp musi je podać jawnie, więc
 * żadne nie zostawi cichego `undefined` (rozjazd zakresu między bramkami).
 */
export type SalonAccess = {
  state: SalonAccessState;
  mode: SalonAccessMode;
  planSlug: string | null;
  until: Date | null;
  pilot: boolean;
};

/** Wiersz subskrypcji salonu z planem, z którego liczony jest dostęp. */
export type SalonSubscriptionAccessRow = {
  status: string;
  planSlug: string;
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  createdAt: Date;
  /** Koniec pilotażu salonu (`salon_subscriptions.pilot_ends_at`); null = wiersz bez pilotażu. */
  pilotEndsAt: Date | null;
};

/** Wiersz dostępu z identyfikatorem subskrypcji Stripe (wejście `purchaseBlock`). */
export type SalonPurchaseAccessRow = SalonSubscriptionAccessRow & { stripeSubscriptionId: string | null };

/**
 * Wiersz subskrypcji salonu (kolumny jak w `salon_subscriptions`) i slug jego
 * planu → wiersz dostępu z identyfikatorem Stripe. Inne pola wiersza pomija.
 */
export function toSalonPurchaseAccessRow(
  subscription: {
    status: string;
    trialEndsAt: Date | null;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
    createdAt: Date;
    stripeSubscriptionId: string | null;
    pilotEndsAt: Date | null;
  },
  planSlug: string
): SalonPurchaseAccessRow {
  return {
    status: subscription.status,
    planSlug,
    trialEndsAt: subscription.trialEndsAt,
    currentPeriodStart: subscription.currentPeriodStart,
    currentPeriodEnd: subscription.currentPeriodEnd,
    createdAt: subscription.createdAt,
    stripeSubscriptionId: subscription.stripeSubscriptionId,
    pilotEndsAt: subscription.pilotEndsAt,
  };
}

/** Dostęp, gdy subskrypcji salonu nie udało się odczytać. */
export const SALON_ACCESS_UNAVAILABLE: SalonAccess = {
  state: "unavailable",
  mode: "read_only",
  planSlug: null,
  until: null,
  pilot: false,
};

function readOnly(state: SalonAccessState): SalonAccess {
  return { state, mode: "read_only", planSlug: null, until: null, pilot: false };
}

function full(state: SalonAccessState, planSlug: string, until: Date | null, pilot = false): SalonAccess {
  return { state, mode: "full", planSlug, until, pilot };
}

/**
 * Wiersz, z którego liczony jest dostęp: bieżący (`trialing`/`active`, co
 * najwyżej jeden), a bez niego najnowszy po `createdAt`. Przy tym samym
 * `createdAt` wygrywa pierwszy wiersz wejścia, więc o wyniku decyduje
 * kolejność nadana przez wołającego.
 */
export function pickSalonAccessRow<R extends SalonSubscriptionAccessRow>(rows: readonly R[]): R | undefined {
  const current = rows.find((r) => isCurrentLocalStatus(r.status));
  if (current) return current;
  let newest: R | undefined;
  for (const r of rows) {
    if (!newest || r.createdAt.getTime() > newest.createdAt.getTime()) newest = r;
  }
  return newest;
}

/**
 * Czy okres próbny trwa w chwili `now`: do `trialEndsAt`, wyłącznie.
 * Brak daty końca albo data nieprawidłowa = okres nie trwa (fail-closed;
 * rejestracja zawsze ustawia datę). Jedna reguła dla dostępu salonu
 * (`resolveSalonAccess`) i dla zdania o przepadających dniach przy zakupie
 * (`trialForfeitApplies`) — przeglądarka podaje datę jako tekst z API.
 */
export function isTrialRunning(trialEndsAt: Date | string | null, now: Date): boolean {
  if (trialEndsAt === null) return false;
  return new Date(trialEndsAt).getTime() > now.getTime();
}

/**
 * Czy pilotaż trwa w chwili `now`: do `pilotEndsAt`, wyłącznie (jak
 * `isTrialRunning`). Brak daty = brak pilotażu (oznaczenie wyłączone).
 */
export function isPilotRunning(pilotEndsAt: Date | string | null, now: Date): boolean {
  if (pilotEndsAt === null) return false;
  return new Date(pilotEndsAt).getTime() > now.getTime();
}

/**
 * Stan dostępu salonu z wszystkich jego wierszy subskrypcji w chwili `now`.
 * Terminy są wyłączne, porównanie w JS (kolumny są bez strefy):
 * - brak wierszy → `none`, tylko odczyt;
 * - `trialing` → pełny dostęp do `trialEndsAt` (`isTrialRunning`); po nim albo bez daty → `expired`;
 * - `active` → pełny dostęp niezależnie od dat;
 * - `past_due` → pełny dostęp do `currentPeriodEnd` + `PAST_DUE_GRACE_DAYS`;
 *   po nim albo bez `currentPeriodEnd` → tylko odczyt;
 * - `canceled` → pełny dostęp do `currentPeriodEnd`; po nim albo bez
 *   `currentPeriodEnd` → tylko odczyt;
 * - inny status → `inactive`, tylko odczyt.
 * `currentPeriodStart` nie wpływa na wynik.
 *
 * `pilot` jest `true` tylko przy pełnym dostępie w stanie `trialing`
 * i trwającym pilotażu wybranego wiersza (`isPilotRunning`); każdy inny stan
 * (zakup, zaległość, anulowanie, tylko odczyt, błąd odczytu) → `false`
 * (fail-closed). Po zakupie oznaczenie zostaje na wierszu jako ślad, ale nie działa.
 */
export function resolveSalonAccess(rows: readonly SalonSubscriptionAccessRow[], now: Date): SalonAccess {
  const row = pickSalonAccessRow(rows);
  if (!row) return readOnly("none");

  const nowMs = now.getTime();
  switch (row.status) {
    case "trialing":
      return isTrialRunning(row.trialEndsAt, now)
        ? full("trialing", row.planSlug, row.trialEndsAt, isPilotRunning(row.pilotEndsAt, now))
        : readOnly("expired");
    case "active":
      return full("active", row.planSlug, row.currentPeriodEnd);
    case "past_due": {
      if (!row.currentPeriodEnd) return readOnly("past_due");
      const graceEnd = pastDueGraceEndsAt(row.currentPeriodEnd);
      return nowMs < graceEnd.getTime() ? full("past_due", row.planSlug, graceEnd) : readOnly("past_due");
    }
    case "canceled":
      return row.currentPeriodEnd && row.currentPeriodEnd.getTime() > nowMs
        ? full("canceled", row.planSlug, row.currentPeriodEnd)
        : readOnly("canceled");
    default:
      return readOnly("inactive");
  }
}

/**
 * Chwila, w której salon stracił pełny dostęp, dla stanu tylko do odczytu
 * policzonego z tego samego wiersza (`pickSalonAccessRow`):
 * - `expired` → `trialEndsAt` (koniec okresu próbnego);
 * - `canceled` → `currentPeriodEnd` (koniec opłaconego okresu);
 * - `past_due` → `currentPeriodEnd` + `PAST_DUE_GRACE_DAYS` (koniec okresu łaski);
 * - inaczej (pełny dostęp, `none`, `inactive`, `unavailable`, brak daty) → `null`.
 * Z tej granicy korzystają wąskie wyjątki od trybu tylko do odczytu: zapis
 * dotyczy wtedy tylko tego, co salon umówił, gdy jeszcze miał pełny dostęp.
 * `null` znaczy „brak granicy” i wyjątek nie działa (fail-closed).
 */
export function fullAccessEndedAt(row: SalonSubscriptionAccessRow | undefined, access: SalonAccess): Date | null {
  if (access.mode !== "read_only" || !row) return null;
  switch (access.state) {
    case "expired":
      return row.trialEndsAt;
    case "canceled":
      return row.currentPeriodEnd;
    case "past_due":
      return row.currentPeriodEnd ? pastDueGraceEndsAt(row.currentPeriodEnd) : null;
    default:
      return null;
  }
}

/** Odmowa nowego zakupu: stan dostępu i termin, do którego trwa. */
export type PurchaseBlock = { state: "canceled" | "past_due"; until: Date };

/**
 * Odmowa nowego zakupu w chwili `now`: `{ state, until }`, gdy
 * `resolveSalonAccess` daje pełny dostęp w stanie `canceled` albo `past_due`
 * z terminem `until`, a wiersz, z którego liczony jest dostęp
 * (`pickSalonAccessRow`), ma prawdziwą subskrypcję Stripe; inaczej `null`.
 * `until` to `access.until`. Korzysta z niej trasa zakupu
 * (`subscriptions/checkout`, 409 PURCHASE_BLOCKED_UNTIL_PERIOD_END) i trasa
 * bieżącej subskrypcji (`subscriptions/current`, pole `purchaseBlockedUntil`).
 */
export function purchaseBlock(rows: readonly SalonPurchaseAccessRow[], now: Date): PurchaseBlock | null {
  const access = resolveSalonAccess(rows, now);
  const picked = pickSalonAccessRow(rows);
  if (
    access.mode === "full" &&
    (access.state === "canceled" || access.state === "past_due") &&
    access.until &&
    picked &&
    hasRealStripeSubscription(picked.stripeSubscriptionId)
  ) {
    return { state: access.state, until: access.until };
  }
  return null;
}

/**
 * Dni po końcu pilotażu, w których pierwszy zakup planu dostaje rabat
 * pilotażowy: do końca `PILOT_DISCOUNT_GRACE_DAYS`. dnia (strefa salonu) po
 * dniu końca pilotażu. Musi się zgadzać z tekstem porozumienia z salonem.
 */
export const PILOT_DISCOUNT_GRACE_DAYS = 30;

/** Pola wiersza subskrypcji salonu, z których liczy się prawo do rabatu pilotażowego. */
export type PilotDiscountRow = {
  status: string;
  stripeSubscriptionId: string | null;
  /** Ślad włączenia pilotażu (`salon_subscriptions.pilot_set_at`). */
  pilotSetAt: Date | null;
  /** Faktyczny koniec pilotażu: planowany albo chwila wyłączenia przez administratora. */
  pilotEndsAt: Date | null;
};

/**
 * Rabat pilotażowy salonu: `eligible` — czy zakup planu w chwili `now`
 * dostaje kupon; `pilotEndsAt` — koniec pilotażu (null = salon nie miał
 * pilotażu); `until` — ostatnia chwila okna rabatu (null bez pilotażu).
 */
export type PilotDiscount = { eligible: boolean; pilotEndsAt: Date | null; until: Date | null };

/**
 * Prawo do rabatu pilotażowego w chwili `now`, ze WSZYSTKICH wierszy
 * subskrypcji salonu (każdy status). Trzy warunki naraz:
 * 1. salon miał pilotaż: wiersz ze śladem włączenia (`pilotSetAt`) i datą końca
 *    (`pilotEndsAt`); przy kilku — najpóźniejszy koniec;
 * 2. to pierwszy opłacony zakup planu: żaden wiersz salonu nie ma prawdziwej
 *    subskrypcji Stripe (`hasRealStripeSubscription`) — rabat raz na salon,
 *    nie wraca po rezygnacji, zwrocie i ponownym zakupie;
 * 3. `now` najpóźniej w ostatniej milisekundzie `PILOT_DISCOUNT_GRACE_DAYS`.
 *    dnia (strefa salonu) po dniu końca pilotażu.
 *
 * Liczone z surowego `pilotEndsAt`, nie z `SalonAccess.pilot`: po końcu
 * pilotażu `pilot` jest zawsze false, a okno rabatu dotyczy właśnie tego
 * stanu (salon tylko do odczytu). Wyłączenie pilotażu ustawia `pilotEndsAt`
 * na chwilę wyłączenia, więc okno liczy się od faktycznego końca. Brak
 * któregoś pola = brak rabatu (fail-closed). Jedna reguła dla trasy zakupu
 * (kupon w sesji) i `/api/subscriptions/current` (teksty panelu): panel nie
 * pokaże rabatu, którego serwer nie doda.
 */
export function pilotDiscountFor(rows: readonly PilotDiscountRow[], now: Date): PilotDiscount {
  let pilotEndsAt: Date | null = null;
  for (const row of rows) {
    if (!row.pilotSetAt || !row.pilotEndsAt) continue;
    if (!pilotEndsAt || row.pilotEndsAt.getTime() > pilotEndsAt.getTime()) pilotEndsAt = row.pilotEndsAt;
  }
  if (!pilotEndsAt) return { eligible: false, pilotEndsAt: null, until: null };
  const until = salonDayEnd(addDaysToDayKey(dayKeyInSalonZone(pilotEndsAt), PILOT_DISCOUNT_GRACE_DAYS));
  const paidBefore = rows.some((row) => hasRealStripeSubscription(row.stripeSubscriptionId));
  return { eligible: !paidBefore && now.getTime() <= until.getTime(), pilotEndsAt, until };
}

/**
 * Naruszenie indeksu unikalnego (23505), także opakowane przez Drizzle
 * w `cause` — np. `salons_owner_id_uq` albo `salon_subscriptions_salon_current_uq`
 * przy równoległej rejestracji.
 */
export function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 3; depth++) {
    if ((e as { code?: unknown }).code === "23505") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
