/**
 * Kupon Stripe rabatu pilotażowego: 50% na pierwsze 6 miesięcznych opłat,
 * jeden kupon na oba plany (procent przechodzi poprawnie przez zmianę planu,
 * kwota by nie przeszła).
 *
 * Kupon zakłada właściciel w panelu Stripe (tryb testowy i na żywo) z tym
 * samym id; kod go nie tworzy (zapis na żywym koncie poza ścieżką żądania).
 * Id nie jest sekretem, więc stała w kodzie zamiast zmiennej środowiskowej.
 * Kodów promocyjnych do kuponu nie zakładamy: kupon podpina wyłącznie trasa
 * zakupu (`discounts` sesji Checkout), salon nie wpisze go sam.
 */
import { PILOT_DISCOUNT_PAYMENTS, PILOT_DISCOUNT_PERCENT } from "@/lib/plan-price";
import type Stripe from "stripe";

export const PILOT_COUPON_ID = "pilot-50-6m";

/** 503: kupon pilotażowy nie istnieje w Stripe albo ma inne warunki niż porozumienie z salonem. */
export const PILOT_DISCOUNT_UNAVAILABLE_CODE = "PILOT_DISCOUNT_UNAVAILABLE";

/** Pola kuponu Stripe, od których zależy kwota pobrana od salonu pilotażowego. */
export type PilotCouponFields = Pick<
  Stripe.Coupon,
  "valid" | "percent_off" | "amount_off" | "duration" | "duration_in_months"
> & { applies_to?: { products: string[] } | null | undefined };

/**
 * Niezgodności kuponu z warunkami pilotażu (pusta lista = kupon zgodny):
 * - `invalid` — Stripe nie przyjmie kuponu (wykorzystany, po terminie, usunięty);
 * - `percent` — inny procent niż `PILOT_DISCOUNT_PERCENT`;
 * - `amount` — kupon kwotowy;
 * - `duration` — nie `repeating` przez `PILOT_DISCOUNT_PAYMENTS` miesięcy;
 * - `applies_to` — kupon zawężony do produktów (Stripe pominąłby rabat na
 *   cenie spoza listy i pobrał pełną kwotę bez błędu). Pole przychodzi tylko
 *   przy odczycie z `expand: ["applies_to"]`.
 */
export function pilotCouponMismatches(coupon: PilotCouponFields): string[] {
  const reasons: string[] = [];
  if (!coupon.valid) reasons.push("invalid");
  if (coupon.percent_off !== PILOT_DISCOUNT_PERCENT) reasons.push("percent");
  if (coupon.amount_off !== null) reasons.push("amount");
  if (coupon.duration !== "repeating" || coupon.duration_in_months !== PILOT_DISCOUNT_PAYMENTS) {
    reasons.push("duration");
  }
  if ((coupon.applies_to?.products.length ?? 0) > 0) reasons.push("applies_to");
  return reasons;
}
