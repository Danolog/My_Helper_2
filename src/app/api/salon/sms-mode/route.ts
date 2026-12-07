import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { hasFullAppointmentAccess } from "@/lib/appointment-access";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { getEffectiveSmsMode } from "@/lib/sms-provider-mode";
import { isVisitLinkEnabled } from "@/lib/visit-link";

/**
 * GET /api/salon/sms-mode — tryb SMS do klientów salonu z sesji, dla
 * przycisków „Otwórz SMS” / „Kopiuj treść” przy wizycie.
 *
 * Tylko odczyt, dla każdego personelu salonu (requireSalonStaff: 401 bez
 * sesji, 404 konto bez salonu, 403 konto z kilkoma rekordami pracownika).
 * Salon WYŁĄCZNIE z sesji — trasa nie przyjmuje salonId z żądania.
 * Zapis trybu zostaje w trasie właściciela (notification-type-settings),
 * bo ta zwraca też resztę konfiguracji powiadomień.
 *
 * Tryb to tryb działania (`getEffectiveSmsMode`): zapisany "provider" bez
 * dostępnej wysyłki przez dostawcę działa jak "phone".
 *
 * Odpowiedź:
 * - tryb "off" albo "provider": `{ smsMode }` — przyciski SMS się nie
 *   pokazują (w trybie "provider" wiadomości wysyła serwer, przycisk dałby
 *   klientowi drugi SMS); przy
 *   włączonej fladze VISIT_LINK_ENABLED także `visitLinkEnabled: true`
 *   (przycisk „Unieważnij linki” w szczegółach wizyty działa w każdym trybie);
 * - tryb "phone": dodatkowo nazwa i slug salonu (do treści SMS, te same co na
 *   publicznej stronie salonu) oraz `restrictToEmployeeId`: null, gdy wołający
 *   działa na każdej wizycie (właściciel, recepcja), inaczej id jego rekordu
 *   pracownika (pusty tekst, gdy go nie ma — wtedy żadna wizyta). Zasada ta
 *   sama co przy odczycie wizyty (`hasFullAppointmentAccess`); przy
 *   włączonej fladze VISIT_LINK_ENABLED także `visitLinkEnabled: true`.
 */
export async function GET() {
  try {
    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const smsMode = await getEffectiveSmsMode(salonId);
    if (smsMode !== "phone") {
      return NextResponse.json({
        success: true,
        data: { smsMode, ...(isVisitLinkEnabled() ? { visitLinkEnabled: true } : {}) },
      });
    }

    // salons: tabela nadrzędna — filtr jawny po id = salonId z sesji (#193).
    const [salon] = await forSalon(salonId).raw((tx) =>
      tx
        .select({ name: salons.name, slug: salons.slug })
        .from(salons)
        .where(eq(salons.id, salonId))
        .limit(1)
    );
    if (!salon) {
      return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      data: {
        smsMode,
        salonName: salon.name,
        salonSlug: salon.slug,
        restrictToEmployeeId: hasFullAppointmentAccess(guard.ctx) ? null : (guard.ctx.employeeId ?? ""),
        // Link „Twoja wizyta” w treści SMS: pole tylko przy włączonej fladze
        // (przy wyłączonej odpowiedź bez zmian).
        ...(isVisitLinkEnabled() ? { visitLinkEnabled: true } : {}),
      },
    });
  } catch (error) {
    logger.error("[SmsMode API] GET Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać trybu SMS" },
      { status: 500 }
    );
  }
}
