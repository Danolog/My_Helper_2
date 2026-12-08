/**
 * Kolejka „Gotowe do publikacji” (autopilot A5): zdjęcia wizyt z aktywną zgodą klientki
 * na publikację, gotowy opis posta i dodanie zdjęcia do galerii salonu.
 *
 * Zasady:
 * - zdjęcie trafia do kolejki tylko z aktywną zgodą na DOKŁADNIE to zdjęcie: wiersz rejestru
 *   ze skrótem bajtów równym skrótowi zdjęcia (`photo_hash = content_hash`), decyzja
 *   `udzielona`, potwierdzona i niewycofana, zakres `zdjecie_social` albo `zdjecie_galeria`.
 *   Wycofanie zgody usuwa zdjęcie (`withdrawPhotoConsent`), więc znika też z kolejki;
 * - salon publikuje ręcznie (kopiuje opis, pobiera zdjęcie, wkleja w Instagramie albo na
 *   Facebooku). Aplikacja nie łączy się z Meta i niczego nie publikuje sama;
 * - „Oznacz jako opublikowane” zapisuje opis i czas (`caption`, `caption_source`,
 *   `shared_at`) tylko przy aktywnej zgodzie na media społecznościowe. Status zostaje bez
 *   zmian: `udostepniony` wymaga w bazie potwierdzeń personelu (pełnoletność, zdrowie)
 *   w kolumnach, których panel jeszcze nie zbiera (CHECK `visit_photos_ready_confirmed`);
 * - opis z szablonu (0 zł) mówi tylko o usłudze i salonie: bez imienia i danych klientki;
 * - galeria: kopia publiczna powstaje z bajtów prywatnego obiektu, czyli z bajtów po
 *   `stripImageMetadata` (skrót sprawdzany przed wysłaniem), w folderze
 *   `zdjecia-wizyt/<salonId>/`; adres wpisu pochodzi wyłącznie z wyniku zapisu i musi pasować
 *   do wzorca wspólnego z wyzwalaczem `gallery_photos_consent_guard` (warunek A5-4).
 *   Wyzwalacz i tak odrzuca wpis bez aktywnej zgody na galerię.
 *
 * Wszystko przez `forSalon(salonId)` z jawnym `eq(salonId)`; salon przychodzi z sesji.
 * Log: tylko id salonu i zdjęcia, nigdy adres kopii ani dane klientki.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { clientConsents, galleryPhotos, salons, services, visitPhotos, VISIT_PHOTO_CAPTION_MAX } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { deleteFile, resolveStorageDriver, upload } from "@/lib/storage";
import { PRIVATE_MAX_BYTES, readPrivate, type PrivateImageType } from "@/lib/storage-private";
import { isOwnUploadUrl } from "@/lib/upload-url";
import { VISIT_PHOTO_COPY_FOLDER } from "./public-copy-url";

/** Zakresy zgody, które wpuszczają zdjęcie do kolejki. */
export const PUBLICATION_SCOPES = ["zdjecie_social", "zdjecie_galeria"] as const;
export type PublicationScope = (typeof PUBLICATION_SCOPES)[number];

/** Źródło opisu posta (te same wartości pilnuje CHECK `visit_photos_caption_source_valid`). */
export type PublicationCaptionSource = "szablon" | "ai";

/** Najwięcej pozycji w kolejce naraz (zdjęcie bez decyzji i tak znika po 30 dniach). */
export const PUBLICATION_QUEUE_LIMIT = 100;

/** Pozycja kolejki: bez danych klientki (imienia, karty, wizyty). */
export interface PublicationQueueItem {
  id: string;
  createdAt: Date;
  serviceName: string | null;
  /** Zgoda na media społecznościowe salonu: opis, pobranie i oznaczenie publikacji. */
  social: boolean;
  /** Zgoda na galerię salonu w MyHelper. */
  gallery: boolean;
  /** Zdjęcie ma już wpis w galerii salonu. */
  inGallery: boolean;
  /** Zapisany opis (przy oznaczeniu publikacji) albo null. */
  caption: string | null;
  captionSource: PublicationCaptionSource | null;
  /** Kiedy salon oznaczył zdjęcie jako opublikowane; null = jeszcze nie. */
  sharedAt: Date | null;
  /** Opis z szablonu (0 zł) do skopiowania od razu. */
  templateCaption: string;
}

export type PublicationErrorCode =
  | "NOT_FOUND"
  | "NO_SOCIAL_CONSENT"
  | "NO_GALLERY_CONSENT"
  | "ALREADY_IN_GALLERY"
  | "PHOTO_UNAVAILABLE"
  | "PUBLIC_COPY_UNRECOGNIZED";

/** Błąd biznesowy kolejki; trasa mapuje kod na odpowiedź. */
export class PublicationError extends Error {
  constructor(readonly code: PublicationErrorCode) {
    super(`visit photo publication: ${code}`);
    this.name = "PublicationError";
  }
}

/**
 * Ile sekund pamięć podręczna (GCS, przeglądarka) może trzymać kopię publiczną. Wycofanie zgody
 * usuwa kopię od razu, ale pośrednik oddawałby ją do końca tego czasu (domyślnie w GCS godzinę);
 * 30 s mieści się w obietnicy „znika w mniej niż minutę”.
 */
export const VISIT_PHOTO_COPY_CACHE_SECONDS = 30;

/** Rozszerzenie pliku kopii publicznej dla typu z prywatnego zasobnika. */
const COPY_EXTENSION: Record<PrivateImageType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Opis posta z szablonu (0 zł, bez AI): usługa i salon, zachęta do wizyty. Bez imienia
 * i danych klientki; neutralny językowo (klienci obu płci). Długość mieści się w limicie posta.
 */
export function buildTemplateCaption(input: { serviceName: string | null; salonName: string | null }): string {
  const service = input.serviceName?.trim();
  const salon = input.salonName?.trim();
  const work = service ? `Efekt usługi „${service}”` : "Efekt naszej pracy";
  const where = salon ? ` w salonie ${salon}` : "";
  return `${work}${where}. Chcesz taki sam? Umów wizytę — zapraszamy!`.slice(0, VISIT_PHOTO_CAPTION_MAX);
}

/**
 * Aktywne zgody na publikację zdjęć salonu (jedno zdjęcie albo wszystkie): skrót bajtów zgody
 * równy skrótowi zdjęcia, decyzja udzielona, potwierdzona i niewycofana. Zdjęcie `wygasly` pomijane.
 */
function activePublicationConsents(tx: DbTx, salonId: string, photoId?: string) {
  return tx
    .select({ photoId: visitPhotos.id, purpose: clientConsents.purpose })
    .from(clientConsents)
    .innerJoin(
      visitPhotos,
      and(
        eq(visitPhotos.id, clientConsents.visitPhotoId),
        eq(visitPhotos.contentHash, clientConsents.photoHash),
        eq(visitPhotos.salonId, salonId)
      )
    )
    .where(
      and(
        eq(clientConsents.salonId, salonId),
        inArray(clientConsents.purpose, [...PUBLICATION_SCOPES]),
        eq(clientConsents.decision, "udzielona"),
        isNotNull(clientConsents.confirmedAt),
        isNull(clientConsents.withdrawnAt),
        ne(visitPhotos.status, "wygasly"),
        ...(photoId ? [eq(visitPhotos.id, photoId)] : [])
      )
    );
}

/** Zakresy zgody na publikację jednego zdjęcia w podanej transakcji. */
async function publicationScopesInTx(tx: DbTx, salonId: string, photoId: string): Promise<Set<string>> {
  const rows = await activePublicationConsents(tx, salonId, photoId);
  return new Set(rows.map((row) => row.purpose));
}

/** Nazwa salonu do opisu z szablonu. */
async function salonNameInTx(tx: DbTx, salonId: string): Promise<string | null> {
  const [row] = await tx.select({ name: salons.name }).from(salons).where(eq(salons.id, salonId)).limit(1);
  return row?.name ?? null;
}

/** Kolejka „Gotowe do publikacji”: najnowsze zdjęcia z aktywną zgodą na social albo galerię. */
export async function listPublicationQueue(salonId: string): Promise<PublicationQueueItem[]> {
  return forSalon(salonId).raw(async (tx) => {
    const consents = await activePublicationConsents(tx, salonId);
    const scopes = new Map<string, Set<string>>();
    for (const row of consents) {
      const set = scopes.get(row.photoId) ?? new Set<string>();
      set.add(row.purpose);
      scopes.set(row.photoId, set);
    }
    if (scopes.size === 0) return [];

    const photos = await tx
      .select({
        id: visitPhotos.id,
        createdAt: visitPhotos.createdAt,
        caption: visitPhotos.caption,
        captionSource: visitPhotos.captionSource,
        sharedAt: visitPhotos.sharedAt,
        serviceName: services.name,
        galleryEntryId: galleryPhotos.id,
      })
      .from(visitPhotos)
      .leftJoin(services, and(eq(services.id, visitPhotos.serviceId), eq(services.salonId, salonId)))
      .leftJoin(galleryPhotos, and(eq(galleryPhotos.visitPhotoId, visitPhotos.id), eq(galleryPhotos.salonId, salonId)))
      .where(and(eq(visitPhotos.salonId, salonId), inArray(visitPhotos.id, [...scopes.keys()])))
      .orderBy(desc(visitPhotos.createdAt))
      .limit(PUBLICATION_QUEUE_LIMIT);
    const salonName = await salonNameInTx(tx, salonId);

    return photos.map((photo) => {
      const granted = scopes.get(photo.id) ?? new Set<string>();
      return {
        id: photo.id,
        createdAt: photo.createdAt,
        serviceName: photo.serviceName ?? null,
        social: granted.has("zdjecie_social"),
        gallery: granted.has("zdjecie_galeria"),
        inGallery: photo.galleryEntryId !== null,
        caption: photo.caption,
        captionSource: (photo.captionSource as PublicationCaptionSource | null) ?? null,
        sharedAt: photo.sharedAt,
        templateCaption: buildTemplateCaption({ serviceName: photo.serviceName ?? null, salonName }),
      };
    });
  });
}

/** Zdjęcie salonu zablokowane do końca transakcji albo null. */
async function lockPhoto(tx: DbTx, salonId: string, photoId: string, mode: "update" | "share") {
  const [row] = await tx
    .select({
      id: visitPhotos.id,
      objectName: visitPhotos.objectName,
      contentHash: visitPhotos.contentHash,
      employeeId: visitPhotos.employeeId,
      serviceId: visitPhotos.serviceId,
    })
    .from(visitPhotos)
    .where(and(eq(visitPhotos.id, photoId), eq(visitPhotos.salonId, salonId)))
    .limit(1)
    .for(mode);
  return row ?? null;
}

/**
 * „Oznacz jako opublikowane”: zapisuje opis, jego źródło i czas publikacji (czas z bazy).
 * Tylko przy aktywnej zgodzie na media społecznościowe na to zdjęcie (sprawdzenie w transakcji,
 * z zablokowanym wierszem: wycofanie czeka albo zdjęcia już nie ma). Ponowne oznaczenie
 * nadpisuje opis i czas (salon mógł opublikować post jeszcze raz).
 */
export async function markVisitPhotoPublished(
  salonId: string,
  photoId: string,
  input: { caption: string; captionSource: PublicationCaptionSource }
): Promise<{ sharedAt: Date }> {
  return forSalon(salonId).raw(async (tx) => {
    const photo = await lockPhoto(tx, salonId, photoId, "update");
    if (!photo) throw new PublicationError("NOT_FOUND");
    if (!(await publicationScopesInTx(tx, salonId, photoId)).has("zdjecie_social")) {
      throw new PublicationError("NO_SOCIAL_CONSENT");
    }
    const [updated] = await tx
      .update(visitPhotos)
      .set({ caption: input.caption, captionSource: input.captionSource, sharedAt: sql`now()` })
      .where(and(eq(visitPhotos.id, photoId), eq(visitPhotos.salonId, salonId)))
      .returning({ sharedAt: visitPhotos.sharedAt });
    if (!updated?.sharedAt) throw new PublicationError("NOT_FOUND");
    logger.info("[VisitPhotos] marked as published", { salonId, photoId });
    return { sharedAt: updated.sharedAt };
  });
}

/**
 * Dane do opisu AI (`/api/ai/content/photo-caption`): tylko nazwa usługi. null = zdjęcie spoza
 * salonu albo bez aktywnej zgody na publikację (social albo galeria). Bez danych klientki.
 */
export async function loadPublicationCaptionData(
  salonId: string,
  photoId: string
): Promise<{ serviceName: string | null } | null> {
  return forSalon(salonId).raw(async (tx) => {
    if ((await publicationScopesInTx(tx, salonId, photoId)).size === 0) return null;
    const [row] = await tx
      .select({ serviceName: services.name })
      .from(visitPhotos)
      .leftJoin(services, and(eq(services.id, visitPhotos.serviceId), eq(services.salonId, salonId)))
      .where(and(eq(visitPhotos.id, photoId), eq(visitPhotos.salonId, salonId)))
      .limit(1);
    return row ? { serviceName: row.serviceName ?? null } : null;
  });
}

/** Bieżący sterownik zapisu albo null przy błędnej konfiguracji (fail-closed). */
function currentStorageDriver(): ReturnType<typeof resolveStorageDriver> | null {
  try {
    return resolveStorageDriver();
  } catch {
    return null;
  }
}

/**
 * Usuwa kopię, dla której nie powstał wpis galerii. Błąd trafia do logu (bez adresu);
 * obiekt bez wpisu sprząta cron retencji (`cleanupOrphanedVisitPhotoCopies`).
 */
async function cleanUpUnusedCopy(salonId: string, photoId: string, url: string): Promise<void> {
  try {
    await deleteFile(url);
  } catch (error) {
    logger.error("[VisitPhotos] public copy orphaned", {
      code: "public_copy_orphaned",
      salonId,
      photoId,
      ...toErrorIdentity(error),
    });
  }
}

/** Kody błędów bazy przy wstawianiu wpisu galerii → błąd kolejki. */
function galleryInsertError(error: unknown): PublicationError | null {
  const { errorCode } = toErrorIdentity(error);
  if (errorCode === "MHC03") return new PublicationError("NO_GALLERY_CONSENT");
  if (errorCode === "23505") return new PublicationError("ALREADY_IN_GALLERY");
  if (errorCode === "23503") return new PublicationError("NOT_FOUND");
  return null;
}

/**
 * „Dodaj do galerii salonu”: kopia publiczna z bajtów prywatnego obiektu (po usunięciu metadanych
 * przy zapisie, skrót sprawdzony) i wpis `gallery_photos` powiązany ze zdjęciem. Wycofanie zgody,
 * usunięcie zdjęcia albo karty usuwa później kopię i wpis razem ze zdjęciem.
 *
 * Kolejność: sprawdzenia → odczyt bajtów → zapis kopii → wpis w transakcji z wierszem zdjęcia
 * zablokowanym `FOR SHARE` (wycofanie, które blokuje `FOR UPDATE`, czeka na koniec wpisu i potem
 * usuwa także nową kopię). Błąd wpisu → kopia usuwana od razu; gdy to się nie uda, sprząta ją cron.
 */
export async function addVisitPhotoToGallery(salonId: string, photoId: string): Promise<{ galleryEntryId: string }> {
  const repo = forSalon(salonId);
  const photo = await repo.raw(async (tx) => {
    const row = await lockPhoto(tx, salonId, photoId, "share");
    if (!row) throw new PublicationError("NOT_FOUND");
    if (!(await publicationScopesInTx(tx, salonId, photoId)).has("zdjecie_galeria")) {
      throw new PublicationError("NO_GALLERY_CONSENT");
    }
    const [existing] = await tx
      .select({ id: galleryPhotos.id })
      .from(galleryPhotos)
      .where(and(eq(galleryPhotos.visitPhotoId, photoId), eq(galleryPhotos.salonId, salonId)))
      .limit(1);
    if (existing) throw new PublicationError("ALREADY_IN_GALLERY");
    return row;
  });

  // Bajty prywatnego obiektu są już bez metadanych (zapis przez stripImageMetadata); skrót
  // potwierdza, że to dokładnie zdjęcie, którego dotyczy zgoda.
  const object = await readPrivate(salonId, photo.objectName);
  if (!object) throw new PublicationError("PHOTO_UNAVAILABLE");
  if (createHash("sha256").update(object.data).digest("hex") !== photo.contentHash) {
    logger.error("[VisitPhotos] private object differs from photo hash", { salonId, photoId });
    throw new PublicationError("PHOTO_UNAVAILABLE");
  }

  const stored = await upload(
    object.data,
    `${randomUUID()}.${COPY_EXTENSION[object.contentType]}`,
    `${VISIT_PHOTO_COPY_FOLDER}/${salonId}`,
    { maxSize: PRIVATE_MAX_BYTES, cacheMaxAgeSeconds: VISIT_PHOTO_COPY_CACHE_SECONDS }
  );
  // Adres wpisu tylko z wyniku zapisu i tylko taki, który aplikacja umie potem usunąć.
  const match = isOwnUploadUrl(stored.url, { folder: VISIT_PHOTO_COPY_FOLDER, salonId });
  if (!match.ok || match.origin !== currentStorageDriver()) {
    logger.error("[VisitPhotos] public copy not recognized", { salonId, photoId });
    await cleanUpUnusedCopy(salonId, photoId, stored.url);
    throw new PublicationError("PUBLIC_COPY_UNRECOGNIZED");
  }

  try {
    const entry = await repo.raw(async (tx) => {
      if (!(await lockPhoto(tx, salonId, photoId, "share"))) throw new PublicationError("NOT_FOUND");
      const [inserted] = await tx
        .insert(galleryPhotos)
        .values({
          salonId,
          employeeId: photo.employeeId,
          serviceId: photo.serviceId,
          afterPhotoUrl: stored.url,
          visitPhotoId: photoId,
        })
        .returning({ id: galleryPhotos.id });
      return inserted;
    });
    if (!entry) throw new Error("gallery entry: insert returned no row");
    logger.info("[VisitPhotos] added to salon gallery", { salonId, photoId });
    return { galleryEntryId: entry.id };
  } catch (error) {
    await cleanUpUnusedCopy(salonId, photoId, stored.url);
    if (error instanceof PublicationError) throw error;
    throw galleryInsertError(error) ?? error;
  }
}
