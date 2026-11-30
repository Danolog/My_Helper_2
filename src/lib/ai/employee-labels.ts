/**
 * Etykiety pracowników w tekście wysyłanym do modelu (asystent salonu i czat
 * trendów). Osobny moduł bez zależności serwerowych, żeby z tej samej zasady
 * korzystały wszystkie funkcje AI bez importu całego asystenta.
 */

import { firstNameForReply } from "@/lib/ai/client-context";

/** Etykieta pracownika bez imienia w danych salonu dla modelu. */
export const EMPLOYEE_FALLBACK_LABEL = "Pracownik";

export interface EmployeeNameInput {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
}

/**
 * Etykiety pracowników w danych salonu wysyłanych do modelu (ta sama
 * kolejność co wejście). Etykieta to pierwszy wyraz imienia; gdy na liście
 * dwie lub więcej osób mają to samo pierwsze imię (bez rozróżniania wielkości
 * liter), każda z nich dostaje dodatkowo inicjał nazwiska z kropką
 * („Anna K.”). Pełne nazwisko nie trafia do etykiety. Brak imienia daje
 * `EMPLOYEE_FALLBACK_LABEL`.
 */
export function employeeLabelsForModel(
  people: readonly EmployeeNameInput[],
): string[] {
  const firstNames = people.map((p) => firstNameForReply(p));
  const counts = new Map<string, number>();
  for (const name of firstNames) {
    if (!name) continue;
    const key = name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return people.map((p, i) => {
    const name = firstNames[i];
    if (!name) return EMPLOYEE_FALLBACK_LABEL;
    if ((counts.get(name.toLowerCase()) ?? 0) < 2) return name;
    const lastName = typeof p.lastName === "string" ? p.lastName.trim() : "";
    const initial = Array.from(lastName)[0];
    return initial ? `${name} ${initial.toUpperCase()}.` : name;
  });
}
