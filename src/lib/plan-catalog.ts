/**
 * Katalog planów: dwie stałe i dwie czyste funkcje. PLANS_ON_SALE to lista
 * slugów, dla których isPlanOnSale zwraca true, SOLD_PLAN_SLUG to jej
 * pierwszy element. Moduł nie ma importów. O dostępie do AI katalog nie
 * decyduje: rozstrzyga o nim serwer (requireProAI, pole aiAvailable).
 * Przynależność do listy to dokładne porównanie napisu (bez przycinania
 * i bez zmiany wielkości liter). Moduł odpowiada tylko na pytanie dla
 * podanych danych i niczego sam nie wymusza.
 */

/** Slugi, dla których isPlanOnSale zwraca true. */
export const PLANS_ON_SALE = ["basic"] as const;

type PlanOnSale = (typeof PLANS_ON_SALE)[number];

/** Pierwszy element PLANS_ON_SALE. */
export const SOLD_PLAN_SLUG: PlanOnSale = PLANS_ON_SALE[0];

function isListed(list: readonly string[], value: unknown): boolean {
  return typeof value === "string" && list.includes(value);
}

/** true tylko dla napisu będącego elementem PLANS_ON_SALE, np. "basic" → true, "Basic" → false. */
export function isPlanOnSale(slug: unknown): boolean {
  return isListed(PLANS_ON_SALE, slug);
}

/** Slug, jeśli jest elementem PLANS_ON_SALE, w przeciwnym razie SOLD_PLAN_SLUG, np. "pro" → "basic". */
export function planOnSaleOr(slug: unknown): PlanOnSale {
  return isPlanOnSale(slug) ? (slug as PlanOnSale) : SOLD_PLAN_SLUG;
}

