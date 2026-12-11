"use client";

import { createContext, useContext, useMemo } from "react";
import { employeeLimitFor, planAllows, type PlanFeature, type PlanScope } from "@/lib/plan-access";

/**
 * Zakres planu salonu w panelu (Basic / Pro). Liczy go serwer w layoucie
 * panelu (`getSalonPlanScope` — ta sama reguła co bramka planu tras) dla
 * każdej roli, także pracownika i recepcji, i podaje go od pierwszego renderu.
 * Interfejs zakresu nie liczy i nie czeka na kartę planu
 * (`/api/subscriptions/current` jest tylko dla właściciela). Do przeglądarki
 * idzie sam zakres, bez danych rozliczeniowych.
 *
 * - `known` — serwer podał zakres (przy błędzie odczytu subskrypcji serwer
 *   daje `basic` przy włączonym przełączniku planów — jak bramki tras);
 * - `unknown` — brak salonu w kontekście albo brak dostawcy nad komponentem:
 *   panel wygląda jak przed planami, dostępu i tak pilnuje serwer;
 * - `loading` — stan pośredni dla komponentów bez wartości z serwera (testy);
 *   layout go nie podaje.
 *
 * Przy wyłączonym przełączniku planów serwer zawsze podaje `pro`. Po zmianie
 * planu zakres odświeża się z layoutem (nowe wejście do panelu, powrót ze
 * Stripe, `router.refresh()`).
 */
export type PlanScopeState = {
  status: "loading" | "known" | "unknown";
  /** Zakres z serwera; tylko przy `status === "known"`, inaczej null. */
  planScope: PlanScope | null;
  /** Limit osób przyjmujących klientów (`null` = bez limitu albo zakres nieznany). */
  employeeLimit: number | null;
};

const UNKNOWN_PLAN_SCOPE: PlanScopeState = { status: "unknown", planScope: null, employeeLimit: null };

const PlanScopeContext = createContext<PlanScopeState>(UNKNOWN_PLAN_SCOPE);

/** Stan zakresu z wartości serwera: `null` → `unknown`, inaczej `known` z limitem osób zakresu. */
export function planScopeStateFrom(planScope: PlanScope | null): PlanScopeState {
  if (planScope === null) return UNKNOWN_PLAN_SCOPE;
  return { status: "known", planScope, employeeLimit: employeeLimitFor(planScope) };
}

/** Dostawca z gotowym stanem (testy, komponenty bez wartości z serwera). */
export function PlanScopeStateProvider({ value, children }: { value: PlanScopeState; children: React.ReactNode }) {
  return <PlanScopeContext.Provider value={value}>{children}</PlanScopeContext.Provider>;
}

/** Zakres planu z layoutu panelu dla całego panelu (menu, paleta, bramki stron). */
export function PlanScopeProvider({ planScope, children }: { planScope: PlanScope | null; children: React.ReactNode }) {
  const value = useMemo(() => planScopeStateFrom(planScope), [planScope]);
  return <PlanScopeStateProvider value={value}>{children}</PlanScopeStateProvider>;
}

export function usePlanScopeState(): PlanScopeState {
  return useContext(PlanScopeContext);
}

/** Zakres planu, gdy serwer go podał; null przy zakresie nieznanym. */
export function usePlanScope(): PlanScope | null {
  return useContext(PlanScopeContext).planScope;
}

/**
 * Dostępność funkcji planu w panelu:
 * - `available` — plan ją daje albo zakresu nie znamy;
 * - `pro-only` — serwer podał zakres bez tej funkcji (Basic);
 * - `checking` — stan `loading` (tylko poza layoutem): strona czeka z zapytaniami do tras funkcji.
 *
 * `feature === null` (strona bez funkcji planu) → zawsze `available`.
 */
export type PlanFeatureState = "available" | "pro-only" | "checking";

export function planFeatureStateFor(state: PlanScopeState, feature: PlanFeature | null): PlanFeatureState {
  if (feature === null) return "available";
  if (state.status === "loading") return "checking";
  if (state.status === "known" && state.planScope !== null && !planAllows(state.planScope, feature)) return "pro-only";
  return "available";
}

export function usePlanFeatureState(feature: PlanFeature | null): PlanFeatureState {
  return planFeatureStateFor(useContext(PlanScopeContext), feature);
}
