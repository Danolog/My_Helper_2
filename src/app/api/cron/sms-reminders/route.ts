import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { reminderWindow } from "@/lib/reminder-windows";
// #193 P5a-2: trasa systemowa (requireCronSecret, cross-salon) — wyjścia z rejestru system/
import { smsReminderSalonBlock, splitSalonsForReminders } from "@/lib/server/salon-delivery-gate";
import {
  claimCronReminder,
  findDueSmsReminders,
  findSalonsWithDueReminders,
  getPendingCronReminders,
} from "@/lib/server/system";
import { isSmsSalonBlocked } from "@/lib/sms-salon-block";
import {
  SMS_PROVIDER_UNAVAILABLE_ERROR,
  type SmsBatchStop,
  isSmsProviderEnabled,
  sendAppointmentReminderSms,
  smsProviderUnavailablePlatform,
} from "@/lib/sms";

// Wysyłka SMS w pętli może trwać — bez tego domyślny timeout ucina cron w połowie
export const maxDuration = 300;

// Górna granica na jedno uruchomienie; cron co 5-10 min dogoni resztę
const BATCH_LIMIT = 200;

// Stałe kody błędu elementu odpowiedzi; szczegół przyczyny tylko w logu serwera.
// Element pominięty (numer testowy) ma `skipped: true` bez pola `error`.
// "not_attempted": partia przerwana błędem dostawcy przed tą wizytą — wizyta
// nie jest oznaczona, weźmie ją kolejny przebieg.
type SmsReminderErrorCode = "no_phone_number" | "send_failed" | "processing_failed" | "not_attempted";

/**
 * POST /api/cron/sms-reminders
 *
 * Triggered periodically (e.g., every 5 minutes by a cron job or Vercel cron).
 * Finds appointments starting within 30-60 minutes from now that:
 *   - Have a linked client with a phone number
 *   - Are in 'scheduled' or 'confirmed' status (not cancelled/completed)
 *   - Haven't had a 1h reminder sent yet (reminder1hSentAt is null)
 *
 * Sends an SMS reminder to each matching client and marks the appointment
 * with reminder1hSentAt to prevent duplicate sends.
 *
 * Oznaczenie idzie per wizyta, tuż przed jej wysyłką, i tylko gdy flaga jest
 * jeszcze pusta (`claimCronReminder`): wysyłamy wyłącznie wtedy, gdy ten
 * przebieg faktycznie zmienił wiersz, więc dwa równoległe przebiegi nie wyślą
 * podwójnie. Wizyta, której wysyłka się zaczęła, zostaje oznaczona także przy
 * przekroczonym czasie (SMS mógł wyjść) — śmierć funkcji w połowie gubi
 * najwyżej tę jedną wizytę, nigdy nie dubluje.
 *
 * Pierwszy błąd dostawcy z `stopBatch` (przekroczony czas, sieć, 5xx, 429,
 * problem konta) przerywa partię: pozostałe wizyty nie są oznaczane ani
 * wysyłane (`error: "not_attempted"`), odpowiedź ma `aborted: true`.
 * Inaczej zawieszony dostawca zjadałby czas funkcji po 10 s na wiadomość.
 *
 * Uses a 30-60 minute window (`reminderWindow("sms1h")`): the upper bound is
 * the reminder time itself, so with a cron every 5 minutes the SMS goes out
 * 55-60 minutes before the appointment. Appointments booked 30-60 minutes
 * ahead get the reminder on the next run.
 *
 * Bez SMS_PROVIDER_ENABLED="1" (wysyłka przez dostawcę wyłączona, decyzja
 * 30.11) odpowiada 200 z `providerDisabled: true` zaraz po sprawdzeniu sekretu,
 * przed wyborem i oznaczeniem wizyt — to stan zamierzony, nie awaria (bez
 * alertu w logu).
 *
 * Wizyta salonu z SMS_BLOCKED_SALON_IDS (wyłącznik operatora) jest pomijana
 * przed oznaczeniem: `skipped: true`, bez wysyłki i bez oznaczenia, partia idzie
 * dalej (to nie awaria dostawcy).
 *
 * Salon, który nie wysyła przez dostawcę (tryb SMS inny niż "provider", salon
 * spoza SMS_PROVIDER_SALON_IDS, błąd odczytu trybu — powód "sms_mode"), i salon
 * tylko do odczytu (okres próbny po terminie, subskrypcja nieaktywna,
 * błąd odczytu dostępu) są odsiewane przed wyborem wizyt: jego wizyt cron nie
 * wybiera ani nie oznacza, nie zajmują limitu przebiegu; odpowiedź podaje
 * liczbę pominiętych salonów w `skippedSalons`.
 *
 * Na hostingu z włączonym dostawcą, ale bez klucza dostawcy (ani
 * JUSTSEND_APP_KEY, ani SMSAPI_TOKEN) odpowiada 503 zaraz
 * po sprawdzeniu sekretu, przed wyborem i oznaczeniem wizyt — przypomnienia
 * zostają do kolejnego przebiegu.
 */
export async function POST(request: Request) {
  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    // Wysyłka przez dostawcę wyłączona: nic nie wybieramy i nic nie oznaczamy.
    if (!isSmsProviderEnabled()) {
      logger.info("SMS reminders cron skipped: SMS provider disabled");
      return NextResponse.json({
        success: true,
        data: { providerDisabled: true, processed: 0, sent: 0, skipped: 0, failed: 0, results: [] },
      });
    }

    // Bez dostawcy SMS na hostingu żadna wiadomość nie wyjdzie: kończymy przed
    // wyborem i oznaczeniem wizyt, żeby przypomnienia nie przepadły.
    const unavailablePlatform = smsProviderUnavailablePlatform();
    if (unavailablePlatform !== null) {
      logger.error("SMS reminders cron stopped: no SMS provider configured on hosting", {
        platform: unavailablePlatform,
      });
      return NextResponse.json(
        { success: false, error: SMS_PROVIDER_UNAVAILABLE_ERROR },
        { status: 503 }
      );
    }

    const now = new Date();
    // Window: appointments starting between 30 and 60 minutes from now
    const { from: windowStart, to: windowEnd } = reminderWindow("sms1h", now);

    logger.info("SMS reminders cron started", {
      timestamp: now.toISOString(),
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
    });

    // Find appointments in the window that haven't received a 1h reminder
    // Starts within window, not cancelled/completed/no_show, 1h reminder not yet sent
    const window = { from: windowStart, to: windowEnd };
    const { allowedSalonIds, skippedSalons } = await splitSalonsForReminders(
      "sms1h",
      await findSalonsWithDueReminders("sms1h", window),
      smsReminderSalonBlock
    );
    const upcomingAppointments = await findDueSmsReminders(window, allowedSalonIds, BATCH_LIMIT);

    logger.info("Appointments found for SMS reminder", {
      count: upcomingAppointments.length,
    });

    // Odpowiedź i logi bez imienia i nazwiska klienta — wpis identyfikuje appointmentId.
    const results: Array<{
      appointmentId: string;
      success: boolean;
      skipped?: boolean | undefined;
      error?: SmsReminderErrorCode | undefined;
    }> = [];

    let stopReason: SmsBatchStop | null = null;
    let alreadyClaimed = 0;

    for (const appt of upcomingAppointments) {
      // Partia przerwana: bez oznaczenia i bez wysyłki — wizyta zostaje dla
      // kolejnego przebiegu.
      if (stopReason !== null) {
        results.push({ appointmentId: appt.appointmentId, success: false, error: "not_attempted" });
        continue;
      }

      // Salon zablokowany przez operatora: bez oznaczenia (jak przy wyłączonym
      // dostawcy) i bez wysyłki; partia idzie dalej.
      if (isSmsSalonBlocked(appt.salonId)) {
        logger.info("SMS reminder skipped: salon blocked", {
          appointmentId: appt.appointmentId,
          salonId: appt.salonId,
          reason: "salon_blocked",
        });
        results.push({ appointmentId: appt.appointmentId, success: false, skipped: true });
        continue;
      }

      // Oznaczenie PRZED wysyłką: śmierć funkcji między oznaczeniem a wysyłką
      // gubi jedno przypomnienie, brak oznaczenia po wysyłce dublowałby SMS.
      let claimed: boolean;
      try {
        claimed = await claimCronReminder("sms1h", appt.appointmentId);
      } catch (error) {
        logger.error("SMS reminder claim failed", { appointmentId: appt.appointmentId, error });
        results.push({ appointmentId: appt.appointmentId, success: false, error: "processing_failed" });
        continue;
      }
      if (!claimed) {
        // Flagę ustawił równoległy przebieg — on wysyła; tu bez wpisu w results.
        alreadyClaimed++;
        logger.info("SMS reminder already claimed by another run", { appointmentId: appt.appointmentId });
        continue;
      }

      const clientName = `${appt.clientFirstName} ${appt.clientLastName}`;
      const employeeName = `${appt.employeeFirstName} ${appt.employeeLastName}`;
      const serviceName = appt.serviceName || "wizyta";

      if (!appt.clientPhone) {
        logger.debug("Skipping SMS reminder - client has no phone number", {
          appointmentId: appt.appointmentId,
        });
        results.push({
          appointmentId: appt.appointmentId,
          success: false,
          error: "no_phone_number",
        });
        continue;
      }

      try {
        // Send SMS
        const smsResult = await sendAppointmentReminderSms({
          clientPhone: appt.clientPhone,
          clientName,
          serviceName,
          employeeName,
          appointmentDate: appt.appointmentStartTime,
          salonName: appt.salonName,
          salonId: appt.salonId,
          clientId: appt.clientId,
        });

        logger.info("SMS reminder sent", {
          appointmentId: appt.appointmentId,
          success: smsResult.success,
          ...(smsResult.skipped ? { skipped: smsResult.skipped } : {}),
        });

        if (smsResult.stopBatch) stopReason = smsResult.stopBatch;

        results.push({
          appointmentId: appt.appointmentId,
          success: smsResult.success,
          ...(smsResult.skipped
            ? { skipped: true }
            : smsResult.success
              ? {}
              : { error: "send_failed" as const }),
        });
      } catch (error) {
        logger.error("SMS reminder processing failed", {
          appointmentId: appt.appointmentId,
          error,
        });
        results.push({
          appointmentId: appt.appointmentId,
          success: false,
          error: "processing_failed",
        });
      }
    }

    const sent = results.filter((r) => r.success).length;
    const skipped = results.filter((r) => r.skipped).length;
    const notAttempted = results.filter((r) => r.error === "not_attempted").length;
    const failed = results.filter((r) => !r.success && !r.skipped && r.error !== "not_attempted").length;

    if (stopReason !== null) {
      logger.error("SMS reminders cron aborted: SMS provider failure", {
        reason: stopReason,
        notAttempted,
        sent,
        failed,
      });
    }

    logger.info("SMS reminders cron completed", {
      sent,
      skipped,
      failed,
      notAttempted,
      alreadyClaimed,
      skippedSalons,
      total: upcomingAppointments.length,
    });

    return NextResponse.json({
      success: true,
      data: {
        processed: upcomingAppointments.length,
        sent,
        skipped,
        failed,
        aborted: stopReason !== null,
        ...(stopReason !== null ? { abortReason: stopReason, notAttempted } : {}),
        alreadyClaimed,
        skippedSalons,
        results,
        window: {
          from: windowStart.toISOString(),
          to: windowEnd.toISOString(),
        },
      },
    });
  } catch (error) {
    logger.error("SMS reminders cron fatal error", { error });
    return NextResponse.json(
      { success: false, error: "Failed to process SMS reminders" },
      { status: 500 }
    );
  }
}

/**
 * GET /api/cron/sms-reminders
 *
 * Vercel Cron invokes the path with GET (Authorization: Bearer CRON_SECRET),
 * so a plain GET triggers the same send as POST. `?status=1` returns status
 * information instead (monitoring/debugging).
 */
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("status") !== "1") {
    return POST(request);
  }
  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    const now = new Date();
    const { from: windowStart, to: windowEnd } = reminderWindow("sms1h", now);

    // Count appointments pending reminders
    const pendingReminders = await getPendingCronReminders("sms1h", { from: windowStart, to: windowEnd });

    return NextResponse.json({
      success: true,
      data: {
        currentTime: now.toISOString(),
        window: {
          from: windowStart.toISOString(),
          to: windowEnd.toISOString(),
        },
        pendingReminders: pendingReminders.length,
        appointments: pendingReminders.map((a) => ({
          id: a.appointmentId,
          startTime: a.startTime,
          status: a.status,
        })),
      },
    });
  } catch (error) {
    logger.error("SMS reminders status check failed", { error });
    return NextResponse.json(
      { success: false, error: "Failed to check SMS reminder status" },
      { status: 500 }
    );
  }
}
