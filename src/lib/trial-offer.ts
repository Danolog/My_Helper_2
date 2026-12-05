/**
 * Okres próbny w tekstach dla właścicielki salonu: na jakim planie trwa i co
 * z pozostałymi planami.
 *
 * Okres próbny zakłada serwer, zawsze na `SOLD_PLAN_SLUG`
 * (`POST /api/register-subscription`); wyboru planu przy rejestracji nie ma.
 * Dlatego teksty biorą nazwę planu z tej samej stałej, a nie z adresu ani
 * z formularza. Pozostałe plany z cennika są do wyboru dopiero po okresie
 * próbnym. Terminu nie podajemy: zakup planu jest zamknięty
 * (`isPlanPurchaseOpen()` w `src/lib/features.ts`).
 */
import { TRIAL_DAYS } from "@/lib/constants";
import { SOLD_PLAN_SLUG, type PlanOnSale } from "@/lib/plan-catalog";

/** Nazwy planów w tekstach (te same co w tabeli `subscription_plans`). */
const PLAN_DISPLAY_NAMES: Record<PlanOnSale, string> = {
  basic: "Basic",
  pro: "Pro",
};

/** Nazwa planu okresu próbnego, np. „Basic”. Czytana przy każdym wywołaniu. */
export function trialPlanName(): string {
  return PLAN_DISPLAY_NAMES[SOLD_PLAN_SLUG];
}

/** Zdanie o okresie próbnym, np. „14 dni okresu próbnego na planie Basic, bez zobowiązań.” */
export function trialOfferText(): string {
  return `${TRIAL_DAYS} dni okresu próbnego na planie ${trialPlanName()}, bez zobowiązań.`;
}

/** Dopisek na karcie planu innego niż plan okresu próbnego (bez terminu zakupu). */
export const PLAN_AFTER_TRIAL_TEXT = "Do wyboru po okresie próbnym.";
