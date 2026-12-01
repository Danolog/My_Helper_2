/**
 * Wynik powiadomienia klienta o odwołaniu wizyty przez salon — pole
 * `clientNotification` odpowiedzi DELETE /api/appointments/[id] — i wybór
 * wariantu treści. Moduł bez zależności serwerowych: importuje go trasa,
 * moduł wysyłki (`appointment-cancellation-notification.ts`) i teksty panelu.
 */
import type { RescheduleNotificationResult } from "@/lib/reschedule-notification-result";
import type { CancellationDepositVariant } from "@/lib/salon-cancellation";

/**
 * Powód, dla którego trasa nie podjęła wysyłki, o którą prosił salon:
 * `appointment_started` — wizyta już się zaczęła (termin nie jest po „teraz”).
 */
export type CancellationNotificationSkipReason = "appointment_started";

/**
 * Wynik wysyłki — ten sam kształt co przy przeniesieniu (`clientNotification`
 * w API), plus opcjonalny `reason`, gdy salon zaznaczył „Powiadom”, a trasa
 * celowo nie wysłała niczego (oba kanały `skipped`).
 */
export type CancellationNotificationResult = RescheduleNotificationResult & {
  reason?: CancellationNotificationSkipReason;
};

/**
 * Wynik dla „Powiadom” przy wizycie, która już się zaczęła: wiadomość
 * o terminie, który minął albo trwa, nie wychodzi; panel mówi salonowi dlaczego.
 */
export function appointmentStartedNotificationResult(): CancellationNotificationResult {
  return { notified: false, sms: "skipped", push: "skipped", reason: "appointment_started" };
}

/**
 * Wariant zadatku do TREŚCI powiadomienia (nie do logiki zwrotu). Zadatek
 * online, którego automatyczny zwrot się nie udał (wyjątek albo
 * `success: false`, także zwrot częściowy), dostaje zdanie jak przy zadatku
 * wpłaconym do salonu: „skontaktuj się z salonem”, bez obietnicy, że
 * pieniądze same wrócą. Pozostałe warianty bez zmian.
 */
export function notificationDepositVariant(
  variant: CancellationDepositVariant,
  refundFailed: boolean
): CancellationDepositVariant {
  return variant === "online" && refundFailed ? "manual" : variant;
}
