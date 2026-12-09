import { NextResponse } from "next/server";
import { photoConsentUrl } from "@/lib/consents/links";
import { PhotoConsentSalonContactError, PhotoConsentSalonNameError } from "@/lib/consents/texts";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { PhotoConsentError } from "@/lib/visit-photos/consents";
import { sendPhotoWithdrawalLinkEmail } from "@/lib/visit-photos/link-email";
import {
  photoLinkActionBodySchema,
  photoLinkError,
  photoLinkJson,
  readPhotoLinkRequest,
} from "@/lib/visit-photos/link-routes";
import { decidePhotoLink, openPhotoLink, withdrawPhotoLink } from "@/lib/visit-photos/public-link";

/**
 * POST /api/visit-photos/link — strona `/zdjecie#<token>` (autopilot A4b), bez logowania.
 * Token wyłącznie w treści (fragment adresu nie dociera do serwera, A4-T1); bramki:
 * flaga, Origin, limit na IP, Zod (`src/lib/visit-photos/link-routes.ts`).
 *
 * Akcje (`action`):
 * - `open` — stan linku, nic nie zmienia: 200 `{ status }` (`pending`/`active` z nazwą i kontaktem salonu,
 *   `expired`, `withdrawn`, `invalid` — ten ostatni bez nazwy salonu);
 * - `decide` — decyzja linkiem decyzji: 200 z trwałym linkiem wycofania (gdy coś udzielono;
 *   wysyłany też e-mailem na adres z karty), 400 `CARD_REQUIRED` („social”/„galeria” bez „karta”,
 *   bez zapisu), 404 nieważny link, 410 po terminie;
 * - `withdraw` — wycofanie trwałym linkiem (jeden krok, usuwa całe zdjęcie): 200, 404 nieważny.
 *
 * `open` przy stanie `pending`/`active` zwraca też `preview`: czy strona może pobrać miniaturę.
 *
 * Flaga `VISIT_PHOTOS_ENABLED` wyłączona (art. 7 ust. 3 RODO — wycofanie działa zawsze):
 * `withdraw` działa jak przy włączonej; `open` odpowiada tylko dla trwałego linku wycofania
 * (`active` z nazwą salonu i `preview: false` albo `withdrawn`), każdy inny link → 404;
 * `decide` → 404. Origin, limit na IP i Zod obowiązują także wtedy.
 *
 * Pozostałe: 400 zła treść, 403 obce Origin, 429 limit, 500 błąd (w tym pusta nazwa salonu, T6,
 * i brak e-maila, telefonu i adresu salonu do informacji o przetwarzaniu).
 * Log bez tokenu.
 *
 * Tryb tylko do odczytu salonu nie blokuje (decyzja i wycofanie to prawa klientki, wpis
 * w EXCEPTIONS strażnika salon-write-access-guard).
 */
const INVALID_TEXT = "Ten link nie działa. Sprawdź, czy skopiowano go w całości.";
const EXPIRED_TEXT = "Ten link wygasł. Jeśli chcesz zdecydować o zdjęciu, poproś salon o nowy link.";
const CARD_REQUIRED_TEXT =
  "Zgoda na media społecznościowe albo galerię wymaga zgody na zachowanie zdjęcia w karcie.";
const ERROR_TEXT = "Nie udało się teraz zapisać. Spróbuj ponownie za chwilę.";

/** Akcje dostępne przy wyłączonej fladze: wycofanie i podgląd stanu linku wycofania. */
const availableWhenDisabled = (body: { action: string }) => body.action === "withdraw" || body.action === "open";

export async function POST(request: Request) {
  try {
    const read = await readPhotoLinkRequest(request, photoLinkActionBodySchema, { availableWhenDisabled });
    if (read instanceof NextResponse) return read;
    const body = read.data;
    const enabled = isVisitPhotosEnabled();

    if (body.action === "open") {
      const view = await openPhotoLink(body.token);
      // Bez flagi strona istnieje tylko dla trwałego linku wycofania; reszta jak dawniej → 404.
      if (!enabled && view.status !== "active" && view.status !== "withdrawn") {
        return photoLinkError(404, INVALID_TEXT);
      }
      const data = view.status === "pending" || view.status === "active" ? { ...view, preview: enabled } : view;
      return photoLinkJson({ success: true, data });
    }

    if (body.action === "withdraw") {
      const result = await withdrawPhotoLink(body.token);
      if (result.status === "invalid") return photoLinkError(404, INVALID_TEXT);
      return photoLinkJson({ success: true, data: { status: "withdrawn", salonName: result.salonName } });
    }

    const result = await decidePhotoLink(body.token, body.granted);
    if (result.status === "invalid") return photoLinkError(404, INVALID_TEXT);
    if (result.status === "expired") return photoLinkError(410, EXPIRED_TEXT);
    const withdrawalUrl = result.withdrawalToken ? photoConsentUrl(result.withdrawalToken) : null;
    const withdrawalEmailed = result.withdrawalToken
      ? await sendPhotoWithdrawalLinkEmail({
          salonId: result.salonId,
          clientId: result.clientId,
          salonName: result.salonName,
          withdrawalToken: result.withdrawalToken,
          recipientHash: result.recipientHash,
        })
      : false;
    return photoLinkJson({
      success: true,
      data: {
        status: "decided",
        salonName: result.salonName,
        granted: result.granted,
        photoDeleted: result.photoDeleted,
        withdrawalUrl,
        withdrawalEmailed,
      },
    });
  } catch (error) {
    if (error instanceof PhotoConsentError && error.code === "CARD_REQUIRED") {
      return photoLinkJson({ success: false, code: "CARD_REQUIRED", error: CARD_REQUIRED_TEXT }, 400);
    }
    // Bez tokenu w logu; pusta nazwa salonu (T6) i brak kontaktu jako osobne przyczyny dla dyżurnego.
    logger.error("[VisitPhotos] link action failed", {
      salonNameMissing: error instanceof PhotoConsentSalonNameError,
      salonContactMissing: error instanceof PhotoConsentSalonContactError,
      ...toErrorIdentity(error),
    });
    return photoLinkError(500, ERROR_TEXT);
  }
}
