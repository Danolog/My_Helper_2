import { and, eq } from "drizzle-orm";
import { isModuleFrozen } from "@/lib/features";
import { logger } from "@/lib/logger";
import { NO_SUBSCRIPTIONS_ERROR, sendPushNotification } from "@/lib/push";
import type {
  RescheduleChannelStatus,
  RescheduleNotificationResult,
} from "@/lib/reschedule-notification-result";
import { toErrorIdentity } from "@/lib/safe-error";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { clients, salons, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  SMS_PROVIDER_UNAVAILABLE_ERROR,
  sendAppointmentRescheduledSms,
} from "@/lib/sms";
import { ownerTextForPush, PUSH_SALON_NAME_MAX } from "@/lib/waiting-list-message";

/**
 * Powiadomienie klienta o przeniesieniu wizyty przez salon (okno przeniesienia
 * w kalendarzu, `notifyClient` w PUT /api/appointments/[id]). Kanały: push na
 * konto klienta ze zweryfikowanym e-mailem (ta sama reguła co lista
 * oczekujących) i — tylko przy `RESCHEDULE_SMS_ENABLED=true` — SMS na numer
 * z kartoteki klienta (SMS kosztuje salon; decyzja o włączeniu należy do
 * właściciela, więc domyślnie kanał jest wyłączony). Wołane po zatwierdzonym
 * zapisie: żaden błąd stąd nie wychodzi do trasy — wynik kanałów wraca
 * w `RescheduleNotificationResult`, a w logu zostają tylko stany kanałów
 * i identyfikator wizyty (bez numeru, e-maila i treści).
 */

/** Statusy wizyty, o której przeniesieniu klient dostaje wiadomość. */
const NOTIFIABLE_STATUSES: ReadonlySet<string> = new Set(["scheduled", "confirmed"]);

/** Wartość `RESCHEDULE_SMS_ENABLED`, przy której wychodzi SMS o przeniesieniu. */
export const RESCHEDULE_SMS_ENABLED_VALUE = "true";

/**
 * Kanał SMS powiadomienia o przeniesieniu. Włączony wyłącznie przy
 * `RESCHEDULE_SMS_ENABLED` równym dokładnie "true"; brak, pusta albo inna
 * wartość = tylko push. Zmiana bez wdrożenia kodu: zmienna usługi.
 */
export function isRescheduleSmsEnabled(): boolean {
  return process.env.RESCHEDULE_SMS_ENABLED === RESCHEDULE_SMS_ENABLED_VALUE;
}

type SlotFields = { startTime: Date | string; employeeId: string | null; clientId: string | null };

/**
 * Klient do powiadomienia o przeniesieniu albo `null`. Termin liczy się jako
 * zmieniony, gdy zapisany wiersz ma inny start albo innego pracownika niż
 * przed zapisem (porównanie wartości — dialog edycji wysyła termin także przy
 * samej zmianie notatki). `null` także gdy:
 * - wizyta nie ma klienta albo jest odwołana/zakończona;
 * - w tym samym zapisie zmienił się klient — nowy klient nie miał tej wizyty,
 *   więc „przeniesiona” go wprowadzi w błąd;
 * - nowy start nie jest w przyszłości (`<= now`) — porządkowanie minionego
 *   grafiku nie powinno wysyłać wiadomości o terminie, który już minął.
 *   Rozstrzyga wyłącznie nowy start: wizyta z przeszłości przeniesiona na
 *   przyszły termin to prawdziwa nadchodząca wizyta, więc klient ją dostaje.
 * `now` jest parametrem, żeby wynik nie zależał od zegara w testach.
 */
export function rescheduledClientId(
  before: SlotFields,
  after: SlotFields & { status: string },
  now: Date
): string | null {
  if (!after.clientId || !NOTIFIABLE_STATUSES.has(after.status)) return null;
  if (after.clientId !== before.clientId) return null;
  if (new Date(after.startTime).getTime() <= now.getTime()) return null;
  const startChanged = new Date(after.startTime).getTime() !== new Date(before.startTime).getTime();
  const employeeChanged = after.employeeId !== before.employeeId;
  return startChanged || employeeChanged ? after.clientId : null;
}

export interface RescheduleNotificationInput {
  salonId: string;
  appointmentId: string;
  clientId: string;
  newStartTime: Date;
}

export interface RescheduledPushContent {
  title: string;
  body: string;
}

/**
 * Tytuł i treść push o przeniesieniu wizyty (czysta funkcja). Nazwa salonu
 * przez `ownerTextForPush` (polskie znaki zostają, adres pomijany); dzień
 * tygodnia, data i godzina na zegarze salonu (`formatSalonDate`/`formatSalonTime`) — tak samo jak w SMS.
 */
export function buildAppointmentRescheduledPush(params: {
  salonName: string | null | undefined;
  newStartTime: Date;
}): RescheduledPushContent {
  const formattedDate = formatSalonDate(params.newStartTime, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const formattedTime = formatSalonTime(params.newStartTime);
  const salon = ownerTextForPush(params.salonName ?? "", PUSH_SALON_NAME_MAX);
  const salonPrefix = salon ? `${salon}: ` : "";

  return {
    title: "Zmiana terminu wizyty",
    body: `${salonPrefix}Twoja wizyta została przeniesiona na ${formattedDate}, godz. ${formattedTime}.`,
  };
}

/** Dane do wysyłki: kontakt klienta i nazwa salonu, w kontekście salonu z sesji. */
interface Recipient {
  phone: string | null;
  email: string | null;
  salonName: string | null;
}

async function readRecipient(input: RescheduleNotificationInput): Promise<Recipient | null> {
  return forSalon(input.salonId).raw(async (tx) => {
    const [client] = await tx
      .select({ phone: clients.phone, email: clients.email })
      .from(clients)
      .where(and(eq(clients.id, input.clientId), eq(clients.salonId, input.salonId)))
      .limit(1);
    if (!client) return null;
    const [salon] = await tx
      .select({ name: salons.name })
      .from(salons)
      .where(eq(salons.id, input.salonId))
      .limit(1);
    return { phone: client.phone, email: client.email, salonName: salon?.name ?? null };
  });
}

/**
 * Konto klienta do push: tylko ze ZWERYFIKOWANYM e-mailem równym e-mailowi
 * klienta (reguła z src/lib/waiting-list.ts) — konto założone na cudzy adres
 * nie dostaje terminu wizyty.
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
  input: RescheduleNotificationInput,
  recipient: Recipient
): Promise<RescheduleChannelStatus> {
  if (!isRescheduleSmsEnabled() || !recipient.phone) return "skipped";
  try {
    const result = await sendAppointmentRescheduledSms({
      clientPhone: recipient.phone,
      salonName: recipient.salonName,
      newStartTime: input.newStartTime,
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
    logger.warn("[Reschedule notification] SMS nie został przyjęty", { appointmentId: input.appointmentId });
    return "failed";
  } catch (error) {
    logger.error("[Reschedule notification] SMS nie wysłany", {
      ...toErrorIdentity(error),
      appointmentId: input.appointmentId,
    });
    return "failed";
  }
}

async function sendPushChannel(
  input: RescheduleNotificationInput,
  recipient: Recipient
): Promise<RescheduleChannelStatus> {
  if (!recipient.email || isModuleFrozen("pushNotifications")) return "skipped";
  try {
    const linkedUserId = await findVerifiedLinkedUserId(input.salonId, recipient.email);
    if (!linkedUserId) return "skipped";
    const content = buildAppointmentRescheduledPush({
      salonName: recipient.salonName,
      newStartTime: input.newStartTime,
    });
    const result = await sendPushNotification(linkedUserId, {
      title: content.title,
      body: content.body,
      tag: `appointment-rescheduled-${input.appointmentId}`,
      data: {
        type: "appointment_rescheduled",
        appointmentId: input.appointmentId,
        url: `/appointments/${input.appointmentId}`,
      },
      salonId: input.salonId,
      clientId: input.clientId,
    });
    if (result.success) return "sent";
    if (result.error === NO_SUBSCRIPTIONS_ERROR) return "skipped";
    logger.warn("[Reschedule notification] push nie został dostarczony", { appointmentId: input.appointmentId });
    return "failed";
  } catch (error) {
    logger.error("[Reschedule notification] push nie wysłany", {
      ...toErrorIdentity(error),
      appointmentId: input.appointmentId,
    });
    return "failed";
  }
}

function toResult(sms: RescheduleChannelStatus, push: RescheduleChannelStatus): RescheduleNotificationResult {
  return { notified: sms === "sent" || push === "sent", sms, push };
}

/**
 * Wysyłka powiadomienia o przeniesieniu: SMS (za flagą) i push równolegle. Nie rzuca —
 * błąd odczytu danych klienta daje oba kanały `failed`; klient usunięty
 * z kartoteki między zapisem a odczytem — oba `skipped`.
 */
export async function notifyClientAboutReschedule(
  input: RescheduleNotificationInput
): Promise<RescheduleNotificationResult> {
  let result: RescheduleNotificationResult;
  try {
    const recipient = await readRecipient(input);
    if (!recipient) {
      result = toResult("skipped", "skipped");
    } else {
      const [sms, push] = await Promise.all([sendSmsChannel(input, recipient), sendPushChannel(input, recipient)]);
      result = toResult(sms, push);
    }
  } catch (error) {
    logger.error("[Reschedule notification] odczyt danych klienta nie powiódł się", {
      ...toErrorIdentity(error),
      appointmentId: input.appointmentId,
    });
    result = toResult("failed", "failed");
  }
  logger.info("[Reschedule notification] wynik", { appointmentId: input.appointmentId, ...result });
  return result;
}
