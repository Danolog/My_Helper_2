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
 * (`PUT /api/employees/[id]`, `employee-assignments`, `POST /api/services`),
 * lista oczekujących (`employeeTakesBookings` w `src/lib/waiting-list.ts`:
 * oferta zwolnionego terminu i jej przyjęcie) oraz wybór wykonawcy w panelu
 * (`bookableEmployees` z `@/lib/employee-roles`).
 */
import { NextResponse } from "next/server";
import { and, eq, notInArray, type SQL } from "drizzle-orm";
import { NON_PROVIDER_ROLES, canTakeBookings, receptionExcludedFromBooking } from "@/lib/employee-roles";
import { NON_PROVIDER_SERVICES_CODE } from "@/lib/plan-access";
import { employees } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";

// Reguła roli żyje w `@/lib/employee-roles` (bez zależności serwerowych), żeby
// panel filtrował wybór wykonawcy tą samą funkcją; tu ją udostępniamy trasom.
export { canTakeBookings, receptionExcludedFromBooking, NON_PROVIDER_SERVICES_CODE };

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
 * Warunek `employees.role NOT IN (recepcja)` do zapytań o osoby do rezerwacji;
 * `undefined` przy wyłączonym przełączniku (`and(...)` go pomija).
 */
export function bookableRoleCondition(): SQL | undefined {
  return receptionExcludedFromBooking() ? notInArray(employees.role, [...NON_PROVIDER_ROLES]) : undefined;
}

/**
 * Czy osoba salonu może dostać wizytę (`canTakeBookings` dla jej roli),
 * odczytane w transakcji wołającego (`forSalon(salonId).raw`). Osoby nie ma
 * w salonie → `false`. Wołający pyta tylko przy włączonym przełączniku
 * (`receptionExcludedFromBooking`) — przy wyłączonym bez odczytu.
 */
export async function employeeTakesBookings(tx: DbTx, salonId: string, employeeId: string): Promise<boolean> {
  const [row] = await tx
    .select({ role: employees.role })
    .from(employees)
    .where(and(eq(employees.id, employeeId), eq(employees.salonId, salonId)))
    .limit(1);
  return row !== undefined && canTakeBookings(row.role);
}

/** 400 `NON_PROVIDER_SERVICES`: usługi dla roli nieprzyjmującej klientów. */
export function nonProviderServicesResponse(): NextResponse<NonProviderServicesBody> {
  return NextResponse.json(
    { success: false, code: NON_PROVIDER_SERVICES_CODE, error: NON_PROVIDER_SERVICES_MESSAGE },
    { status: 400 }
  );
}
