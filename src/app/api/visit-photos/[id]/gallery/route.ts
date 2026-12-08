import { NextResponse } from "next/server";
import { isValidUuid } from "@/lib/api-validation";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { addVisitPhotoToGallery, PublicationError } from "@/lib/visit-photos/publication";
import { PUBLICATION_ERRORS } from "@/lib/visit-photos/publication-errors";

/**
 * POST /api/visit-photos/[id]/gallery — „Dodaj do galerii salonu” w kolejce „Gotowe do
 * publikacji” (autopilot A5): kopia publiczna zdjęcia (bajty bez metadanych, skrót sprawdzony)
 * i wpis w galerii salonu powiązany ze zdjęciem. Tylko przy aktywnej zgodzie klientki na galerię
 * (sprawdza trasa i wyzwalacz w bazie). Wycofanie zgody usuwa kopię i wpis razem ze zdjęciem.
 *
 * Tylko właściciel salonu; salon z sesji. Tryb tylko do odczytu → 403. Bez treści żądania.
 *
 * Statusy: 201 wpis; 400 zły id; 401 bez sesji; 403 rola albo tryb tylko do odczytu; 404 flaga,
 * zdjęcie spoza salonu; 409 brak zgody na galerię, zdjęcie już w galerii, pliku już nie ma;
 * 500 bez szczegółów.
 */
type RouteParams = { params: Promise<{ id: string }> };

const NOT_FOUND = () => NextResponse.json({ success: false, error: "Nie znaleziono zdjęcia" }, { status: 404 });

export async function POST(_request: Request, { params }: RouteParams) {
  if (!isVisitPhotosEnabled()) return NOT_FOUND();
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator zdjęcia" }, { status: 400 });
    }

    // roles: [] bez feature → tylko właściciel salonu.
    const { ctx, error } = await requireSalonStaff({ roles: [] });
    if (error) return error;

    const readOnly = await requireWritableSalon(ctx.salonId);
    if (readOnly) return readOnly;

    const { galleryEntryId } = await addVisitPhotoToGallery(ctx.salonId, id);
    return NextResponse.json({ success: true, data: { id, galleryEntryId } }, { status: 201 });
  } catch (error) {
    if (error instanceof PublicationError) {
      const mapped = PUBLICATION_ERRORS[error.code];
      return NextResponse.json({ success: false, error: mapped.error, code: error.code }, { status: mapped.status });
    }
    logger.error("[VisitPhotos API] add to gallery error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się dodać zdjęcia do galerii" }, { status: 500 });
  }
}
