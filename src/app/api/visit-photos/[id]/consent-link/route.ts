import { NextResponse } from "next/server";
import { z } from "zod";
import { isValidUuid } from "@/lib/api-validation";
import { PhotoConsentSalonNameError } from "@/lib/consents/texts";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { createRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { PhotoConsentError } from "@/lib/visit-photos/consents";
import { sendPhotoConsentRequestEmail } from "@/lib/visit-photos/link-email";
import { findVisitPhoto } from "@/lib/visit-photos/repository";

/**
 * POST /api/visit-photos/[id]/consent-link — „Poproś o zgodę e-mailem” (autopilot A4b):
 * wydaje link decyzji (`/zdjecie#<token>`) i wysyła go na adres e-mail z karty klientki
 * wskazanej przez zdjęcie. Wejście to id zdjęcia i oświadczenie personelu
 * `{ "recipientConfirmed": true }` („adres e-mail na karcie podała klientka i link trafi do niej”,
 * warunek z recenzji #792; konto i czas oświadczenia zostają trwale przy zdjęciu, a po decyzji
 * w wierszach zgody). Salon z sesji, adres z karty (nigdy z żądania). Ponowna wysyłka unieważnia
 * poprzedni link. Token nie wraca w odpowiedzi.
 *
 * Uprawnienia jak podgląd zdjęcia: właściciel i recepcja — każde zdjęcie salonu; pracownik —
 * tylko zdjęcie przypisane do niego. Tryb tylko do odczytu → 403 (wysyłka to praca salonu).
 *
 * Statusy: 404 flaga wyłączona (przed sesją) albo zdjęcie spoza salonu; 400 zły format id albo
 * brak oświadczenia; 401 bez sesji; 403 brak uprawnień albo tryb tylko do odczytu; 409 `NO_CLIENT`
 * (zdjęcie bez karty), `ALREADY_DECIDED`, `NO_EMAIL` (karta bez poprawnego adresu — nic nie
 * wydano), `CARD_EMAIL_CHANGED` (adres na karcie inny niż przy zrobieniu zdjęcia — link dla tego
 * zdjęcia nie powstanie);
 * 429 ponad 30 wysyłek na godzinę na salon; 502 wysyłka nie wyszła; 500 błąd.
 */
const sendRateLimit = createRateLimit({ interval: 60 * 60_000, limit: 30, prefix: "photo-consent-link" });

type RouteParams = { params: Promise<{ id: string }> };

const NOT_FOUND = () => NextResponse.json({ success: false, error: "Nie znaleziono zdjęcia" }, { status: 404 });

function conflict(code: string, error: string) {
  return NextResponse.json({ success: false, code, error }, { status: 409 });
}

/** Oświadczenie personelu: wyłącznie `true`; brak, `false` albo inne pola → 400. */
const bodySchema = z.object({ recipientConfirmed: z.literal(true) }).strict();

const NOT_CONFIRMED_TEXT = "Potwierdź, że adres e-mail na karcie podała klientka i link trafi do niej.";

const notConfirmed = () =>
  NextResponse.json({ success: false, code: "RECIPIENT_NOT_CONFIRMED", error: NOT_CONFIRMED_TEXT }, { status: 400 });

/** Treść żądania albo null (zły JSON albo brak oświadczenia). */
async function readConfirmation(request: Request): Promise<z.output<typeof bodySchema> | null> {
  try {
    const parsed = bodySchema.safeParse(await request.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const cardEmailChanged = () =>
  conflict(
    "CARD_EMAIL_CHANGED",
    "Adres e-mail na karcie jest inny niż w chwili zrobienia tego zdjęcia (albo karta nie miała wtedy adresu), więc link do decyzji o tym zdjęciu nie powstanie. Zdjęcie zostanie usunięte automatycznie po 30 dniach. Przy następnym zdjęciu link zadziała."
  );

const noEmail = () =>
  conflict(
    "NO_EMAIL",
    "Karta klientki nie ma poprawnego adresu e-mail. Link do decyzji o tym zdjęciu nie powstanie. Uzupełnij adres na karcie, a link zadziała przy następnym zdjęciu."
  );

export async function POST(request: Request, { params }: RouteParams) {
  if (!isVisitPhotosEnabled()) return NOT_FOUND();
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator zdjęcia" }, { status: 400 });
    }

    const { ctx, error } = await requireSalonStaff();
    if (error) return error;

    const readOnly = await requireWritableSalon(ctx.salonId);
    if (readOnly) return readOnly;

    const confirmation = await readConfirmation(request);
    if (!confirmation) return notConfirmed();

    const photo = await findVisitPhoto(ctx.salonId, id);
    if (!photo || photo.status === "wygasly") return NOT_FOUND();
    if (ctx.role === "employee" && (!ctx.employeeId || photo.employeeId !== ctx.employeeId)) {
      return NextResponse.json({ success: false, error: "Brak uprawnien" }, { status: 403 });
    }

    const limit = await sendRateLimit.checkAsync(ctx.salonId);
    if (!limit.success) {
      return NextResponse.json(
        { success: false, error: "Za dużo wysyłek w krótkim czasie. Spróbuj ponownie później." },
        { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))) } }
      );
    }

    const result = await sendPhotoConsentRequestEmail(ctx.salonId, photo.id, {
      actorUserId: ctx.userId,
      recipientConfirmed: confirmation.recipientConfirmed,
    });
    if (result.sent) return NextResponse.json({ success: true, data: { channel: "email" } });
    if (result.reason === "no_email") return noEmail();
    if (result.reason === "send_failed") {
      return NextResponse.json(
        { success: false, error: "Nie udało się wysłać e-maila. Spróbuj ponownie za chwilę." },
        { status: 502 }
      );
    }
    logger.error("[VisitPhotos API] consent link url unavailable", { salonId: ctx.salonId, photoId: photo.id });
    return NextResponse.json({ success: false, error: "Nie udało się przygotować linku" }, { status: 500 });
  } catch (error) {
    if (error instanceof PhotoConsentError) {
      // Adres zniknął z karty między sprawdzeniem a wydaniem linku (SEC-A4b-1): nic nie wydano.
      if (error.code === "NO_EMAIL") return noEmail();
      if (error.code === "CARD_EMAIL_CHANGED") return cardEmailChanged();
      if (error.code === "RECIPIENT_NOT_CONFIRMED") return notConfirmed();
      if (error.code === "NO_CLIENT") return conflict("NO_CLIENT", "Zdjęcie nie jest przypisane do karty klientki.");
      if (error.code === "ALREADY_DECIDED") return conflict("ALREADY_DECIDED", "Klientka już zdecydowała o tym zdjęciu.");
      if (error.code === "NOT_FOUND" || error.code === "DISABLED") return NOT_FOUND();
    }
    logger.error("[VisitPhotos API] consent link error", {
      salonNameMissing: error instanceof PhotoConsentSalonNameError,
      ...toErrorIdentity(error),
    });
    return NextResponse.json({ success: false, error: "Nie udało się wysłać prośby o zgodę" }, { status: 500 });
  }
}
