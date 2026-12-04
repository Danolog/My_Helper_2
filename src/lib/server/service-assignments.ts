/**
 * Przypisania usług do pracowników (tabela employee_services) zakładane
 * automatycznie przy tworzeniu usługi albo pracownika.
 *
 * Rezerwacja online pokazuje przy usłudze tylko przypisanych, aktywnych
 * pracowników. Usługa bez przypisań jest więc niewidoczna dla klientek,
 * a salon jednoosobowy (główny klient) nie wie, że musi ją jeszcze przypisać.
 * Gdy w salonie jest dokładnie jedna osoba wykonująca usługi, nie ma czego
 * wybierać — przypisujemy usługę do niej.
 *
 * Recepcja nie wykonuje usług, więc nie liczy się jako „jedyny pracownik”:
 * salon z jedną stylistką i recepcją to ten sam przypadek co salon jednoosobowy.
 *
 * Funkcje działają na transakcji z forSalon(salonId).raw(...), żeby zapis
 * usługi/pracownika i przypisania był atomowy i szedł pod RLS salonu.
 */
import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { employeeServices, employees, services } from "@/lib/schema";
import type { forSalon } from "@/lib/server/repository";

/** Transakcja przekazywana przez forSalon(salonId).raw(...). */
export type SalonTx = Parameters<Parameters<ReturnType<typeof forSalon>["raw"]>[0]>[0];

/**
 * Role pracowników, którzy nie wykonują usług (nie są „wykonawcą”). Formularz
 * „Dodaj pracownika” zapisuje recepcję jako "reception", starsze dane jako
 * "receptionist" — kod musi znać obie wartości.
 */
export const NON_PROVIDER_ROLES: readonly string[] = ["receptionist", "reception"];

/**
 * Id jedynego aktywnego pracownika wykonującego usługi albo null, gdy takich
 * osób jest 0 lub więcej niż 1. Limit 2 wystarcza do rozróżnienia przypadków.
 */
export async function findSoleActiveProviderId(
  tx: SalonTx,
  salonId: string
): Promise<string | null> {
  const providers = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(
      and(
        eq(employees.salonId, salonId),
        eq(employees.isActive, true),
        notInArray(employees.role, [...NON_PROVIDER_ROLES])
      )
    )
    .limit(2);
  return providers.length === 1 ? (providers[0]?.id ?? null) : null;
}

/**
 * Które z podanych id to pracownicy tego salonu. Jawne przypisania z żądania
 * muszą wskazywać wyłącznie pracowników salonu z sesji.
 */
export async function findSalonEmployeeIds(
  tx: SalonTx,
  salonId: string,
  employeeIds: string[]
): Promise<Set<string>> {
  if (employeeIds.length === 0) return new Set();
  const rows = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.salonId, salonId), inArray(employees.id, employeeIds)));
  return new Set(rows.map((row) => row.id));
}

/** Zapis przypisań jednej usługi do podanych pracowników (jeden insert). */
export async function assignServiceToEmployees(
  tx: SalonTx,
  serviceId: string,
  employeeIds: string[]
): Promise<void> {
  if (employeeIds.length === 0) return;
  await tx
    .insert(employeeServices)
    .values(employeeIds.map((employeeId) => ({ employeeId, serviceId })));
}

/**
 * Przypisuje pracownikowi wszystkie usługi salonu, które nie mają żadnego
 * przypisania. Usługi przypisane już komukolwiek (także nieaktywnemu
 * pracownikowi) zostają bez zmian — to były świadome decyzje salonu.
 * Zwraca liczbę przypisanych usług.
 */
export async function assignUnstaffedServicesToEmployee(
  tx: SalonTx,
  salonId: string,
  employeeId: string
): Promise<number> {
  const unstaffed = await tx
    .select({ id: services.id })
    .from(services)
    .leftJoin(employeeServices, eq(employeeServices.serviceId, services.id))
    .where(and(eq(services.salonId, salonId), isNull(employeeServices.serviceId)));
  const serviceIds = unstaffed.map((row) => row.id);
  if (serviceIds.length === 0) return 0;
  await tx
    .insert(employeeServices)
    .values(serviceIds.map((serviceId) => ({ employeeId, serviceId })));
  return serviceIds.length;
}
