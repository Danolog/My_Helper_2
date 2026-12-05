import { NextResponse } from "next/server";
import { isValidUuid } from "@/lib/api-validation";
import { isSlotAnnouncementsOn } from "@/lib/features";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { listActiveServices, loadFreeSlots } from "@/lib/server/free-slots";
import { ANNOUNCEMENT_DAYS, upcomingDayKeys } from "@/lib/slot-announcements/free-slots";

/** Odpowiedź przy wyłączonej fladze — jak trasa, której nie ma. */
const NOT_FOUND_BODY = { success: false, error: "Not found" } as const;

export const dynamic = "force-dynamic";

/**
 * GET /api/slot-announcements?serviceId=<uuid> — ekran „Ogłoś okienko”:
 * wolne godziny salonu dziś, jutro i pojutrze, z nazwą i krótkim adresem
 * salonu do grafiki i listą aktywnych usług do wyboru. Bez `serviceId` — „dowolna usługa, która się zmieści”
 * (u każdego pracownika jego najkrótsza usługa).
 *
 * Salon wyłącznie z sesji (`requireSalonStaff`): każdy członek personelu
 * salonu może ogłosić okienko (to tylko obraz wolnego terminu, nic nie jest
 * zapisywane ani wysyłane). Statusy: flaga wyłączona 404; bez sesji 401;
 * konto z kilkoma rekordami pracownika 403; konto bez salonu 404; zły format
 * `serviceId` 400; usługa spoza salonu albo nieaktywna 404.
 */
export async function GET(request: Request) {
  if (!isSlotAnnouncementsOn()) {
    return NextResponse.json(NOT_FOUND_BODY, { status: 404 });
  }

  const gate = await requireSalonStaff();
  if (gate.error) return gate.error;
  const { salonId } = gate.ctx;

  try {
    const rawServiceId = new URL(request.url).searchParams.get("serviceId")?.trim() ?? "";
    if (rawServiceId !== "" && !isValidUuid(rawServiceId)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowa usługa" }, { status: 400 });
    }

    const result = await loadFreeSlots(salonId, {
      days: upcomingDayKeys(ANNOUNCEMENT_DAYS),
      serviceId: rawServiceId === "" ? null : rawServiceId,
    });
    if (!result.found) {
      const error = result.reason === "service" ? "Usługa nie znaleziona" : "Salon not found";
      return NextResponse.json({ success: false, error }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      data: {
        salon: { id: result.salon.id, name: result.salon.name, slug: result.salon.slug },
        service: result.service,
        services: await listActiveServices(salonId),
        days: result.days,
      },
    });
  } catch (error) {
    logger.error("[Slot Announcements API] Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać wolnych terminów" },
      { status: 500 },
    );
  }
}
