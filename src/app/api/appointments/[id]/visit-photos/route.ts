import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { isValidUuid } from "@/lib/api-validation";
import { isForeignAppointment } from "@/lib/appointment-access";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { createRateLimit } from "@/lib/rate-limit";
import { readBodyBytesWithLimit } from "@/lib/request-body";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { appointments, visitPhotos } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { createVisitPhoto, VisitPhotoError, type VisitPhotoErrorCode } from "@/lib/visit-photos/repository";
import { PHOTO_UPLOAD_STATEMENTS_VERSION, STATEMENTS_OUTDATED_TEXT } from "@/lib/visit-photos/staff-statements";
import { VISIT_PHOTO_FILE_MAX_BYTES, VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES } from "@/lib/visit-photos/upload-limits";

/**
 * /api/appointments/[id]/visit-photos — „Zdjęcie pracy” w szczegółach wizyty
 * (autopilot A4a). Pytanie klientki o zgodę (link) przychodzi w A4b; do tego
 * czasu zdjęcie czeka w prywatnym zasobniku ze statusem `czeka_na_zgode`.
 *
 * GET — lista zdjęć wizyty (id, status, data dodania), bez bajtów: miniatury
 * idą przez `GET /api/visit-photos/[id]`, która sama sprawdza uprawnienia.
 * POST — wgranie zdjęcia (multipart: `file`, `basisConfirmed`, `noHealthData`, `statementsVersion`).
 *
 * Zasady:
 * - flaga `VISIT_PHOTOS_ENABLED` wyłączona → 404 przed sesją (trasa „nie istnieje”);
 * - salon WYŁĄCZNIE z sesji, wizyta przez `forSalon(salon z sesji)`; wizyta innego
 *   salonu albo cudza dla pracownika z ograniczonym dostępem → 404;
 * - powiązania zdjęcia (karta, pracownik, usługa) bierzemy z wiersza wizyty, nigdy
 *   z żądania; repozytorium sprawdza parę wizyta–karta ponownie w transakcji zapisu
 *   (wiersz wizyty zablokowany), więc zmiana klientki w trakcie wgrania → 404;
 * - zdjęcie tylko przy wizycie zakończonej i z kartą klientki (bez karty nie ma
 *   kogo zapytać o zgodę, a zdjęcie leżałoby bez celu) → inaczej 409;
 * - personel potwierdza dwie deklaracje (podstawa zrobienia zdjęcia — punkt A2-3
 *   runbooka; brak treści o zdrowiu — punkt R2) → bez nich 400; panel odsyła numer wersji
 *   treści, którą pokazał (`lib/visit-photos/staff-statements`): inny niż bieżący → 409
 *   `STATEMENTS_OUTDATED` (panel sprzed zmiany treści), a bieżący trafia do trwałego śladu zapisu;
 * - limity: ciało żądania czytane strumieniem z licznikiem bajtów (10 MB +
 *   narzut multipart, niezależnie od Content-Length; limit proxy Next jest wyżej,
 *   patrz lib/visit-photos/upload-limits), typ i liczba pikseli z bajtów
 *   (repozytorium; za duża rozdzielczość albo głębia → 413), 30 wgrań na godzinę
 *   na salon, 1 przetworzenie naraz na instancję i najwyżej 20 s w kolejce
 *   (`BUSY` → 503);
 * - salon w trybie tylko do odczytu → 403 (`requireWritableSalon`).
 *
 * Statusy: 400 zły id / brak pliku / deklaracje / zły obraz; 401 bez sesji;
 * 403 tryb tylko do odczytu, salon demo; 404 flaga, wizyta; 409 stan wizyty, nieaktualna treść oświadczeń;
 * 413 za duży plik albo obraz; 429 limit salonu; 503 instancja zajęta; 500 bez szczegółów.
 */

type Params = { params: Promise<{ id: string }> };

/** Wgrania na salon w oknie godziny — z zapasem na dzień pracy, nie na skrypt. */
const uploadRateLimit = createRateLimit({ interval: 60 * 60_000, limit: 30, prefix: "visit-photo-upload" });

const COMPLETED_STATUS = "completed";

const json = (status: number, body: Record<string, unknown>, headers?: HeadersInit) =>
  NextResponse.json(body, headers ? { status, headers } : { status });
const fail = (status: number, error: string, code?: string, headers?: HeadersInit) =>
  json(status, { success: false, error, ...(code ? { code } : {}) }, headers);

const NOT_FOUND = () => fail(404, "Nie znaleziono wizyty");

/** Komunikat dla kodów błędu repozytorium, które personel może naprawić sam. */
const REPOSITORY_ERRORS: Partial<Record<VisitPhotoErrorCode, { status: number; error: string; headers?: HeadersInit }>> = {
  INVALID_IMAGE: {
    status: 400,
    error:
      "Tego pliku nie da się dodać. Dozwolone są zdjęcia JPEG, PNG i WebP do 10 MB i 40 Mpx. " +
      "Zdjęcie HEIC z iPhone'a wybierz z galerii telefonu przez „Wybierz plik” — telefon zamieni je na JPEG.",
  },
  IMAGE_TOO_LARGE: {
    status: 413,
    error:
      "Zdjęcie ma za dużą rozdzielczość (najwyżej 40 Mpx) albo zbyt dużą głębię kolorów. " +
      "Zapisz je jako JPEG albo zmniejsz i spróbuj ponownie.",
  },
  BUSY: { status: 503, error: "Serwer przetwarza inne zdjęcia. Spróbuj za chwilę.", headers: { "Retry-After": "5" } },
  DEMO_SALON: { status: 403, error: "Salon demonstracyjny nie przyjmuje zdjęć." },
  DISABLED: { status: 404, error: "Nie znaleziono wizyty" },
  FOREIGN_REFERENCE: { status: 404, error: "Nie znaleziono wizyty" },
};

type AppointmentRow = {
  status: string;
  employeeId: string | null;
  clientId: string | null;
  serviceId: string | null;
};

async function loadAppointment(salonId: string, appointmentId: string): Promise<AppointmentRow | null> {
  return forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .select({
        status: appointments.status,
        employeeId: appointments.employeeId,
        clientId: appointments.clientId,
        serviceId: appointments.serviceId,
      })
      .from(appointments)
      .where(and(eq(appointments.id, appointmentId), eq(appointments.salonId, salonId)))
      .limit(1);
    return row ?? null;
  });
}

export async function GET(_request: Request, { params }: Params) {
  if (!isVisitPhotosEnabled()) return NOT_FOUND();
  try {
    const { id } = await params;
    if (!isValidUuid(id)) return fail(400, "Nieprawidłowy ID");

    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const { salonId } = guard.ctx;

    const appointment = await loadAppointment(salonId, id);
    if (!appointment || isForeignAppointment(guard.ctx, appointment.employeeId)) return NOT_FOUND();

    const photos = await forSalon(salonId).raw((tx) =>
      tx
        .select({ id: visitPhotos.id, status: visitPhotos.status, createdAt: visitPhotos.createdAt })
        .from(visitPhotos)
        .where(and(eq(visitPhotos.salonId, salonId), eq(visitPhotos.appointmentId, id)))
        .orderBy(asc(visitPhotos.createdAt))
    );
    return json(200, { success: true, data: { photos } }, { "Cache-Control": "private, no-store" });
  } catch (error) {
    logger.error("[VisitPhotos API] list error", { ...toErrorIdentity(error) });
    return fail(500, "Nie udało się wczytać zdjęć");
  }
}

export async function POST(request: Request, { params }: Params) {
  if (!isVisitPhotosEnabled()) return NOT_FOUND();
  try {
    const { id } = await params;
    if (!isValidUuid(id)) return fail(400, "Nieprawidłowy ID");

    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const { salonId, userId } = guard.ctx;

    const readOnly = await requireWritableSalon(salonId, "staff");
    if (readOnly) return readOnly;

    // Ciało czytane strumieniem z licznikiem bajtów: brak, fałszywy albo pominięty
    // (chunked) Content-Length nie omija limitu, a nadmiar nie trafia do pamięci.
    const body = await readBodyBytesWithLimit(request, VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES);
    if (body === null) return fail(413, "Plik jest za duży (najwyżej 10 MB).", "FILE_TOO_LARGE");

    const limit = await uploadRateLimit.checkAsync(salonId);
    if (!limit.success) {
      return fail(429, "Zbyt wiele zdjęć w krótkim czasie. Spróbuj ponownie później.", "RATE_LIMITED", {
        "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))),
      });
    }

    let form: FormData;
    try {
      // Multipart parsowany z ograniczonego bufora, nie z oryginalnego strumienia żądania.
      const contentType = request.headers.get("content-type") ?? "";
      form = await new Response(body, { headers: { "content-type": contentType } }).formData();
    } catch {
      return fail(400, "Nieprawidłowe dane żądania", "VALIDATION_FAILED");
    }
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return fail(400, "Wybierz zdjęcie.", "FILE_REQUIRED");
    if (file.size > VISIT_PHOTO_FILE_MAX_BYTES) return fail(413, "Plik jest za duży (najwyżej 10 MB).", "FILE_TOO_LARGE");
    if (form.get("basisConfirmed") !== "true" || form.get("noHealthData") !== "true") {
      return fail(400, "Potwierdź oba oświadczenia przed dodaniem zdjęcia.", "DECLARATIONS_REQUIRED");
    }
    // Personel potwierdził treść w wersji, którą pokazał panel; zapisujemy tylko bieżącą.
    if (form.get("statementsVersion") !== PHOTO_UPLOAD_STATEMENTS_VERSION) {
      return fail(409, STATEMENTS_OUTDATED_TEXT, "STATEMENTS_OUTDATED");
    }

    const appointment = await loadAppointment(salonId, id);
    if (!appointment || isForeignAppointment(guard.ctx, appointment.employeeId)) return NOT_FOUND();
    if (appointment.status !== COMPLETED_STATUS) {
      return fail(409, "Zdjęcie pracy można dodać dopiero po zakończeniu wizyty.", "APPOINTMENT_NOT_COMPLETED");
    }
    if (!appointment.clientId) {
      return fail(409, "Wizyta nie ma karty klientki, więc nie będzie kogo zapytać o zgodę.", "NO_CLIENT");
    }

    const photo = await createVisitPhoto({
      salonId,
      actorUserId: userId,
      appointmentId: id,
      clientId: appointment.clientId,
      employeeId: appointment.employeeId,
      serviceId: appointment.serviceId,
      data: Buffer.from(await file.arrayBuffer()),
      auditReason: "staff_declarations_confirmed",
      statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
    });
    return json(201, { success: true, data: { id: photo.id, status: photo.status, createdAt: photo.createdAt } });
  } catch (error) {
    if (error instanceof VisitPhotoError) {
      const mapped = REPOSITORY_ERRORS[error.code];
      if (mapped) return fail(mapped.status, mapped.error, error.code, mapped.headers);
    }
    logger.error("[VisitPhotos API] upload error", { ...toErrorIdentity(error) });
    return fail(500, "Nie udało się dodać zdjęcia");
  }
}
