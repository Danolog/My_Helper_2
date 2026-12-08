import { NextResponse } from "next/server";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { listPublicationQueue } from "@/lib/visit-photos/publication";

/**
 * GET /api/visit-photos/queue — kolejka „Gotowe do publikacji” (autopilot A5): zdjęcia wizyt
 * z aktywną zgodą klientki na media społecznościowe albo galerię salonu (na to zdjęcie i jego
 * skrót bajtów), z opisem z szablonu. Bez danych klientki (imienia, karty, wizyty).
 *
 * Tylko właściciel salonu (publikacja to decyzja salonu); salon z sesji, odczyt przez
 * `forSalon`. Flaga `VISIT_PHOTOS_ENABLED` wyłączona → 404 przed sesją.
 *
 * Statusy: 200 lista; 401 bez sesji; 403 rola inna niż właściciel; 404 flaga albo konto bez
 * salonu; 500 bez szczegółów.
 */
export async function GET() {
  if (!isVisitPhotosEnabled()) {
    return NextResponse.json({ success: false, error: "Nie znaleziono" }, { status: 404 });
  }
  try {
    // roles: [] bez feature → tylko właściciel salonu.
    const { ctx, error } = await requireSalonStaff({ roles: [] });
    if (error) return error;

    const items = await listPublicationQueue(ctx.salonId);
    return NextResponse.json(
      { success: true, data: { items } },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    logger.error("[VisitPhotos API] queue error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się wczytać kolejki zdjęć" }, { status: 500 });
  }
}
