/**
 * Kto może być wykonawcą wizyty. Osoba z rolą nieprzyjmującą klientów
 * (recepcja, `NON_PROVIDER_ROLES`) nie ma wolnych terminów, nie dostaje wizyt
 * (panel i rezerwacja online) ani przypisanych usług. Inaczej recepcja — poza
 * limitem osób planu Basic — byłaby trzecią osobą przyjmującą klientów.
 *
 * Reguła dotyczy wszystkich planów, ale wchodzi razem z planami
 * (`PLAN_TIERS_ENFORCED`): dotąd panel pozwalał przypisać recepcji usługi
 * i grafik, a rezerwacja jej nie pomijała, więc salon mógł mieć dziś
 * recepcję z wolnymi terminami. Włączenie przełącznika zmienia to zachowanie
 * w jednym wdrożeniu razem z regulaminem i pomocą.
 *
 * Gdzie: `GET /api/available-slots`, `loadFreeSlots`, lista osób usługi
 * w rezerwacji online, grafiki kalendarza panelu, `assertSalonRefs` z
 * `employeeMustTakeBookings` (wizyta, pakiet, zadatki), przypisanie usług
 * (`PUT /api/employees/[id]`, `employee-assignments`, `POST /api/services`).
 */
import { NextResponse } from "next/server";
import { notInArray, type SQL } from "drizzle-orm";
import { NON_PROVIDER_ROLES, isServiceProviderRole } from "@/lib/employee-roles";
import { PLAN_TIERS_ENFORCED } from "@/lib/plan-access";
import { employees } from "@/lib/schema";

/** Kod 400, gdy żądanie przypisuje usługi osobie z rolą nieprzyjmującą klientów. */
export const NON_PROVIDER_SERVICES_CODE = "NON_PROVIDER_SERVICES";

/** Komunikat 400 `NON_PROVIDER_SERVICES`. */
export const NON_PROVIDER_SERVICES_MESSAGE =
  "Recepcja nie wykonuje usług. Odznacz usługi albo zmień rolę na osobę przyjmującą klientów.";

/** Treść 400 `NON_PROVIDER_SERVICES`. */
export type NonProviderServicesBody = {
  success: false;
  code: typeof NON_PROVIDER_SERVICES_CODE;
  error: string;
};

/**
 * Czy recepcja jest wykluczona z rezerwacji. Czytane przy każdym wywołaniu
 * (nie stała modułu), żeby test mógł przełączyć `PLAN_TIERS_ENFORCED` atrapą.
 */
export function receptionExcludedFromBooking(): boolean {
  return PLAN_TIERS_ENFORCED;
}

/**
 * Warunek `employees.role NOT IN (recepcja)` do zapytań o osoby do rezerwacji;
 * `undefined` przy wyłączonym przełączniku (`and(...)` go pomija).
 */
export function bookableRoleCondition(): SQL | undefined {
  return receptionExcludedFromBooking() ? notInArray(employees.role, [...NON_PROVIDER_ROLES]) : undefined;
}

/** Czy osoba z tą rolą może mieć wizyty, wolne terminy i usługi. */
export function canTakeBookings(role: string | null | undefined): boolean {
  return !receptionExcludedFromBooking() || isServiceProviderRole(role);
}

/** 400 `NON_PROVIDER_SERVICES`: usługi dla roli nieprzyjmującej klientów. */
export function nonProviderServicesResponse(): NextResponse<NonProviderServicesBody> {
  return NextResponse.json(
    { success: false, code: NON_PROVIDER_SERVICES_CODE, error: NON_PROVIDER_SERVICES_MESSAGE },
    { status: 400 }
  );
}
