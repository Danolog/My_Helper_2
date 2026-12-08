/**
 * Repozytorium zdjęć wizyt (autopilot A2b) — jedyne miejsce zapisu, odczytu
 * i usuwania wierszy `visit_photos` razem z obiektem w prywatnym zasobniku.
 *
 * Zasady (warunki recenzji A1/A2a):
 * - salonId przychodzi z sesji (trasa) albo z rekordu (cron); dane salonu
 *   wyłącznie przez `forSalon(salonId)`, nazwa obiektu do `readPrivate`
 *   i `deletePrivate` zawsze z wiersza, nigdy z żądania;
 * - przed `uploadPrivate` metadane obrazu (EXIF z GPS, modelem urządzenia
 *   i datą, XMP, ICC) są usuwane: zapisujemy ponownie zakodowane piksele
 *   (`stripImageMetadata`), a skrót SHA-256 liczymy z bajtów po usunięciu;
 * - usunięcie: NAJPIERW obiekt (`deletePrivate`), POTEM wiersz. Błąd po
 *   usunięciu obiektu zostawia wiersz bez obiektu (podgląd zwraca 404,
 *   ponowienie usuwa wiersz); odwrotna kolejność zostawiłaby obiekt, którego
 *   nikt już nie znajdzie;
 * - salon demo nie przyjmuje zdjęć (seed demo usuwa wizyty i karty demo bez
 *   wiedzy o obiektach; klucze NO ACTION z 0036 zatrzymałyby go błędem);
 * - zdjęcie z wpisem galerii (`gallery_photos.visit_photo_id`) ma kopię
 *   publiczną (po zgodzie na galerię, wyzwalacz z migracji 0038). Każde
 *   usunięcie zdjęcia (decyzja salonu, odmowa, wycofanie zgody, usunięcie
 *   karty) usuwa w tej samej operacji kopię publiczną, obiekt prywatny
 *   i wiersz; wpis galerii znika kaskadą razem z wierszem. Adres kopii,
 *   którego aplikacja nie umie usunąć (spoza wzorca albo ze źródła innego
 *   niż bieżący sterownik), nigdy nie jest pomijany po cichu. Ścieżki, które
 *   realizują żądanie osoby ze zdjęcia (usunięcie karty i usunięcie zdjęcia
 *   przez salon — art. 17 RODO; wycofanie zgody — art. 7 ust. 3; recenzje
 *   #775/Z2 i #780/Z1), nie zatrzymują się: wpis galerii i wiersz znikają,
 *   a obiekt zostaje do ręcznego sprzątnięcia z błędem w logu i śladem
 *   `visit_photo.public_copy_orphaned`. Pozostali wołający dostają błąd
 *   (fail-closed, domyślne `"throw"`);
 * - trwały ślad (`visit_photo_audit_events`, 365 dni, tylko dopisywanie; kopia w logu
 *   `[VisitPhotos] audit`): zdarzenie, salon, id zdjęcia, konto wykonujące, powód
 *   i numer wersji oświadczenia personelu — bez danych wprost identyfikujących klientkę (imienia, karty, wizyty).
 *   Wpis powstaje w transakcji operacji, której dotyczy (zapis, usunięcie, decyzja,
 *   wycofanie): bez wpisu nie ma operacji (wyjątek N1: wydanie linku zapisuje wpis po wysłaniu e-maila).
 *
 * Zapis działa tylko przy włączonej fladze `VISIT_PHOTOS_ENABLED`; usuwanie
 * zawsze (wyłączenie funkcji nie może zostawić wizerunku).
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import sharp from "sharp";
import { consentContactHash } from "@/lib/consents/contact";
import { isDemoSalon } from "@/lib/demo-salon";
import { isVisitPhotosEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import {
  appointments,
  clients,
  employees,
  galleryPhotos,
  services,
  visitPhotoAuditEvents,
  visitPhotos,
  type VisitPhotoAuditEvent,
} from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { deleteFile, resolveStorageDriver } from "@/lib/storage";
import {
  deletePrivate,
  newPrivateObjectName,
  PRIVATE_MAX_BYTES,
  uploadPrivate,
  type PrivateImageType,
} from "@/lib/storage-private";
import { isOwnUploadUrl } from "@/lib/upload-url";
import { VISIT_PHOTO_COPY_FOLDER } from "@/lib/visit-photos/public-copy-url";

export type VisitPhoto = typeof visitPhotos.$inferSelect;

export type VisitPhotoErrorCode =
  | "DISABLED"
  | "DEMO_SALON"
  | "INVALID_IMAGE"
  | "IMAGE_TOO_LARGE"
  | "BUSY"
  | "SUBJECT_REQUIRED"
  | "FOREIGN_REFERENCE"
  | "PUBLIC_COPY_UNRECOGNIZED";

/** Błąd biznesowy repozytorium; trasa mapuje kod na odpowiedź (bez szczegółów zdjęcia). */
export class VisitPhotoError extends Error {
  constructor(readonly code: VisitPhotoErrorCode) {
    super(`visit photo: ${code}`);
    this.name = "VisitPhotoError";
  }
}

/** Format wykryty przez sharp → typ treści prywatnego magazynu. */
const TYPE_BY_FORMAT: Record<string, PrivateImageType> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/**
 * Górna granica liczby pikseli przy dekodowaniu (warunek Ethana A4-1, rec. #775).
 * Plik 10 MB (np. PNG w jednym kolorze) może opisywać obraz 16k × 16k, którego
 * zdekodowanie zajmuje ponad 1 GB pamięci na jedno żądanie. 40 Mpx z zapasem
 * mieści zdjęcia z telefonów (48 Mpx z binningiem daje 12 Mpx); dla aparatów
 * 48 Mpx bez binningu stałą trzeba podnieść świadomie.
 */
export const VISIT_PHOTO_MAX_INPUT_PIXELS = 40_000_000;

/**
 * Budżet bajtów zdekodowanego obrazu: szerokość × wysokość × kanały × bajty
 * na próbkę, z nagłówka, przed dekodowaniem (warunek E785-1b, rec. #785).
 * Sam limit pikseli nie wystarcza: PNG 16-bit RGBA 40 Mpx to 320 MB bufora
 * pikseli z pliku 3 MB. 160 MB = 40 Mpx × RGBA 8-bit, więc każde zdjęcie
 * z telefonu (8-bit) w limicie pikseli mieści się też w budżecie.
 */
export const VISIT_PHOTO_MAX_DECODED_BYTES = 160_000_000;

/** Bajty na próbkę dla formatu pikseli libvips (`metadata().depth`); inny → odmowa. */
const BYTES_PER_SAMPLE: Record<string, number> = {
  uchar: 1,
  char: 1,
  ushort: 2,
  short: 2,
  uint: 4,
  int: 4,
  float: 4,
  double: 8,
};

/**
 * Ile zdjęć instancja przetwarza naraz i ile czeka w kolejce (E785-1a, rec. #785).
 * Instancja Cloud Run ma 1 GiB i 1 vCPU (infra/gcp/run-deploy.sh): jedno
 * przetworzenie w budżecie bajtów to do ~350 MB szczytu, dwa naraz ~720 MB plus
 * serwer Next i bufory ciał w kolejce — OOM zabiłby żądania wszystkich salonów
 * na instancji. Na 1 vCPU drugie przetworzenie nie daje przepustowości, tylko
 * podwaja pamięć. Podniesienie tej stałej wymaga świadomej zmiany `--memory`.
 * Nadmiar kolejki → BUSY (trasa: 503).
 */
export const VISIT_PHOTO_MAX_CONCURRENT = 1;
export const VISIT_PHOTO_MAX_QUEUED = 4;

/**
 * Limity czasu (E785-2, rec. #785): przetworzenie w sharp (przekroczenie →
 * INVALID_IMAGE, slot wolny) i oczekiwanie w kolejce (przekroczenie → BUSY).
 * Bez nich zawieszone dekodowanie trzyma jedyny slot i blokuje wszystkie
 * wgrania na instancji.
 */
export const VISIT_PHOTO_PROCESS_TIMEOUT_SECONDS = 20;
export const VISIT_PHOTO_QUEUE_WAIT_MS = 20_000;

let activeImageJobs = 0;
const waitingImageJobs: Array<() => void> = [];

/**
 * Czeka na slot przekazany przez kończące się zadanie. Po `VISIT_PHOTO_QUEUE_WAIT_MS`
 * czekający wypada z kolejki z BUSY. Przekazanie i limit czasu wykluczają się
 * (jeden wątek JS: albo `waiter` został już zdjęty z kolejki i wywołany, albo
 * timer usuwa go z kolejki, zanim ktoś go wywoła).
 */
function waitForImageSlot(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const waiter = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const index = waitingImageJobs.indexOf(waiter);
      if (index !== -1) waitingImageJobs.splice(index, 1);
      reject(new VisitPhotoError("BUSY"));
    }, VISIT_PHOTO_QUEUE_WAIT_MS);
    waitingImageJobs.push(waiter);
  });
}

/** Uruchamia przetworzenie obrazu w limicie jednoczesnych zadań instancji. */
async function withImageSlot<T>(job: () => Promise<T>): Promise<T> {
  if (activeImageJobs >= VISIT_PHOTO_MAX_CONCURRENT) {
    if (waitingImageJobs.length >= VISIT_PHOTO_MAX_QUEUED) throw new VisitPhotoError("BUSY");
    // Slot przechodzi wprost od kończącego zadania (licznik bez zmian); BUSY po limicie czasu.
    await waitForImageSlot();
  } else {
    activeImageJobs += 1;
  }
  try {
    return await job();
  } finally {
    // Slot przechodzi wprost na następnego czekającego (licznik się nie zmienia).
    const next = waitingImageJobs.shift();
    if (next) next();
    else activeImageJobs -= 1;
  }
}

export interface StrippedImage {
  data: Buffer;
  contentType: PrivateImageType;
}

/**
 * Ponowne zakodowanie obrazu bez metadanych. sharp domyślnie NIE przenosi
 * EXIF, XMP, IPTC ani ICC do wyniku (`keepMetadata` nie jest wołane), więc
 * GPS, model urządzenia i data wykonania znikają. `rotate()` bez argumentu
 * nanosi orientację z EXIF na piksele, zanim EXIF zniknie — zdjęcie z telefonu
 * nie obraca się po usunięciu metadanych. Typ wynika z bajtów, nie z nagłówka
 * żądania; inny format niż JPEG, PNG, WebP → INVALID_IMAGE.
 *
 * Obraz ponad `VISIT_PHOTO_MAX_INPUT_PIXELS` albo ponad budżet bajtów
 * `VISIT_PHOTO_MAX_DECODED_BYTES` → IMAGE_TOO_LARGE przed dekodowaniem pikseli:
 * nagłówek czyta `metadata()`, a `limitInputPixels` w obu wywołaniach sharp
 * jest drugą zaporą. Przetworzenie ponad `VISIT_PHOTO_PROCESS_TIMEOUT_SECONDS`
 * → INVALID_IMAGE. Kolory trafiają do sRGB (`toColourspace`), bo profil
 * ICC znika — zdjęcie z iPhone'a (Display P3) bez konwersji wyglądałoby na sprane.
 * Dekodowanie działa w limicie jednoczesnych zadań instancji (`BUSY` przy nadmiarze).
 */
export async function stripImageMetadata(input: Buffer): Promise<StrippedImage> {
  if (input.length === 0 || input.length > PRIVATE_MAX_BYTES) {
    throw new VisitPhotoError("INVALID_IMAGE");
  }
  return withImageSlot(() => reencodeWithoutMetadata(input));
}

async function reencodeWithoutMetadata(input: Buffer): Promise<StrippedImage> {
  const limits = { limitInputPixels: VISIT_PHOTO_MAX_INPUT_PIXELS };
  let header: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    header = await sharp(input, limits).metadata();
  } catch (error) {
    // `limitInputPixels` odrzuca ogromny obraz już przy nagłówku („exceeds pixel limit”).
    // Inny tekst błędu (np. po zmianie wersji sharp) kończy się bezpiecznym INVALID_IMAGE.
    if (error instanceof Error && /pixel limit/i.test(error.message)) throw new VisitPhotoError("IMAGE_TOO_LARGE");
    throw new VisitPhotoError("INVALID_IMAGE");
  }
  const contentType = header.format ? TYPE_BY_FORMAT[header.format] : undefined;
  if (!contentType) throw new VisitPhotoError("INVALID_IMAGE");
  if (!header.width || !header.height || !header.channels || !header.depth) {
    throw new VisitPhotoError("INVALID_IMAGE");
  }
  const bytesPerSample = BYTES_PER_SAMPLE[header.depth];
  if (!bytesPerSample) throw new VisitPhotoError("INVALID_IMAGE");
  const pixels = header.width * header.height;
  if (
    pixels > VISIT_PHOTO_MAX_INPUT_PIXELS ||
    pixels * header.channels * bytesPerSample > VISIT_PHOTO_MAX_DECODED_BYTES
  ) {
    throw new VisitPhotoError("IMAGE_TOO_LARGE");
  }

  const pipeline = sharp(input, limits)
    .timeout({ seconds: VISIT_PHOTO_PROCESS_TIMEOUT_SECONDS })
    .rotate()
    .toColourspace("srgb");
  const encoded =
    contentType === "image/jpeg"
      ? pipeline.jpeg({ quality: 90 })
      : contentType === "image/png"
        ? pipeline.png()
        : pipeline.webp({ quality: 90 });
  let data: Buffer;
  try {
    data = await encoded.toBuffer();
  } catch {
    // Uszkodzone piksele za poprawnym nagłówkiem, przekroczony limit pikseli albo czasu.
    throw new VisitPhotoError("INVALID_IMAGE");
  }
  if (data.length > PRIVATE_MAX_BYTES) throw new VisitPhotoError("INVALID_IMAGE");
  return { data, contentType };
}

/** Pola wpisu śladu: tylko identyfikatory techniczne i skrót HMAC odbiorcy (dane pseudonimizowane). */
export interface VisitPhotoAuditFields {
  salonId: string;
  photoId: string;
  /** Konto personelu; null = klientka z linku albo system. */
  actorUserId: string | null;
  reason?: string;
  /**
   * Numer wersji treści oświadczenia personelu (`./staff-statements.ts`). Wymagany dokładnie
   * przy `visit_photo.created` i `visit_photo.consent_link_issued` (CHECK w bazie).
   */
  statementVersion?: string;
  /** Skrót HMAC adresu odbiorcy linku (SEC-A4b-1, `./recipient-binding.ts`); nigdy adres. */
  recipientHash?: string;
}

/**
 * Wpis śladu w PODANEJ transakcji salonu: wycofanie transakcji wycofuje też wpis, a błąd zapisu
 * wpisu wycofuje operację (bez operacji bez śladu). Czas nadaje baza (wyzwalacz pilnuje czasu
 * transakcji). Kopia w logu dla bieżącej obsługi.
 */
export async function recordVisitPhotoAudit(
  tx: DbTx,
  event: VisitPhotoAuditEvent,
  fields: VisitPhotoAuditFields
): Promise<void> {
  await tx.insert(visitPhotoAuditEvents).values({
    salonId: fields.salonId,
    photoId: fields.photoId,
    event,
    actorUserId: fields.actorUserId,
    reason: fields.reason ?? null,
    statementVersion: fields.statementVersion ?? null,
    recipientHash: fields.recipientHash ?? null,
  });
  logger.info("[VisitPhotos] audit", { event, ...fields });
}

/**
 * Wpis śladu we własnej transakcji salonu — dla zdarzeń bez transakcji zapisu (odczyt, wysłany
 * link). Błąd zapisu wpisu przechodzi do wołającego: odczyt bez śladu nie wychodzi.
 */
export async function auditVisitPhoto(event: VisitPhotoAuditEvent, fields: VisitPhotoAuditFields): Promise<void> {
  await forSalon(fields.salonId).raw((tx) => recordVisitPhotoAudit(tx, event, fields));
}

export interface CreateVisitPhotoInput {
  /** Salon z sesji. */
  salonId: string;
  /** Konto personelu, które dodaje zdjęcie (do śladu). */
  actorUserId: string;
  appointmentId?: string | null;
  clientId?: string | null;
  employeeId?: string | null;
  serviceId?: string | null;
  /** Bajty z żądania — przed zapisem tracą metadane. */
  data: Buffer;
  /** Dodatkowy powód w śladzie zapisu (np. potwierdzone deklaracje personelu). */
  auditReason?: string;
  /** Numer wersji treści oświadczeń potwierdzonych przy dodaniu (`./staff-statements.ts`). */
  statementsVersion: string;
}

/** Czy każde podane powiązanie należy do salonu (wizyta, karta, pracownik, usługa). */
async function referencesBelongToSalon(tx: DbTx, salonId: string, input: CreateVisitPhotoInput): Promise<boolean> {
  const checks: Array<Promise<unknown[]>> = [];
  if (input.appointmentId) {
    checks.push(
      tx
        .select({ id: appointments.id })
        .from(appointments)
        .where(and(eq(appointments.id, input.appointmentId), eq(appointments.salonId, salonId)))
        .limit(1)
    );
  }
  if (input.clientId) {
    checks.push(
      tx
        .select({ id: clients.id })
        .from(clients)
        .where(and(eq(clients.id, input.clientId), eq(clients.salonId, salonId)))
        .limit(1)
    );
  }
  if (input.employeeId) {
    checks.push(
      tx
        .select({ id: employees.id })
        .from(employees)
        .where(and(eq(employees.id, input.employeeId), eq(employees.salonId, salonId)))
        .limit(1)
    );
  }
  if (input.serviceId) {
    checks.push(
      tx
        .select({ id: services.id })
        .from(services)
        .where(and(eq(services.id, input.serviceId), eq(services.salonId, salonId)))
        .limit(1)
    );
  }
  const results = await Promise.all(checks);
  return results.every((rows) => rows.length === 1);
}

/**
 * Skrót adresu e-mail karty w transakcji zapisu zdjęcia (migracja 0040, SEC-A4b-1) albo null
 * (zdjęcie bez karty, karta bez poprawnego adresu). `FOR SHARE` na wierszu karty: zmiana adresu
 * (`PUT /api/clients/[id]` blokuje kartę `FOR UPDATE`) czeka do końca INSERT, więc skrót
 * odpowiada adresowi, jaki karta miała przy zapisie zdjęcia. Link decyzji powstaje później tylko
 * dla tego samego adresu (`issuePhotoConsentLink`).
 */
async function cardEmailHashInTx(tx: DbTx, salonId: string, clientId: string | null): Promise<string | null> {
  if (!clientId) return null;
  const [card] = await tx
    .select({ email: clients.email })
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.salonId, salonId)))
    .limit(1)
    .for("share");
  return consentContactHash("email", card?.email);
}

/** Status wizyty, przy którym wolno przypiąć do niej zdjęcie pracy (A4a). */
const COMPLETED_APPOINTMENT_STATUS = "completed";

/**
 * Czy wizyta nadal ma tę samą kartę i jest zakończona — w transakcji zapisu,
 * z blokadą FOR SHARE wiersza wizyty do końca INSERT (warunek W2, rec. #785).
 * Między wczesnym sprawdzeniem a zapisem mija przetwarzanie obrazu (z kolejką
 * nawet kilka sekund); właściciel albo recepcja mogą w tym czasie zmienić
 * klientkę wizyty. Bez tego zdjęcie klientki A trafiłoby na kartę klientki B,
 * a od A4b to B decydowałaby o publikacji cudzego wizerunku.
 */
async function appointmentStillMatches(
  tx: DbTx,
  salonId: string,
  appointmentId: string,
  clientId: string | null
): Promise<boolean> {
  const [row] = await tx
    .select({ clientId: appointments.clientId, status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.id, appointmentId), eq(appointments.salonId, salonId)))
    .limit(1)
    .for("share");
  return !!row && row.clientId === clientId && row.status === COMPLETED_APPOINTMENT_STATUS;
}

/**
 * Zapis zdjęcia: metadane precz → obiekt w prywatnym zasobniku → wiersz.
 * Gdy zapis wiersza się nie uda, obiekt jest usuwany (bez osieroconego
 * wizerunku); błąd tego sprzątania trafia do logu i nie zasłania pierwotnego
 * błędu zapisu (uwaga U1, rec. #775). Zdjęcie przy wizycie: w transakcji INSERT
 * wizyta musi nadal mieć podaną kartę i być zakończona (`appointmentStillMatches`),
 * inaczej FOREIGN_REFERENCE i obiekt jest sprzątany. Woła ją trasa
 * `POST /api/appointments/[id]/visit-photos` (panel wizyty, A4a).
 */
export async function createVisitPhoto(input: CreateVisitPhotoInput): Promise<VisitPhoto> {
  const { salonId } = input;
  if (!isVisitPhotosEnabled()) throw new VisitPhotoError("DISABLED");
  if (isDemoSalon(salonId)) throw new VisitPhotoError("DEMO_SALON");
  if (!input.appointmentId && !input.clientId) throw new VisitPhotoError("SUBJECT_REQUIRED");

  const repo = forSalon(salonId);
  if (!(await repo.raw((tx) => referencesBelongToSalon(tx, salonId, input)))) {
    throw new VisitPhotoError("FOREIGN_REFERENCE");
  }

  const { data, contentType } = await stripImageMetadata(input.data);
  const contentHash = createHash("sha256").update(data).digest("hex");
  const objectName = newPrivateObjectName(salonId, contentType);
  await uploadPrivate(salonId, objectName, data, contentType);

  let row: VisitPhoto | undefined;
  try {
    row = await repo.raw(async (tx) => {
      if (
        input.appointmentId &&
        !(await appointmentStillMatches(tx, salonId, input.appointmentId, input.clientId ?? null))
      ) {
        throw new VisitPhotoError("FOREIGN_REFERENCE");
      }
      const clientEmailHash = await cardEmailHashInTx(tx, salonId, input.clientId ?? null);
      const [inserted] = await tx
        .insert(visitPhotos)
        .values({
          salonId,
          appointmentId: input.appointmentId ?? null,
          clientId: input.clientId ?? null,
          employeeId: input.employeeId ?? null,
          serviceId: input.serviceId ?? null,
          objectName,
          contentHash,
          clientEmailHash,
        })
        .returning();
      if (inserted) {
        await recordVisitPhotoAudit(tx, "visit_photo.created", {
          salonId,
          photoId: inserted.id,
          actorUserId: input.actorUserId,
          statementVersion: input.statementsVersion,
          ...(input.auditReason ? { reason: input.auditReason } : {}),
        });
      }
      return inserted;
    });
  } catch (error) {
    await cleanUpOrphanObject(salonId, objectName);
    throw error;
  }
  if (!row) {
    await cleanUpOrphanObject(salonId, objectName);
    throw new Error("visit photo: insert returned no row");
  }
  return row;
}

/**
 * Usuwa obiekt, dla którego nie powstał wiersz. Błąd usunięcia trafia do logu
 * (tylko id salonu), a wołający rzuca pierwotny błąd. Obiekt bez wiersza znika
 * najpóźniej z cyklem życia zasobnika (30 dni).
 */
async function cleanUpOrphanObject(salonId: string, objectName: string): Promise<void> {
  try {
    await deletePrivate(salonId, objectName);
  } catch (cleanupError) {
    logger.error("[VisitPhotos] orphan object cleanup failed", { salonId, ...toErrorIdentity(cleanupError) });
  }
}

/** Wiersz zdjęcia w salonie z sesji albo null (obcy salon i brak = to samo). */
export function findVisitPhoto(salonId: string, photoId: string): Promise<VisitPhoto | null> {
  return forSalon(salonId).findOne(visitPhotos, photoId);
}

/**
 * Co zrobić z kopią publiczną, której aplikacja nie umie usunąć:
 * - `"throw"` (domyślnie): błąd `PUBLIC_COPY_UNRECOGNIZED`, transakcja wycofana,
 *   nic nie znika — kopia nie zostaje bez wiersza, który ją wskazuje. Dla
 *   ścieżek salonu, które NIE realizują żądania osoby ze zdjęcia (np. cofnięcie
 *   publikacji w A5);
 * - `"orphan"`: ścieżki realizujące żądanie osoby ze zdjęcia, które nie mogą
 *   się wywrócić na adresie kopii (np. po zmianie zasobnika każda dawna kopia
 *   jest nierozpoznana): usunięcie karty i usunięcie zdjęcia przez salon
 *   (art. 17 RODO), wycofanie zgody (art. 7 ust. 3). Wpis galerii znika kaskadą
 *   z wierszem, obiekt zostaje do ręcznego sprzątnięcia (błąd w logu, ślad
 *   `visit_photo.public_copy_orphaned`, procedura w docs/runbook-zdjecia-wizyt.md).
 */
export type UnrecognizedCopyPolicy = "throw" | "orphan";

/** Bieżący sterownik zapisu albo null przy błędnej konfiguracji (fail-closed). */
function currentStorageDriver(): ReturnType<typeof resolveStorageDriver> | null {
  try {
    return resolveStorageDriver();
  } catch {
    return null;
  }
}

/**
 * Usuwa kopie publiczne (wpisy galerii) podanych zdjęć z zasobnika publicznego.
 * Kopia jest rozpoznana, gdy adres pasuje do wzorca wspólnego z wyzwalaczem
 * (folder `zdjecia-wizyt/<salonId>/` TEGO salonu pod dokładnym prefiksem) i do
 * źródła BIEŻĄCEGO sterownika — tylko taki adres `deleteFile` umie usunąć.
 * Nierozpoznany adres: zgodnie z `onUnrecognized` (nigdy ciche pominięcie).
 * Błąd zasobnika przerywa operację (transakcja wycofana, ponowienie usuwa resztę).
 */
async function deletePublicCopiesInTx(
  tx: DbTx,
  salonId: string,
  photoIds: string[],
  actorUserId: string | null,
  reason: string,
  onUnrecognized: UnrecognizedCopyPolicy
): Promise<void> {
  const copies = await tx
    .select({ photoId: galleryPhotos.visitPhotoId, url: galleryPhotos.afterPhotoUrl })
    .from(galleryPhotos)
    .where(
      and(
        eq(galleryPhotos.salonId, salonId),
        inArray(galleryPhotos.visitPhotoId, photoIds),
        isNotNull(galleryPhotos.afterPhotoUrl)
      )
    );
  const driver = currentStorageDriver();
  for (const copy of copies) {
    if (!copy.url || !copy.photoId) continue;
    const match = isOwnUploadUrl(copy.url, { folder: VISIT_PHOTO_COPY_FOLDER, salonId });
    if (!match.ok || match.origin !== driver) {
      // Bez adresu w logu (adres kopii wskazuje wizerunek); id zdjęcia i salonu wystarczą,
      // bo folder `zdjecia-wizyt/<salonId>/` zawiera wyłącznie kopie z wpisów galerii.
      if (onUnrecognized === "throw") {
        logger.error("[VisitPhotos] public copy not recognized", { salonId, photoId: copy.photoId });
        throw new VisitPhotoError("PUBLIC_COPY_UNRECOGNIZED");
      }
      logger.error("[VisitPhotos] public copy needs manual cleanup", { salonId, photoId: copy.photoId });
      await recordVisitPhotoAudit(tx, "visit_photo.public_copy_orphaned", { salonId, photoId: copy.photoId, actorUserId, reason });
      continue;
    }
    await deleteFile(copy.url);
    await recordVisitPhotoAudit(tx, "visit_photo.public_copy_deleted", { salonId, photoId: copy.photoId, actorUserId, reason });
  }
}

/**
 * Usuwa zdjęcia w PODANEJ transakcji salonu, w kolejności: kopia publiczna
 * (wpis galerii), obiekt prywatny, wiersz (wpis galerii znika kaskadą). Dla
 * ścieżek, które usuwają zdjęcia razem z czymś innym w jednej transakcji
 * (usunięcie karty klientki, wycofanie zgody). Zwraca liczbę usuniętych wierszy.
 * `onUnrecognized` — patrz `UnrecognizedCopyPolicy`.
 */
export async function deletePhotosInTx(
  tx: DbTx,
  salonId: string,
  photos: Array<Pick<VisitPhoto, "id" | "objectName">>,
  actorUserId: string | null,
  reason: string,
  onUnrecognized: UnrecognizedCopyPolicy = "throw"
): Promise<number> {
  if (photos.length === 0) return 0;
  const ids = photos.map((p) => p.id);
  await deletePublicCopiesInTx(tx, salonId, ids, actorUserId, reason, onUnrecognized);
  for (const photo of photos) {
    await deletePrivate(salonId, photo.objectName);
  }
  const deleted = await tx
    .delete(visitPhotos)
    .where(and(eq(visitPhotos.salonId, salonId), inArray(visitPhotos.id, ids)))
    .returning({ id: visitPhotos.id });
  for (const { id } of deleted) {
    await recordVisitPhotoAudit(tx, "visit_photo.deleted", { salonId, photoId: id, actorUserId, reason });
  }
  return deleted.length;
}

/**
 * Usunięcie jednego zdjęcia przez salon (`DELETE /api/visit-photos/[id]`,
 * droga salonu do art. 17 RODO dla jednego zdjęcia bez usuwania karty).
 * Nierozpoznana kopia publiczna nie blokuje usunięcia (`"orphan"`, warunek
 * Leo/Z1 recenzji #780). false = brak zdjęcia w tym salonie (trasa: 404).
 */
export async function deleteVisitPhoto(
  salonId: string,
  photoId: string,
  actorUserId: string | null,
  reason = "salon"
): Promise<boolean> {
  return forSalon(salonId).raw(async (tx) => {
    const photos = await tx
      .select({ id: visitPhotos.id, objectName: visitPhotos.objectName })
      .from(visitPhotos)
      .where(and(eq(visitPhotos.id, photoId), eq(visitPhotos.salonId, salonId)));
    return (await deletePhotosInTx(tx, salonId, photos, actorUserId, reason, "orphan")) > 0;
  });
}

/** Stały kod logu: kopia publiczna została bez wpisu galerii (sprząta ją cron retencji). */
export const PUBLIC_COPY_ORPHANED_CODE = "public_copy_orphaned";

/** Stały kod logu: ślad usunięcia kopii nie zapisał się po zatwierdzeniu usunięcia wpisu. */
export const PUBLIC_COPY_AUDIT_FAILED_CODE = "public_copy_audit_failed";

/**
 * Usunięcie wpisu galerii powiązanego ze zdjęciem wizyty (`DELETE /api/gallery/[id]`, warunek
 * Leo/Z3 recenzji #780): wpis znika w transakcji salonu, a dopiero po jej zatwierdzeniu znika
 * kopia publiczna i zapisuje się ślad. Gdyby plik znikał przed zatwierdzeniem, nieudane
 * zatwierdzenie zostawiłoby wpis z adresem do usuniętego pliku. Samo zdjęcie wizyty i zgody
 * zostają — salon zdejmuje zdjęcie tylko z galerii.
 *
 * Usunięcie wpisu nie zatrzymuje się na kopii (polityka `"orphan"`): adres nierozpoznany albo
 * błąd zasobnika → błąd w logu ze stałym kodem `public_copy_orphaned` (bez adresu) i ślad
 * `visit_photo.public_copy_orphaned`; obiekt bez wpisu usuwa cron retencji
 * (`cleanupOrphanedVisitPhotoCopies`). Wpis jest już usunięty, więc błąd zapisu śladu nie cofa
 * operacji: trafia do logu z kodem `public_copy_audit_failed`. false = brak wpisu w tym salonie.
 */
export async function deleteGalleryEntryOfVisitPhoto(
  salonId: string,
  galleryEntryId: string,
  actorUserId: string | null
): Promise<boolean> {
  const entry = await forSalon(salonId).raw(async (tx) => {
    const [found] = await tx
      .select({ id: galleryPhotos.id, photoId: galleryPhotos.visitPhotoId, url: galleryPhotos.afterPhotoUrl })
      .from(galleryPhotos)
      .where(and(eq(galleryPhotos.id, galleryEntryId), eq(galleryPhotos.salonId, salonId)))
      .limit(1)
      .for("update");
    if (!found) return null;
    await tx.delete(galleryPhotos).where(and(eq(galleryPhotos.id, galleryEntryId), eq(galleryPhotos.salonId, salonId)));
    return found;
  });
  if (!entry) return false;
  if (entry.photoId && entry.url) {
    await removeCopyOfDeletedEntry(salonId, entry.photoId, entry.url, actorUserId);
  }
  return true;
}

/** Kopia publiczna po zatwierdzonym usunięciu wpisu: usunięcie pliku (albo orphaned) i ślad. */
async function removeCopyOfDeletedEntry(
  salonId: string,
  photoId: string,
  url: string,
  actorUserId: string | null
): Promise<void> {
  const fields = { salonId, photoId, actorUserId, reason: "gallery_entry_deleted" };
  const match = isOwnUploadUrl(url, { folder: VISIT_PHOTO_COPY_FOLDER, salonId });
  let removed = false;
  if (match.ok && match.origin === currentStorageDriver()) {
    try {
      await deleteFile(url);
      removed = true;
    } catch (error) {
      logger.error("[VisitPhotos] public copy orphaned", {
        code: PUBLIC_COPY_ORPHANED_CODE,
        salonId,
        photoId,
        ...toErrorIdentity(error),
      });
    }
  } else {
    logger.error("[VisitPhotos] public copy orphaned", { code: PUBLIC_COPY_ORPHANED_CODE, salonId, photoId });
  }
  try {
    await auditVisitPhoto(removed ? "visit_photo.public_copy_deleted" : "visit_photo.public_copy_orphaned", fields);
  } catch (error) {
    logger.error("[VisitPhotos] public copy audit failed", {
      code: PUBLIC_COPY_AUDIT_FAILED_CODE,
      salonId,
      photoId,
      ...toErrorIdentity(error),
    });
  }
}

/**
 * Usunięcie karty klientki (art. 17 RODO): zdjęcia przypięte do karty ORAZ do
 * wizyt tej karty — wizyty zostają zanonimizowane, a zdjęcie przypięte tylko
 * do wizyty nadal pokazuje tę osobę. Woła ją trasa `DELETE /api/clients/[id]`
 * w swojej transakcji, PRZED anonimizacją i DELETE karty (bez tego klucze
 * NO ACTION z 0036 dają 23503).
 */
export async function deleteVisitPhotosOfClient(
  tx: DbTx,
  salonId: string,
  clientId: string,
  actorUserId: string | null
): Promise<number> {
  const clientAppointments = tx
    .select({ id: appointments.id })
    .from(appointments)
    .where(and(eq(appointments.clientId, clientId), eq(appointments.salonId, salonId)));
  const photos = await tx
    .select({ id: visitPhotos.id, objectName: visitPhotos.objectName })
    .from(visitPhotos)
    .where(
      and(
        eq(visitPhotos.salonId, salonId),
        or(eq(visitPhotos.clientId, clientId), inArray(visitPhotos.appointmentId, clientAppointments))
      )
    );
  // Art. 17: nierozpoznana kopia nie blokuje usunięcia karty (ślad i ręczne sprzątnięcie obiektu).
  return deletePhotosInTx(tx, salonId, photos, actorUserId, "client_deleted", "orphan");
}
