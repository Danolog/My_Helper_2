import { and, eq } from "drizzle-orm";
import { isModuleFrozen } from "@/lib/features";
import { logger } from "@/lib/logger";
import { NO_SUBSCRIPTIONS_ERROR, sendPushNotification } from "@/lib/push";
import type { CancellationNotificationResult } from "@/lib/cancellation-notification-result";
import type { RescheduleChannelStatus } from "@/lib/reschedule-notification-result";
import { toErrorIdentity } from "@/lib/safe-error";
import type { CancellationDepositVariant } from "@/lib/salon-cancellation";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { clients, salons, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  SMS_PROVIDER_UNAVAILABLE_ERROR,
  sendAppointmentCancelledSms,
} from "@/lib/sms";
import { ownerTextForPush, PUSH_SALON_NAME_MAX } from "@/lib/waiting-list-message";

/**
 * Powiadomienie klienta o odwołaniu wizyty przez salon (DELETE
 * /api/appointments/[id]). Kanały jak przy przeniesieniu
 * (`appointment-reschedule-notification.ts`): push na konto klienta ze
 * zweryfikowanym e-mailem i — tylko przy `CANCELLATION_SMS_ENABLED=true` — SMS
 * na numer z kartoteki (SMS kosztuje salon; włączenie po przejściu na nowego
 * dostawcę SMS to decyzja właściciela, więc domyślnie kanał jest wyłączony).
 * Wołane po zatwierdzonym anulowaniu, poza transakcją: żaden błąd stąd nie
 * wychodzi do trasy — wynik kanałów wraca w `CancellationNotificationResult`,
 * a w logu zostają tylko stany kanałów i identyfikator wizyty (bez numeru,
 * e-maila i treści). Historię wysyłki zapisują `sendSms` i
 * `sendPushNotification` (`notifications`: sent/failed), ten moduł nie dopisuje
 * własnych wierszy.
 */

/** Stan jednego kanału — ten sam co przy przeniesieniu wizyty. */
export type CancellationChannelStatus = RescheduleChannelStatus;

/** Wynik wysyłki (`clientNotification` w API) — definicja w module bez zależności serwerowych. */
export type {
  CancellationNotificationResult,
  CancellationNotificationSkipReason,
} from "@/lib/cancellation-notification-result";

/** Wartość `CANCELLATION_SMS_ENABLED`, przy której wychodzi SMS o odwołaniu. */
export const CANCELLATION_SMS_ENABLED_VALUE = "true";

/**
 * Kanał SMS powiadomienia o odwołaniu. Włączony wyłącznie przy
 * `CANCELLATION_SMS_ENABLED` równym dokładnie "true"; brak, pusta albo inna
 * wartość = tylko push. Zmiana bez wdrożenia kodu: zmienna usługi.
 */
export function isCancellationSmsEnabled(): boolean {
  return process.env.CANCELLATION_SMS_ENABLED === CANCELLATION_SMS_ENABLED_VALUE;
}

export interface CancellationNotificationInput {
  salonId: string;
  appointmentId: string;
  clientId: string;
  /** Termin odwołanej wizyty (wiersz spod blokady). */
  startTime: Date;
  /** Wariant zadatku z transakcji anulowania — wybiera zdanie o zwrocie. */
  depositVariant: CancellationDepositVariant;
  depositAmount: number;
}

export interface CancelledPushContent {
  title: string;
  body: string;
}

/**
 * Tytuł i treść push o odwołaniu wizyty (czysta funkcja). Nazwa salonu przez
 * `ownerTextForPush` (polskie znaki zostają, adres pomijany); dzień tygodnia,
 * data i godzina na zegarze salonu (`formatSalonDate`/`formatSalonTime`) — tak samo jak w SMS. Zdanie
 * o zadatku według wariantu, jak w SMS; bez telefonu salonu (push otwiera
 * wizytę w aplikacji, gdzie kontakt do salonu jest na wizytówce).
 */
export function buildAppointmentCancelledPush(params: {
  salonName: string | null | undefined;
  startTime: Date;
  depositVariant: CancellationDepositVariant;
  depositAmount: number;
}): CancelledPushContent {
  const formattedDate = formatSalonDate(params.startTime, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const formattedTime = formatSalonTime(params.startTime);
  const salon = ownerTextForPush(params.salonName ?? "", PUSH_SALON_NAME_MAX);
  const salonPrefix = salon ? `${salon}: ` : "";
  const amount = params.depositAmount.toFixed(2);
  const depositSentence =
    params.depositVariant === "online"
      ? ` Zadatek ${amount} PLN wróci w całości w ciągu 5–10 dni roboczych.`
      : params.depositVariant === "manual"
        ? ` W sprawie zwrotu zadatku ${amount} PLN skontaktuj się z salonem.`
        : " W sprawie nowego terminu skontaktuj się z salonem.";

  return {
    title: "Wizyta odwołana",
    body: `${salonPrefix}Twoja wizyta (${formattedDate}, godz. ${formattedTime}) została odwołana przez salon.${depositSentence}`,
  };
}

/** Dane do wysyłki: kontakt klienta oraz nazwa i telefon salonu, w kontekście salonu z sesji. */
interface Recipient {
  phone: string | null;
  email: string | null;
  salonName: string | null;
  salonPhone: string | null;
}

async function readRecipient(input: CancellationNotificationInput): Promise<Recipient | null> {
  return forSalon(input.salonId).raw(async (tx) => {
    const [client] = await tx
      .select({ phone: clients.phone, email: clients.email })
      .from(clients)
      .where(and(eq(clients.id, input.clientId), eq(clients.salonId, input.salonId)))
      .limit(1);
    if (!client) return null;
    const [salon] = await tx
      .select({ name: salons.name, phone: salons.phone })
      .from(salons)
      .where(eq(salons.id, input.salonId))
      .limit(1);
    return {
      phone: client.phone,
      email: client.email,
      salonName: salon?.name ?? null,
      salonPhone: salon?.phone ?? null,
    };
  });
}

/**
 * Konto klienta do push: tylko ze ZWERYFIKOWANYM e-mailem równym e-mailowi
 * klienta (reguła z src/lib/waiting-list.ts) — konto założone na cudzy adres
 * nie dostaje informacji o wizycie.
 */
async function findVerifiedLinkedUserId(salonId: string, email: string): Promise<string | null> {
  const [linkedUser] = await forSalon(salonId).raw((tx) =>
    tx
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.email, email), eq(user.emailVerified, true)))
      .limit(1)
  );
  return linkedUser?.id ?? null;
}

async function sendSmsChannel(
  input: CancellationNotificationInput,
  recipient: Recipient
): Promise<CancellationChannelStatus> {
  if (!isCancellationSmsEnabled() || !recipient.phone) return "skipped";
  try {
    const result = await sendAppointmentCancelledSms({
      clientPhone: recipient.phone,
      salonName: recipient.salonName,
      salonPhone: recipient.salonPhone,
      startTime: input.startTime,
      depositVariant: input.depositVariant,
      depositAmount: input.depositAmount,
      salonId: input.salonId,
      clientId: input.clientId,
    });
    if (result.success) return "sent";
    // Numer testowy, wyłączony dostawca i brak dostawcy SMS na hostingu to nie błąd tej wysyłki:
    // `sendSms` już to zalogował, wiadomość świadomie nie wychodzi.
    if (
      result.skipped === "test_phone" ||
      result.skipped === "provider_disabled" ||
      result.error === SMS_PROVIDER_UNAVAILABLE_ERROR
    ) {
      return "skipped";
    }
    logger.warn("[Cancellation notification] SMS nie został przyjęty", { appointmentId: input.appointmentId });
    return "failed";
  } catch (error) {
    logger.error("[Cancellation notification] SMS nie wysłany", {
      ...toErrorIdentity(error),
      appointmentId: input.appointmentId,
    });
    return "failed";
  }
}

async function sendPushChannel(
  input: CancellationNotificationInput,
  recipient: Recipient
): Promise<CancellationChannelStatus> {
  if (!recipient.email || isModuleFrozen("pushNotifications")) return "skipped";
  try {
    const linkedUserId = await findVerifiedLinkedUserId(input.salonId, recipient.email);
    if (!linkedUserId) return "skipped";
    const content = buildAppointmentCancelledPush({
      salonName: recipient.salonName,
      startTime: input.startTime,
      depositVariant: input.depositVariant,
      depositAmount: input.depositAmount,
    });
    const result = await sendPushNotification(linkedUserId, {
      title: content.title,
      body: content.body,
      tag: `appointment-cancelled-${input.appointmentId}`,
      data: {
        type: "appointment_cancelled",
        appointmentId: input.appointmentId,
        url: `/appointments/${input.appointmentId}`,
      },
      salonId: input.salonId,
      clientId: input.clientId,
    });
    if (result.success) return "sent";
    if (result.error === NO_SUBSCRIPTIONS_ERROR) return "skipped";
    logger.warn("[Cancellation notification] push nie został dostarczony", { appointmentId: input.appointmentId });
    return "failed";
  } catch (error) {
    logger.error("[Cancellation notification] push nie wysłany", {
      ...toErrorIdentity(error),
      appointmentId: input.appointmentId,
    });
    return "failed";
  }
}

function toResult(sms: CancellationChannelStatus, push: CancellationChannelStatus): CancellationNotificationResult {
  return { notified: sms === "sent" || push === "sent", sms, push };
}

/**
 * Wysyłka powiadomienia o odwołaniu: SMS (za flagą) i push równolegle. Nie
 * rzuca — błąd odczytu danych klienta daje oba kanały `failed`; klient
 * usunięty z kartoteki w międzyczasie — oba `skipped`.
 */
export async function notifyClientAboutCancellation(
  input: CancellationNotificationInput
): Promise<CancellationNotificationResult> {
  let result: CancellationNotificationResult;
  try {
    const recipient = await readRecipient(input);
    if (!recipient) {
      result = toResult("skipped", "skipped");
    } else {
      const [sms, push] = await Promise.all([sendSmsChannel(input, recipient), sendPushChannel(input, recipient)]);
      result = toResult(sms, push);
    }
  } catch (error) {
    logger.error("[Cancellation notification] odczyt danych klienta nie powiódł się", {
      ...toErrorIdentity(error),
      appointmentId: input.appointmentId,
    });
    result = toResult("failed", "failed");
  }
  logger.info("[Cancellation notification] wynik", { appointmentId: input.appointmentId, ...result });
  return result;
}
