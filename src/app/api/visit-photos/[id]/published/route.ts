import { NextResponse } from "next/server";
import { z } from "zod";
import { isValidUuid } from "@/lib/api-validation";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { VISIT_PHOTO_CAPTION_MAX, VISIT_PHOTO_CAPTION_SOURCES } from "@/lib/schema";
import { markVisitPhotoPublished, PublicationError } from "@/lib/visit-photos/publication";
import { PUBLICATION_ERRORS } from "@/lib/visit-photos/publication-errors";

/**
 * POST /api/visit-photos/[id]/published — „Oznacz jako opublikowane” w kolejce „Gotowe do
 * publikacji” (autopilot A5). Salon sam wkleił post w mediach społecznościowych; trasa zapisuje
 * opis, jego źródło (`szablon` albo `ai`) i czas publikacji. Tylko przy aktywnej zgodzie klientki
 * na media społecznościowe na to zdjęcie (sprawdzenie w transakcji).
 *
 * Tylko właściciel salonu; salon z sesji. Tryb tylko do odczytu → 403.
 * Treść: `{ "caption": "<1–2200 znaków>", "captionSource": "szablon" | "ai" }`.
 *
 * Statusy: 200; 400 zły id, zły JSON albo treść; 401 bez sesji; 403 rola albo tryb tylko do
 * odczytu; 404 flaga, zdjęcie spoza salonu; 409 brak zgody na media społecznościowe; 500.
 */
type RouteParams = { params: Promise<{ id: string }> };

const bodySchema = z
  .object({
    caption: z.string().trim().min(1, "Opis nie może być pusty").max(VISIT_PHOTO_CAPTION_MAX),
    captionSource: z.enum(VISIT_PHOTO_CAPTION_SOURCES),
  })
  .strict();

const NOT_FOUND = () => NextResponse.json({ success: false, error: "Nie znaleziono zdjęcia" }, { status: 404 });

export async function POST(request: Request, { params }: RouteParams) {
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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: "Nieprawidłowe dane żądania" }, { status: 400 });
    }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Opis posta ma od 1 do 2200 znaków.", code: "VALIDATION_FAILED" },
        { status: 400 }
      );
    }

    const { sharedAt } = await markVisitPhotoPublished(ctx.salonId, id, parsed.data);
    return NextResponse.json({ success: true, data: { id, sharedAt } });
  } catch (error) {
    if (error instanceof PublicationError) {
      const mapped = PUBLICATION_ERRORS[error.code];
      return NextResponse.json({ success: false, error: mapped.error, code: error.code }, { status: mapped.status });
    }
    logger.error("[VisitPhotos API] mark published error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się zapisać publikacji" }, { status: 500 });
  }
}
