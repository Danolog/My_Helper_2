/**
 * Czy z salonu może wyjść powiadomienie do klientki (push, przypomnienie SMS).
 *
 * - Push: moduł `pushNotifications` salonu włączony (`getSalonModules`) i salon z pełnym
 *   dostępem wg subskrypcji (`readSalonWriteAccess`). Przełącznik modułu w ustawieniach nie
 *   tylko chowa interfejs: `sendPushNotification` sprawdza tę bramkę przy każdej wysyłce
 *   z `salonId`, a crony przypomnień push odsiewają salony przed wyborem wizyt.
 * - Przypomnienie SMS (cron 1h): salon z pełnym dostępem. Salon tylko do odczytu (okres próbny
 *   po terminie, subskrypcja nieaktywna) nie wysyła przypomnień, tak jak nie przyjmuje
 *   rezerwacji online (decyzja D2).
 *
 * Fail-closed: błąd odczytu modułów daje stan domyślny (push wyłączony), błąd odczytu dostępu
 * daje tryb inny niż pełny — w obu przypadkach nic nie wychodzi.
 */
import { logger } from "@/lib/logger";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { getSalonModules } from "@/lib/server/modules";

/** Powód wstrzymania wysyłki z salonu. */
export type SalonDeliveryBlock = "module_disabled" | "read_only";

/** `null`, gdy salon może wysłać push; inaczej powód. Moduł najpierw: wyłączony nie czyta dostępu. */
export async function pushSalonBlock(salonId: string): Promise<SalonDeliveryBlock | null> {
  const modules = await getSalonModules(salonId);
  if (!modules.pushNotifications) return "module_disabled";
  return smsReminderSalonBlock(salonId);
}

/** `null`, gdy salon może wysłać przypomnienie SMS; `"read_only"` bez pełnego dostępu. */
export async function smsReminderSalonBlock(salonId: string): Promise<SalonDeliveryBlock | null> {
  const access = await readSalonWriteAccess(salonId);
  return access.mode === "full" ? null : "read_only";
}

/**
 * Dzieli salony crona przypomnień na te, z których wysyłka może wyjść, i pominięte (log z id
 * salonu i powodem, bez danych osób). Salony po kolei, jak przebieg wygasania bonów: cron ma
 * czas, pula połączeń nie dostaje naraz zapytania na każdy salon.
 */
export async function splitSalonsForReminders(
  reminder: string,
  salonIds: readonly string[],
  block: (salonId: string) => Promise<SalonDeliveryBlock | null>
): Promise<{ allowedSalonIds: string[]; skippedSalons: number }> {
  const allowedSalonIds: string[] = [];
  let skippedSalons = 0;
  for (const salonId of salonIds) {
    const reason = await block(salonId);
    if (reason === null) {
      allowedSalonIds.push(salonId);
      continue;
    }
    skippedSalons++;
    logger.info("Reminders skipped for salon", { reminder, salonId, reason });
  }
  return { allowedSalonIds, skippedSalons };
}
