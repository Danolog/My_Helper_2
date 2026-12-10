"use client";

import { createContext, useContext, useMemo } from "react";
import { useSubscription } from "@/hooks/use-subscription";
import { planAllows, type PlanFeature, type PlanScope } from "@/lib/plan-access";

/**
 * Zakres planu salonu w panelu (Basic / Pro). Liczy go serwer: pole
 * `planScope` (i `employeeLimit`) w `GET /api/subscriptions/current`, ta sama
 * reguła co bramka planu tras. Interfejs zakresu nie liczy.
 *
 * - `loading` — odpowiedź jeszcze nie przyszła;
 * - `known` — serwer podał zakres;
 * - `unknown` — błąd odczytu albo konto bez karty planu (trasa jest tylko dla
 *   właściciela salonu, pracownik i recepcja dostają 404), także brak
 *   dostawcy nad komponentem.
 *
 * Ukrywamy funkcje tylko przy zakresie `known`. W czasie ładowania i przy
 * błędzie panel wygląda jak przed planami: `useSubscription` podaje wtedy
 * `basic` (fail-closed dla dostępu), a ukrycie na tej podstawie migałoby
 * salonowi Pro i chowało moduły pracownikom. Dostępu pilnuje serwer.
 * Przy wyłączonym przełączniku planów serwer zawsze podaje `pro`.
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

/** Stan zakresu z wyniku `useSubscription` (reguła w opisie `PlanScopeState`). */
export function planScopeStateFrom(subscription: {
  loading: boolean;
  error: string | null;
  planScope: PlanScope;
  employeeLimit: number | null;
}): PlanScopeState {
  if (subscription.loading) return { status: "loading", planScope: null, employeeLimit: null };
  if (subscription.error !== null) return UNKNOWN_PLAN_SCOPE;
  return { status: "known", planScope: subscription.planScope, employeeLimit: subscription.employeeLimit };
}

/** Dostawca z gotowym stanem (layout przez `PlanScopeProvider`, testy wprost). */
export function PlanScopeStateProvider({ value, children }: { value: PlanScopeState; children: React.ReactNode }) {
  return <PlanScopeContext.Provider value={value}>{children}</PlanScopeContext.Provider>;
}

/** Jeden odczyt karty planu dla całego panelu (menu, paleta, bramki stron). */
export function PlanScopeProvider({ children }: { children: React.ReactNode }) {
  const { loading, error, planScope, employeeLimit } = useSubscription();
  const value = useMemo(
    () => planScopeStateFrom({ loading, error, planScope, employeeLimit }),
    [loading, error, planScope, employeeLimit]
  );
  return <PlanScopeStateProvider value={value}>{children}</PlanScopeStateProvider>;
}

export function usePlanScopeState(): PlanScopeState {
  return useContext(PlanScopeContext);
}

/** Zakres planu, gdy serwer go podał; null w czasie ładowania i przy błędzie. */
export function usePlanScope(): PlanScope | null {
  return useContext(PlanScopeContext).planScope;
}

/**
 * Dostępność funkcji planu w panelu:
 * - `available` — plan ją daje albo zakresu nie znamy (błąd, konto bez karty planu);
 * - `pro-only` — serwer podał zakres bez tej funkcji (Basic);
 * - `checking` — zakres się ładuje: strona czeka z zapytaniami do tras funkcji.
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
