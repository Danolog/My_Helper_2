/**
 * Atrapa `@/lib/server/bookable-staff` dla testów listy oczekujących, które
 * sprawdzają coś innego niż regułę recepcji (kolizje, zadatek, blokada klienta,
 * strefa czasu, brama salonu): osoba z oferty albo ze zwolnionego terminu
 * przyjmuje klientów (rola wykonawcy, nie recepcja).
 *
 * To NIE jest wyłączenie planów: `PLAN_TIERS_ENFORCED` zostaje włączony, więc
 * `waiting-list.ts` przechodzi ścieżką sprawdzenia roli (przez
 * `forSalon(...).raw`), a podmieniony jest tylko wynik odczytu roli. Atrapy bazy
 * tych plików układają odpowiedzi `select` w kolejce i nie znają zapytania
 * o rolę; bez tej atrapy rola czytałaby cudzą odpowiedź z kolejki.
 *
 * Regułę recepcji (odmowa przyjęcia oferty, brak powiadomień o terminie
 * recepcji, błąd odczytu roli) sprawdza `waiting-list-reception.test.ts`,
 * a na prawdziwej bazie `pg/reception-not-bookable.pg.test.ts`.
 *
 * Użycie (fabryka `vi.mock` nie widzi importów pliku testu):
 *
 *   vi.mock("@/lib/server/bookable-staff", async (importOriginal) =>
 *     (await import("../helpers/waiting-list-provider")).bookableStaffWithProvider(importOriginal),
 *   );
 */
import type * as BookableStaff from "@/lib/server/bookable-staff";

export async function bookableStaffWithProvider(
  importOriginal: <T = unknown>() => Promise<T>,
): Promise<typeof BookableStaff> {
  const actual = await importOriginal<typeof BookableStaff>();
  return { ...actual, employeeTakesBookings: async () => true };
}
