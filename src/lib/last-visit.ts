import { and, lte, sql, type SQL } from "drizzle-orm";
import { appointments } from "@/lib/schema";

/**
 * Warunek „wizyta się odbyła” do liczenia ostatniej wizyty klientki
 * (MAX(start_time) po kliencie): termin nie później niż `now` i status inny
 * niż anulowana (`cancelled`) albo nieobecność (`no_show` — termin był,
 * klientka nie przyszła). Bez niego umówiona przyszła wizyta albo świeżo
 * anulowana wyglądała jak ostatnia wizyta.
 *
 * Wykluczenie statusów tym samym zapisem co w analizach AI (alerts,
 * suggestions, weekly-recommendations).
 *
 * Warunek salonu (`appointments.salon_id`) dokłada wołający — kontrakt
 * `forSalon().raw()` wymaga go jawnie w każdym zapytaniu.
 */
export function pastVisitCondition(now: Date): SQL | undefined {
  return and(
    lte(appointments.startTime, now),
    sql`${appointments.status} NOT IN ('cancelled', 'no_show')`
  );
}
