/**
 * Role pracowników, którzy nie wykonują usług (nie są „wykonawcą”). Formularz
 * „Dodaj pracownika” zapisuje recepcję jako "reception", starsze dane jako
 * "receptionist" — kod musi znać obie wartości. Moduł bez zależności
 * serwerowych: korzysta z niego trasa pracowników i kreator w przeglądarce.
 */
export const NON_PROVIDER_ROLES: readonly string[] = ["receptionist", "reception"];

/** Czy rola wykonuje usługi (brak roli = domyślna "employee"). */
export function isServiceProviderRole(role: string | null | undefined): boolean {
  return !NON_PROVIDER_ROLES.includes(role ?? "employee");
}
