/**
 * Atrapa `@/lib/plan-access` z wyłączonym przełącznikiem planów
 * (`PLAN_TIERS_ENFORCED = false`): każdy salon ma zakres Pro, a recepcja jest
 * w rezerwacji jak przed planami.
 *
 * Dla testów tras, które sprawdzają coś innego niż plan (izolacja salonu, strefa
 * czasu, kształt odpowiedzi, moduły zamrożone) i których atrapy bazy nie
 * podają subskrypcji salonu. Bez niej bramka planu widziałaby salon bez
 * subskrypcji (zakres Basic) i odpowiadała 403 przed logiką, którą test
 * sprawdza. Zakres Basic i Pro tych tras sprawdzają testy bramek
 * (`inventory-plan-gate`, `plan-gate-promotions`, `plan-gate-reports`,
 * `employees-plan-limit`, `salon-modules-plan`, `reception-not-bookable`)
 * przy włączonym przełączniku.
 *
 * Użycie (fabryka `vi.mock` nie widzi importów pliku testu):
 *
 *   vi.mock("@/lib/plan-access", async (importOriginal) =>
 *     (await import("../helpers/plan-tiers-off")).planAccessWithTiersOff(importOriginal),
 *   );
 */
import type * as PlanAccess from "@/lib/plan-access";

export async function planAccessWithTiersOff(
  importOriginal: <T = unknown>() => Promise<T>,
): Promise<typeof PlanAccess> {
  const actual = await importOriginal<typeof PlanAccess>();
  return { ...actual, PLAN_TIERS_ENFORCED: false };
}
