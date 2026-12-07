import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { findSmsOutbox, smsOutboxDay } from "@/lib/sms-outbox";
import { getEffectiveSmsMode } from "@/lib/sms-provider-mode";

/**
 * GET /api/sms-outbox — lista „SMS do wysłania” na pulpicie: wizyty JUTRO
 * (dzień w strefie salonu), zaplanowane albo potwierdzone, z numerem klienta
 * lub gościa, bez obsłużonego przypomnienia. Wiadomości wysyła salon ze swojego
 * telefonu; ta trasa tylko je wybiera.
 *
 * Każdy personel salonu (requireSalonStaff: 401 bez sesji, 404 konto bez
 * salonu, 403 konto z kilkoma rekordami pracownika); pracownik widzi tylko
 * własne wizyty. Salon WYŁĄCZNIE z sesji — trasa nie przyjmuje salonId.
 * Tryb SMS salonu "off" → 403 `SMS_MODE_OFF`; "provider" (przypomnienia
 * wysyła serwer) → 403 `SMS_MODE_PROVIDER` — lista istnieje tylko w trybie
 * "phone". Tryb działania (`getEffectiveSmsMode`): zapisany "provider" bez
 * dostępnej wysyłki przez dostawcę działa jak "phone".
 *
 * Odpowiedź: `{ day: "YYYY-MM-DD", appointments: [{ id, startTime, clientName, phone }] }`
 * — tylko pola potrzebne do treści SMS (bez nazwiska, usługi i pracownika).
 */
export async function GET() {
  try {
    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const { ctx } = guard;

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

    const now = new Date();
    const appointments = await findSmsOutbox(ctx, now);

    return NextResponse.json({
      success: true,
      data: { day: smsOutboxDay(now).day, appointments },
    });
  } catch (error) {
    logger.error("[SmsOutbox API] GET Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać listy SMS do wysłania" },
      { status: 500 }
    );
  }
}
