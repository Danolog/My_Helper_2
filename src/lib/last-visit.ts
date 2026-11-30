import { gt, lte, sql, type SQL } from "drizzle-orm";
import { appointments } from "@/lib/schema";

/**
 * Status wizyty, która się nie odbędzie albo się nie odbyła: anulowana
 * (`cancelled`) albo nieobecność (`no_show` — termin był, klientka nie
 * przyszła). Tym samym zapisem co w analizach AI (alerts, suggestions,
 * weekly-recommendations).
 */
function notCancelledCondition(): SQL {
  return sql`${appointments.status} NOT IN ('cancelled', 'no_show')`;
}

/**
 * Warunek „wizyta się odbyła” do liczenia ostatniej wizyty klientki
 * (MAX(start_time) po kliencie): termin nie później niż `now` i status inny
 * niż anulowana albo nieobecność. Bez niego umówiona przyszła wizyta albo
 * świeżo anulowana wyglądała jak ostatnia wizyta.
 *
 * Warunek salonu (`appointments.salon_id`) dokłada wołający — kontrakt
 * `forSalon().raw()` wymaga go jawnie w każdym zapytaniu.
 */
export function pastVisitCondition(now: Date): SQL {
  // Szablon sql zamiast and(): and() ma typ SQL | undefined, a tu oba
  // warunki są zawsze. lte() zostaje, by Date szła przez mapowanie kolumny.
  return sql`(${lte(appointments.startTime, now)} and ${notCancelledCondition()})`;
}

/**
 * Warunek „wizyta umówiona na przyszłość”: termin po `now` i status inny niż
 * anulowana albo nieobecność. Klientka z taką wizytą nie jest nieaktywna,
 * nawet gdy ostatnia odbyta wizyta była dawno albo nie było żadnej.
 *
 * Warunek salonu i klientki dokłada wołający (kontrakt `forSalon().raw()`).
 */
export function upcomingVisitCondition(now: Date): SQL {
  return sql`(${gt(appointments.startTime, now)} and ${notCancelledCondition()})`;
}

/**
 * Górna granica filtra „ostatnia wizyta do dnia X” obejmująca cały dzień X:
 * dla daty `RRRR-MM-DD` zwraca następny dzień, z którym porównujemy ostro
 * (`< następny dzień 00:00`). Samo `<= X` to `<= X 00:00`, czyli bez wizyt
 * z dnia X. Dla innego zapisu albo nieistniejącej daty zwraca null — wtedy
 * wołający porównuje wartość tak jak przyszła.
 */
export function dayAfter(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const day = new Date(`${date}T00:00:00.000Z`);
  // Data spoza kalendarza (np. 2026-02-30) przesuwa się w Date na inny dzień.
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return null;
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}
