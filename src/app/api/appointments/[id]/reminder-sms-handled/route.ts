import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { markReminderHandled } from "@/lib/sms-outbox";
import { getEffectiveSmsMode } from "@/lib/sms-provider-mode";
import { isValidUuid } from "@/lib/validations";

/**
 * POST /api/appointments/[id]/reminder-sms-handled — „Wysłane” na liście
 * „SMS do wysłania”: personel deklaruje, że przypomnienie o wizycie wysłał ze
 * swojego telefonu. Zapis: `reminder_sent_at = now()` warunkowo (tylko gdy
 * puste i wizyta zaplanowana albo potwierdzona); wizyta znika z listy.
 *
 * Statusy:
 * - 200 `{ id, reminderSentAt }`;
 * - 400 zły identyfikator wizyty;
 * - 401 / 403 / 404 z requireSalonStaff (bez sesji, kilka rekordów pracownika,
 *   konto bez salonu); 403 `SMS_MODE_OFF` przy wyłączonym trybie SMS,
 *   403 `SMS_MODE_PROVIDER`, gdy przypomnienia wysyła serwer (tryb "provider");
 * - 404 wizyty nie ma w salonie z sesji albo jest cudza dla pracownika (ta sama
 *   reguła co GET /api/appointments/[id]: odpowiedź jak dla nieistniejącej);
 * - 409 `REMINDER_ALREADY_HANDLED` albo `APPOINTMENT_NOT_ACTIVE` (odwołana,
 *   zakończona, nieobecność);
 * - 500 błąd bazy, bez szczegółów.
 */

const NOT_FOUND_BODY = { success: false, error: "Appointment not found" } as const;

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const salonReadOnly = await requireWritableSalon(guard.ctx.salonId);
    if (salonReadOnly) return salonReadOnly;
    const { ctx } = guard;

    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator wizyty" }, { status: 400 });
    }

    const smsMode = await getEffectiveSmsMode(ctx.salonId);
    if (smsMode !== "phone") {
      return NextResponse.json(
        smsMode === "provider"
          ? {
              success: false,
              code: "SMS_MODE_PROVIDER",
              error: "Przypomnienia SMS wysyła MyHelper automatycznie",
            }
          : { success: false, code: "SMS_MODE_OFF", error: "Tryb SMS z telefonu salonu jest wyłączony" },
        { status: 403 }
      );
    }

    const result = await markReminderHandled(ctx, id, new Date());
    switch (result.kind) {
      case "handled":
        // Kto oznaczył (identyfikator konta personelu) — jedyny ślad do czasu
        // dziennika SMS; bez danych klienta (telefonu, imienia).
        logger.info("[SmsOutbox API] Reminder marked as handled", {
          salonId: ctx.salonId,
          appointmentId: id,
          userId: ctx.userId,
        });
        return NextResponse.json({ success: true, data: { id, reminderSentAt: result.reminderSentAt } });
      case "notFound":
        return NextResponse.json(NOT_FOUND_BODY, { status: 404 });
      case "alreadyHandled":
        return NextResponse.json(
          { success: false, code: "REMINDER_ALREADY_HANDLED", error: "Przypomnienie o tej wizycie jest już obsłużone" },
          { status: 409 }
        );
      case "notActive":
        return NextResponse.json(
          { success: false, code: "APPOINTMENT_NOT_ACTIVE", error: "Wizyta nie jest już zaplanowana" },
          { status: 409 }
        );
    }
  } catch (error) {
    logger.error("[SmsOutbox API] POST Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zapisać stanu przypomnienia" },
      { status: 500 }
    );
  }
}
