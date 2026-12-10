import { PLAN_TIERS_ENFORCED } from "@/lib/plan-access";

/**
 * Role pracowników, którzy nie wykonują usług (nie są „wykonawcą”). Formularz
 * „Dodaj pracownika” zapisuje recepcję jako "reception", starsze dane jako
 * "receptionist" — kod musi znać obie wartości. Moduł bez zależności
 * serwerowych: korzysta z niego trasa pracowników i kreator w przeglądarce.
 */
export const NON_PROVIDER_ROLES: readonly string[] = ["receptionist", "reception"];

/**
 * Wszystkie role, które panel zapisuje w `employees.role` (formularz dodania:
 * "reception", edycja: "receptionist" — obie to recepcja). Walidacja Zod tras
 * pracowników przyjmuje tylko te wartości: rola spoza listy byłaby osobą
 * przyjmującą klientów, której reguły limitu i rezerwacji nie znają.
 */
export const EMPLOYEE_ROLES = ["owner", "employee", "receptionist", "reception"] as const;

/** Rola pracownika z listy `EMPLOYEE_ROLES`. */
export type EmployeeRole = (typeof EMPLOYEE_ROLES)[number];

/** Czy rola wykonuje usługi (brak roli = domyślna "employee"). */
export function isServiceProviderRole(role: string | null | undefined): boolean {
  return !NON_PROVIDER_ROLES.includes(role ?? "employee");
}

/**
 * Czy recepcja jest wykluczona z rezerwacji (serwer: `@/lib/server/bookable-staff`,
 * panel: `bookableEmployees`). Reguła wchodzi razem z planami
 * (`PLAN_TIERS_ENFORCED`). Czytane przy każdym wywołaniu (nie stała modułu),
 * żeby test mógł przełączyć przełącznik atrapą.
 */
export function receptionExcludedFromBooking(): boolean {
  return PLAN_TIERS_ENFORCED;
}

/** Czy osoba z tą rolą może mieć wizyty, wolne terminy i usługi. */
export function canTakeBookings(role: string | null | undefined): boolean {
  return !receptionExcludedFromBooking() || isServiceProviderRole(role);
}

/**
 * Osoby, które panel proponuje jako wykonawcę wizyty (nowa wizyta, edycja,
 * rezerwacja z panelu, preferencja na liście oczekujących): bez recepcji przy
 * włączonym przełączniku planów — serwer i tak odrzuci wizytę u niej. Przy
 * wyłączonym przełączniku lista bez zmian.
 *
 * `keepEmployeeId`: obecny wykonawca edytowanej wizyty zostaje na liście
 * (wizyta umówiona wcześniej u recepcji; edycja bez zmiany wykonawcy przechodzi).
 */
export function bookableEmployees<T extends { id: string; role?: string | null }>(
  list: readonly T[],
  keepEmployeeId?: string | null
): T[] {
  return list.filter((emp) => canTakeBookings(emp.role) || (keepEmployeeId != null && emp.id === keepEmployeeId));
}
