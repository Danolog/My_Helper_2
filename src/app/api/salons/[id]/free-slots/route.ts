import { NextResponse } from "next/server";
import { isValidUuid } from "@/lib/api-validation";
import { isSlotAnnouncementsOn } from "@/lib/features";
import { logger } from "@/lib/logger";
import { apiRateLimit, getClientIp } from "@/lib/rate-limit";
import { isOnlineBookingOpen } from "@/lib/salon-write-access";
import { loadFreeSlots } from "@/lib/server/free-slots";
import {
  PUBLIC_BAR_DAYS,
  PUBLIC_BAR_MAX_SLOTS_PER_DAY,
  limitSlotsPerDay,
  upcomingDayKeys,
} from "@/lib/slot-announcements/free-slots";

/** Odpowiedź przy wyłączonej fladze — jak trasa, której nie ma. */
const NOT_FOUND_BODY = { success: false, error: "Not found" } as const;

// Liczone na żywo przy każdym żądaniu: pasek ma zniknąć, gdy termin się zapełni.
export const dynamic = "force-dynamic";

/**
 * GET /api/salons/[id]/free-slots — pasek „Wolne dziś i jutro” na stronie
 * salonu i rezerwacji. Publiczna (bez logowania), jak GET /api/available-slots:
 * te same reguły wolnych godzin i ta sama minimalizacja danych — w odpowiedzi
 * tylko dni, godziny i id pracownika do linku rezerwacji (najwyżej
 * `PUBLIC_BAR_MAX_SLOTS_PER_DAY` najwcześniejszych godzin na dzień).
 *
 * Flaga `SLOT_ANNOUNCEMENTS` wyłączona → 404 (pasek się nie pokazuje).
 * Salon z wstrzymaną rezerwacją online → puste dni (pasek znika). Salon
 * demonstracyjny działa jak każdy: wolne terminy są publiczne także dla niego,
 * a zapis rezerwacji i tak odrzuca trasa rezerwacji (409 `DEMO_SALON`).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSlotAnnouncementsOn()) {
    return NextResponse.json(NOT_FOUND_BODY, { status: 404 });
  }

  try {
    const rateLimitResult = await apiRateLimit.checkAsync(getClientIp(request));
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." },
        { status: 429, headers: { "Retry-After": String(Math.ceil(rateLimitResult.reset / 1000)) } },
      );
    }

    const { id } = await params;
    // Format PRZED forSalon: polityka RLS rzutuje kontekst na ::uuid — zły
    // format dałby 500 z bazy zamiast 400.
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Invalid salon id" }, { status: 400 });
    }

    const result = await loadFreeSlots(id, { days: upcomingDayKeys(PUBLIC_BAR_DAYS), serviceId: null });
    if (!result.found) {
      return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
    }

    const bookingOpen = await isOnlineBookingOpen(id);
    const days = bookingOpen
      ? limitSlotsPerDay(result.days, PUBLIC_BAR_MAX_SLOTS_PER_DAY)
      : result.days.map((day) => ({ date: day.date, slots: [] }));

    return NextResponse.json({ success: true, data: { days } });
  } catch (error) {
    logger.error("[Free Slots API] Error", { error });
    return NextResponse.json({ success: false, error: "Failed to load free slots" }, { status: 500 });
  }
}
