/**
 * Katalog planów: dwie stałe i dwie czyste funkcje. PLANS_ON_SALE to lista
 * slugów, dla których isPlanOnSale zwraca true, SOLD_PLAN_SLUG to jej
 * pierwszy element. Moduł nie ma importów. O dostępie do AI katalog nie
 * decyduje: rozstrzyga o nim serwer (requireProAI, pole aiAvailable).
 * Przynależność do listy to dokładne porównanie napisu (bez przycinania
 * i bez zmiany wielkości liter). Moduł odpowiada tylko na pytanie dla
 * podanych danych i niczego sam nie wymusza.
 *
 * „W sprzedaży” znaczy „do wyboru przy zakładaniu salonu” (okres próbny na
 * wybranym planie). Zakup planu to osobny warunek: `isPlanPurchaseOpen()`
 * w `src/lib/features.ts` (dziś zamknięty, checkout odpowiada 409).
 */

const ON_SALE = ["basic", "pro"] as const;

export type PlanOnSale = (typeof ON_SALE)[number];

/**
 * Slugi, dla których isPlanOnSale zwraca true. Typ niepustej listy bez stałej
 * długości: kod rozgałęzia się po liczbie planów w sprzedaży (np. pominięcie
 * kroku wyboru planu przy jednym planie w `use-registration.ts`), a długość
 * zmienia się z decyzją cennika, nie z typem.
 */
export const PLANS_ON_SALE: readonly [PlanOnSale, ...PlanOnSale[]] = ON_SALE;

/** Pierwszy element PLANS_ON_SALE. */
export const SOLD_PLAN_SLUG: PlanOnSale = PLANS_ON_SALE[0];

function isListed(list: readonly string[], value: unknown): boolean {
  return typeof value === "string" && list.includes(value);
}

/** true tylko dla napisu będącego elementem PLANS_ON_SALE, np. "basic" → true, "Basic" → false. */
export function isPlanOnSale(slug: unknown): boolean {
  return isListed(PLANS_ON_SALE, slug);
}

/** Slug, jeśli jest elementem PLANS_ON_SALE, w przeciwnym razie SOLD_PLAN_SLUG, np. "gold" → "basic". */
export function planOnSaleOr(slug: unknown): PlanOnSale {
  return isPlanOnSale(slug) ? (slug as PlanOnSale) : SOLD_PLAN_SLUG;
}

