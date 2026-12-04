/**
 * Plan wybrany przy rejestracji właściciela, przeniesiony do zakładania salonu.
 *
 * Rejestracja zakłada tylko konto. Salon (nazwa, plan, regulamin i umowa
 * powierzenia) powstaje w oknie zakładania salonu w panelu, bo dopiero tam
 * konto ma sesję z potwierdzonym e-mailem, a bramka bety i zapis akceptacji
 * dokumentów jej wymagają. Żeby właściciel nie wybierał planu drugi raz, plan
 * z rejestracji jedzie w adresie panelu: `callbackURL` linku potwierdzającego
 * e-mail, a gdy po drodze trzeba się zalogować, `returnTo` z src/proxy.ts
 * zachowuje adres razem z parametrami.
 *
 * Wartość z adresu to tylko podpowiedź dla formularza: trasa zakładająca salon
 * i tak przyjmuje wyłącznie plan z PLANS_ON_SALE.
 */
import { isPlanOnSale, type PlanOnSale } from "@/lib/plan-catalog";

/** Nazwa parametru adresu z planem wybranym przy rejestracji. */
export const REGISTRATION_PLAN_PARAM = "plan";

const DASHBOARD_PATH = "/dashboard";

/**
 * Adres panelu z planem z rejestracji, np. "basic" → "/dashboard?plan=basic".
 * Plan spoza sprzedaży albo brak planu → sam "/dashboard" (okno zakładania
 * salonu pokaże wtedy wybór planu).
 */
export function dashboardPathWithPlan(slug: string | null | undefined): string {
  if (!isPlanOnSale(slug)) return DASHBOARD_PATH;
  const params = new URLSearchParams({ [REGISTRATION_PLAN_PARAM]: slug as PlanOnSale });
  return `${DASHBOARD_PATH}?${params.toString()}`;
}

/** Plan z parametru adresu, jeśli jest w sprzedaży; inaczej `null` (np. "gold", "Basic", brak). */
export function registrationPlanFromParam(value: string | null | undefined): PlanOnSale | null {
  return isPlanOnSale(value) ? (value as PlanOnSale) : null;
}
