/**
 * Cena Stripe ↔ plan salonu. Jedno miejsce mapowania: trasa zakupu bierze
 * stąd cenę kupowanego planu, a webhook `invoice.paid` ustala stąd plan
 * z ceny opłaconej pozycji faktury (ręczna zmiana ceny w Stripe przez obsługę
 * wchodzi do bazy z kolejną opłaconą fakturą).
 *
 * Ceny z `STRIPE_PRICE_BASIC` i `STRIPE_PRICE_PRO` (bez spacji na końcach).
 * Bez importu `db` i `@/lib/stripe`.
 */

export type StripePlanSlug = "basic" | "pro";

function envPrice(name: "STRIPE_PRICE_BASIC" | "STRIPE_PRICE_PRO"): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/**
 * Identyfikator ceny Stripe planu: STRIPE_PRICE_BASIC dla "basic",
 * STRIPE_PRICE_PRO dla "pro". Brak albo pusta wartość → undefined.
 * Zmienna drugiego planu nie jest czytana.
 */
export function stripePriceIdForPlan(slug: string): string | undefined {
  if (slug === "basic") return envPrice("STRIPE_PRICE_BASIC");
  if (slug === "pro") return envPrice("STRIPE_PRICE_PRO");
  return undefined;
}

/** Plan dla identyfikatora ceny Stripe albo null, gdy cena nie jest ceną żadnego planu. */
export function planSlugForStripePrice(priceId: string): StripePlanSlug | null {
  const id = priceId.trim();
  if (!id) return null;
  if (id === envPrice("STRIPE_PRICE_BASIC")) return "basic";
  if (id === envPrice("STRIPE_PRICE_PRO")) return "pro";
  return null;
}

type PriceRef = string | { id?: string | null } | null | undefined;

export interface StripeInvoiceLinePriceSource {
  lines?: {
    data?: Array<{
      period?: { start?: number | null; end?: number | null } | null;
      /** Starsze wersje API: obiekt ceny (albo jej id). */
      price?: PriceRef;
      /** Nowsze wersje API: `pricing.price_details.price`. */
      pricing?: { price_details?: { price?: PriceRef } | null } | null;
    }> | null;
  } | null;
}

function priceRefId(ref: PriceRef): string | null {
  if (typeof ref === "string") return ref.trim() || null;
  if (ref && typeof ref.id === "string") return ref.id.trim() || null;
  return null;
}

/**
 * Ceny opłaconego okresu: identyfikatory cen (bez powtórzeń) z linii o
 * największym `period.end` i dodatniej długości okresu — tej samej linii,
 * z której liczony jest opłacony okres (`paidInvoicePeriod`). Pozycje
 * jednorazowe (start = end) są pomijane. Pusta lista = faktura bez ceny
 * w liniach okresowych.
 */
export function paidInvoicePriceIds(invoice: StripeInvoiceLinePriceSource): string[] {
  let bestEnd = -Infinity;
  let ids: string[] = [];
  for (const line of invoice.lines?.data ?? []) {
    const start = line.period?.start;
    const end = line.period?.end;
    if (typeof start !== "number" || typeof end !== "number" || end <= start) continue;
    const id = priceRefId(line.price) ?? priceRefId(line.pricing?.price_details?.price);
    if (end > bestEnd) {
      bestEnd = end;
      ids = [];
    }
    if (end === bestEnd && id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}
