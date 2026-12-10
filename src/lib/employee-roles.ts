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

/** Rola recepcji, którą zapisuje formularz dodania osoby. */
export const RECEPTION_ROLE = "reception" satisfies EmployeeRole;

/** Role do wyboru w formularzu „Dodaj pracownika” (kolejność opcji). */
export const ADD_EMPLOYEE_FORM_ROLES = ["employee", "owner", RECEPTION_ROLE] as const satisfies readonly EmployeeRole[];

/** Rola do wyboru w formularzu dodania osoby. */
export type AddEmployeeFormRole = (typeof ADD_EMPLOYEE_FORM_ROLES)[number];

const ADD_EMPLOYEE_PATH = "/dashboard/employees/add";

/** Parametr adresu formularza dodania osoby z rolą ustawioną z góry. */
export const ADD_EMPLOYEE_ROLE_PARAM = "role";

/** Adres formularza dodania osoby; z `role` formularz otwiera się z tą rolą (np. „Dodaj recepcję”). */
export function addEmployeeHref(role?: AddEmployeeFormRole): string {
  return role ? `${ADD_EMPLOYEE_PATH}?${ADD_EMPLOYEE_ROLE_PARAM}=${encodeURIComponent(role)}` : ADD_EMPLOYEE_PATH;
}

/**
 * Rola formularza z parametru adresu: tylko wartość z `ADD_EMPLOYEE_FORM_ROLES`
 * (dokładnie, bez zmiany wielkości liter); inaczej `null` i formularz zostaje
 * przy roli domyślnej.
 */
export function addEmployeeFormRole(value: string | null | undefined): AddEmployeeFormRole | null {
  return (ADD_EMPLOYEE_FORM_ROLES as readonly string[]).includes(value ?? "") ? (value as AddEmployeeFormRole) : null;
}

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

/** Komunikat panelu, gdy ktoś wskazuje recepcję jako wykonawcę wizyty (klik w kolumnę, przeciągnięcie). */
export const RECEPTION_TAKES_NO_BOOKINGS_MESSAGE = "Recepcja nie przyjmuje wizyt. Wybierz osobę, która przyjmuje klientów.";

/**
 * Czy osoba z listy nie przyjmuje wizyt (`canTakeBookings`). Osoba spoza listy
 * albo brak osoby → `false`: panel jej nie zna, a wizytę i tak sprawdza serwer.
 * Kalendarz pyta o to przy kliknięciu w kolumnę i przy upuszczeniu wizyty.
 */
export function refusesBookings(
  list: readonly { id: string; role?: string | null }[],
  employeeId: string | null | undefined
): boolean {
  if (!employeeId) return false;
  const employee = list.find((emp) => emp.id === employeeId);
  return employee ? !canTakeBookings(employee.role) : false;
}

/**
 * Wybór wykonawcy w formularzu po wczytaniu listy osób do wyboru: wybór spoza
 * listy (np. recepcja z kolumny kalendarza) → pusty. Bez tego pole wyboru
 * wyglądałoby na puste, a formularz wysłałby ukrytą wartość.
 */
export function bookableSelection(selectedId: string, list: readonly { id: string }[]): string {
  return list.some((emp) => emp.id === selectedId) ? selectedId : "";
}
