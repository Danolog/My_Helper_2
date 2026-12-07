import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import {
  PHOTO_LINK_HEADERS,
  photoLinkError,
  photoLinkImageBodySchema,
  readPhotoLinkRequest,
} from "@/lib/visit-photos/link-routes";
import { readPhotoForLink } from "@/lib/visit-photos/public-link";

/**
 * POST /api/visit-photos/link/photo — miniatura zdjęcia na stronie `/zdjecie#<token>` (W3:
 * klientka widzi zdjęcie, o którym decyduje). Bez logowania; token wyłącznie w treści
 * (`{ token }`), te same bramki co `/api/visit-photos/link` (flaga, Origin, limit na IP, Zod).
 *
 * Bajty tylko dla ważnego linku decyzji albo aktywnego linku wycofania (`readPhotoForLink`);
 * każdy inny przypadek → 404 bez rozróżnienia. Odpowiedź bez pamięci podręcznej i bez
 * zgadywania typu; ślad odczytu bez konta.
 *
 * Statusy: 200 bajty, 400 zła treść, 403 obce Origin, 404, 429, 500.
 */
export async function POST(request: Request) {
  try {
    const read = await readPhotoLinkRequest(request, photoLinkImageBodySchema);
    if (read instanceof NextResponse) return read;
    const image = await readPhotoForLink(read.data.token);
    if (!image) return photoLinkError(404, "Nie znaleziono zdjęcia");
    return new NextResponse(new Uint8Array(image.data), {
      status: 200,
      headers: {
        ...PHOTO_LINK_HEADERS,
        "Content-Type": image.contentType,
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      },
    });
  } catch (error) {
    logger.error("[VisitPhotos] link photo failed", { ...toErrorIdentity(error) });
    return photoLinkError(500, "Nie udało się wczytać zdjęcia");
  }
}
