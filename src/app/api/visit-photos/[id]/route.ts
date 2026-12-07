import { NextResponse } from "next/server";
import { isValidUuid } from "@/lib/api-validation";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { readPrivate } from "@/lib/storage-private";
import {
  auditVisitPhoto,
  deleteVisitPhoto,
  findVisitPhoto,
  VisitPhotoError,
} from "@/lib/visit-photos/repository";

/**
 * /api/visit-photos/[id] — podgląd i usunięcie zdjęcia wizyty (autopilot A2b).
 *
 * Zdjęcie przed zgodą klientki widzi wyłącznie personel salonu, a bajty idą
 * przez tę trasę (bez publicznego ani podpisanego adresu). Wejście to WYŁĄCZNIE
 * id zdjęcia; salon bierzemy z sesji (`requireSalonStaff`), wiersz czytamy
 * przez `forSalon(salon z sesji)`, a do `readPrivate` trafia nazwa obiektu
 * z tego wiersza. Zdjęcie innego salonu = 404, bez odczytu z zasobnika.
 *
 * Uprawnienia:
 * - GET: właściciel i recepcja — każde zdjęcie salonu; pracownik — tylko
 *   zdjęcie przypisane do niego (`employee_id`), inne zdjęcie salonu → 403;
 * - DELETE: tylko właściciel salonu (pracownik i recepcja → 403).
 *
 * Flaga `VISIT_PHOTOS_ENABLED` wyłącza tylko GET (podgląd to przetwarzanie;
 * wyłączony → 404 przed sesją). DELETE działa zawsze: usunięcie wizerunku
 * ogranicza przetwarzanie i nie może czekać na flagę.
 *
 * Statusy: zły format id → 400; brak sesji → 401; konto bez salonu
 * → 404; brak uprawnień → 403; zdjęcie innego salonu, nieistniejące, ze
 * statusem `wygasly` albo bez obiektu w zasobniku (np. po retencji) → 404.
 *
 * Każdy udany odczyt i usunięcie zostawia ślad w logu (`[VisitPhotos] audit`):
 * konto, salon, id zdjęcia — bez danych klientki.
 */

type RouteParams = { params: Promise<{ id: string }> };

const NOT_FOUND = () => NextResponse.json({ success: false, error: "Nie znaleziono zdjęcia" }, { status: 404 });

/** Nagłówki odpowiedzi z bajtami zdjęcia: bez pamięci podręcznej i bez zgadywania typu. */
function photoHeaders(contentType: string): HeadersInit {
  return {
    "Content-Type": contentType,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
  };
}

export async function GET(_request: Request, { params }: RouteParams) {
  if (!isVisitPhotosEnabled()) return NOT_FOUND();
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator zdjęcia" }, { status: 400 });
    }

    const { ctx, error } = await requireSalonStaff();
    if (error) return error;

    const photo = await findVisitPhoto(ctx.salonId, id);
    if (!photo || photo.status === "wygasly") return NOT_FOUND();
    if (ctx.role === "employee" && (!ctx.employeeId || photo.employeeId !== ctx.employeeId)) {
      return NextResponse.json({ success: false, error: "Brak uprawnien" }, { status: 403 });
    }

    const object = await readPrivate(ctx.salonId, photo.objectName);
    if (!object) return NOT_FOUND();

    auditVisitPhoto("visit_photo.read", { salonId: ctx.salonId, photoId: photo.id, actorUserId: ctx.userId });
    return new NextResponse(new Uint8Array(object.data), {
      status: 200,
      headers: photoHeaders(object.contentType),
    });
  } catch (error) {
    logger.error("[VisitPhotos API] GET error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się wczytać zdjęcia" }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator zdjęcia" }, { status: 400 });
    }

    // roles: [] bez feature → tylko właściciel salonu.
    const { ctx, error } = await requireSalonStaff({ roles: [] });
    if (error) return error;

    const deleted = await deleteVisitPhoto(ctx.salonId, id, ctx.userId);
    if (!deleted) return NOT_FOUND();
    return NextResponse.json({ success: true, data: { id } });
  } catch (error) {
    if (error instanceof VisitPhotoError && error.code === "HAS_GALLERY_COPY") {
      return NextResponse.json(
        { success: false, code: error.code, error: "Zdjęcie jest w galerii — najpierw wycofaj publikację" },
        { status: 409 }
      );
    }
    logger.error("[VisitPhotos API] DELETE error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się usunąć zdjęcia" }, { status: 500 });
  }
}
