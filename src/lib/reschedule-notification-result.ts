/**
 * Wynik powiadomienia klienta o przeniesieniu wizyty — pole `clientNotification`
 * odpowiedzi PUT /api/appointments/[id] i tekst komunikatu w kalendarzu.
 * Moduł bez zależności serwerowych: importuje go trasa i komponenty klienta.
 */

/**
 * Stan jednego kanału:
 * - `sent` — wiadomość przyjęta (SMS przez dostawcę albo symulację poza
 *   hostingiem, push dostarczony na co najmniej jedno urządzenie);
 * - `skipped` — kanał nie dotyczy (SMS wyłączony flagą RESCHEDULE_SMS_ENABLED,
 *   brak numeru, numer testowy, brak dostawcy SMS na hostingu, brak konta
 *   ze zweryfikowanym e-mailem, brak subskrypcji, moduł push wyłączony);
 * - `failed` — próba wysyłki nie powiodła się.
 */
export type RescheduleChannelStatus = "sent" | "skipped" | "failed";

export interface RescheduleNotificationResult {
  /** Co najmniej jeden kanał ma stan `sent`. */
  notified: boolean;
  sms: RescheduleChannelStatus;
  push: RescheduleChannelStatus;
}

/** Komunikat, gdy żaden kanał nie wysłał powiadomienia. */
export const RESCHEDULE_NOTIFICATION_FAILED_TEXT = "Nie udało się wysłać powiadomienia do klienta";

/**
 * Opis do komunikatu „Wizyta została przeniesiona” zgodny z faktycznym wynikiem
 * wysyłki. `undefined`, gdy powiadomienia nie zamówiono albo trasa go nie
 * podjęła (wizyta bez klienta, termin bez zmian) — komunikat nie obiecuje
 * wtedy niczego.
 */
export function rescheduleNotificationDescription(
  requested: boolean,
  result: RescheduleNotificationResult | null | undefined
): string | undefined {
  if (!requested || !result) return undefined;
  if (!result.notified) return RESCHEDULE_NOTIFICATION_FAILED_TEXT;
  const channels = [result.sms === "sent" ? "SMS" : null, result.push === "sent" ? "push" : null].filter(Boolean);
  return `Klient otrzymał powiadomienie o nowym terminie (${channels.join(" i ")})`;
}
