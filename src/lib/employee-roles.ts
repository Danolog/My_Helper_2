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
