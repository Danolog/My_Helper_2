/**
 * Wyjście systemowe (#193): retencja wierszy zdjęć wizyt (autopilot A2b, R1).
 *
 * Cykl życia prywatnego zasobnika usuwa oryginał 30 dni po zapisie, ale
 * wiersz `visit_photos` (karta, wizyta, skrót bajtów) zostałby bezterminowo.
 * Ten przebieg (cron z sekretem, wszystkie salony, więc pula systemowa) usuwa
 * zdjęcia starsze niż 30 dni plus zapas na opóźnienie cyklu życia (Google
 * kasuje obiekty asynchronicznie, zwykle do doby po terminie): najpierw obiekt
 * (`deletePrivate`, brak obiektu nie jest błędem), potem wiersz.
 *
 * Wyjątek: zdjęcie z wpisem galerii (`gallery_photos.visit_photo_id`) ma kopię
 * publiczną na podstawie zgody — jego los rozstrzyga ścieżka zgód (A3), nie
 * ten przebieg (kaskada usunęłaby wpis galerii bez kopii w zasobniku publicznym).
 *
 * Działa niezależnie od flagi VISIT_PHOTOS_ENABLED. Partie we własnych krótkich
 * transakcjach z `lock_timeout` i `SKIP LOCKED`, limit partii na przebieg.
 * Log tylko z licznikiem; nazwa obiektu i powiązania nie trafiają do logu.
 *
 * Druga retencja: trwały ślad zdjęć i zgód (`visit_photo_audit_events`, migracja
 * 0041) — wiersze starsze niż 365 dni. Granicę liczy baza (`now()`), tą samą
 * miarą co wyzwalacz `visit_photo_audit_events_guard`, który młodszych wierszy
 * nie da usunąć żadnym DELETE: przesunięty zegar aplikacji nie skróci śladu.
 * Pula systemowa to właściciel tabel, który może wyłączyć wyzwalacz, więc każda
 * partia najpierw sprawdza w swojej transakcji, że wyzwalacz istnieje i jest
 * włączony. Jeśli nie, retencja śladu nic nie usuwa, rzuca błąd ze stałym kodem
 * (cron: 500 dla tej części). Cron raz na dobę odmawia retencji i loguje kod
 * VISIT_PHOTO_AUDIT_GUARD_OFF; powiadomienie dopiero po W2 (warunek przed flagą).
 *
 * Każda nowa funkcja tutaj zmienia migawkę `system/` (R-Z1) i migawkę
 * importerów L7.
 */
import { and, eq, inArray, like, lt, notExists, or, sql } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { galleryPhotos, VISIT_PHOTO_AUDIT_RETENTION_DAYS, visitPhotoAuditEvents, visitPhotos } from "@/lib/schema";
import { deleteFile, listPublicObjects, type PublicObjectInfo, type PublicObjectListing } from "@/lib/storage";
import { deletePrivate } from "@/lib/storage-private";
import { VISIT_PHOTO_COPY_FOLDER } from "@/lib/visit-photos/public-copy-url";
import { dbSystem } from "./db-system";

const DAY_MS = 24 * 60 * 60_000;
/** 30 dni cyklu życia zasobnika + 2 dni zapasu na asynchroniczne usuwanie. */
const VISIT_PHOTO_ROW_RETENTION_MS = 32 * DAY_MS;
const BATCH_SIZE = 100;
/** Górna granica jednego przebiegu: 20 partii × 100 = 2000 zdjęć. */
const MAX_BATCHES = 20;
const LOCK_TIMEOUT = "5s";

export type VisitPhotoRetentionResult = {
  /** Usunięte wiersze (obiekt usunięty wcześniej albo już nieistniejący). */
  deleted: number;
  /** `false`, gdy przebieg doszedł do limitu partii; resztę dokończy następny. */
  complete: boolean;
};

async function deleteBatch(cutoff: Date): Promise<number> {
  return dbSystem.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`));
    const rows = await tx
      .select({ id: visitPhotos.id, salonId: visitPhotos.salonId, objectName: visitPhotos.objectName })
      .from(visitPhotos)
      .where(
        and(
          lt(visitPhotos.createdAt, cutoff),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(galleryPhotos)
              .where(eq(galleryPhotos.visitPhotoId, visitPhotos.id))
          )
        )
      )
      .orderBy(visitPhotos.createdAt)
      .limit(BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (rows.length === 0) return 0;
    // Obiekt przed wierszem: błąd zasobnika wycofuje partię, wiersze zostają do ponowienia.
    for (const row of rows) {
      await deletePrivate(row.salonId, row.objectName);
    }
    const deleted = await tx
      .delete(visitPhotos)
      .where(inArray(visitPhotos.id, rows.map((r) => r.id)))
      .returning({ id: visitPhotos.id });
    return deleted.length;
  });
}

/** Retencja zdjęć wizyt starszych niż 32 dni (bez wpisu galerii). */
export async function cleanupExpiredVisitPhotos(now: Date = new Date()): Promise<VisitPhotoRetentionResult> {
  const cutoff = new Date(now.getTime() - VISIT_PHOTO_ROW_RETENTION_MS);
  let deleted = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const n = await deleteBatch(cutoff);
    deleted += n;
    if (n < BATCH_SIZE) {
      if (deleted > 0) logger.info("[VisitPhotos] retention", { deleted });
      return { deleted, complete: true };
    }
  }
  logger.info("[VisitPhotos] retention", { deleted, complete: false });
  return { deleted, complete: false };
}

/** Partia śladu: wiersze są małe (identyfikatory), więc większa niż partia zdjęć. */
const AUDIT_BATCH_SIZE = 1000;
/** Stały kod błędu i logu: wyzwalacz ochrony śladu wyłączony albo usunięty. */
const AUDIT_GUARD_OFF_CODE = "VISIT_PHOTO_AUDIT_GUARD_OFF";

export type VisitPhotoAuditRetentionResult = {
  /** Usunięte wpisy śladu starsze niż 365 dni. */
  deleted: number;
  /** `false`, gdy przebieg doszedł do limitu partii; resztę dokończy następny. */
  complete: boolean;
};

async function deleteAuditBatch(): Promise<number> {
  return dbSystem.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`));
    // ROW EXCLUSIVE koliduje z blokadą ALTER TABLE … DISABLE TRIGGER (SHARE ROW EXCLUSIVE):
    // stan wyzwalacza sprawdzony niżej nie zmieni się do końca tej transakcji.
    await tx.execute(sql`LOCK TABLE public.visit_photo_audit_events IN ROW EXCLUSIVE MODE`);
    const guard = await tx.execute<{ guard_on: boolean }>(
      sql`SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = 'public.visit_photo_audit_events'::regclass
          AND t.tgname = 'visit_photo_audit_events_guard'
          AND t.tgenabled = 'O'
      ) AS guard_on`
    );
    if (Array.from(guard)[0]?.guard_on !== true) {
      logger.error("[VisitPhotos] audit retention refused", { code: AUDIT_GUARD_OFF_CODE });
      throw Object.assign(new Error("visit_photo_audit_events_guard wyłączony albo usunięty"), {
        code: AUDIT_GUARD_OFF_CODE,
      });
    }
    const expired = tx
      .select({ id: visitPhotoAuditEvents.id })
      .from(visitPhotoAuditEvents)
      .where(
        lt(visitPhotoAuditEvents.createdAt, sql`now() - make_interval(days => ${VISIT_PHOTO_AUDIT_RETENTION_DAYS})`)
      )
      .orderBy(visitPhotoAuditEvents.createdAt)
      .limit(AUDIT_BATCH_SIZE)
      .for("update", { skipLocked: true });
    const deleted = await tx
      .delete(visitPhotoAuditEvents)
      .where(inArray(visitPhotoAuditEvents.id, expired))
      .returning({ id: visitPhotoAuditEvents.id });
    return deleted.length;
  });
}

/**
 * Retencja śladu zdjęć i zgód: usuwa wpisy starsze niż 365 dni (młodszych wyzwalacz nie pozwala
 * usunąć). Rzuca błąd z kodem `VISIT_PHOTO_AUDIT_GUARD_OFF` bez żadnego DELETE, gdy wyzwalacz
 * `visit_photo_audit_events_guard` jest wyłączony albo go brak.
 */
export async function cleanupExpiredVisitPhotoAudit(): Promise<VisitPhotoAuditRetentionResult> {
  let deleted = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const n = await deleteAuditBatch();
    deleted += n;
    if (n < AUDIT_BATCH_SIZE) {
      if (deleted > 0) logger.info("[VisitPhotos] audit retention", { deleted });
      return { deleted, complete: true };
    }
  }
  logger.info("[VisitPhotos] audit retention", { deleted, complete: false });
  return { deleted, complete: false };
}

/**
 * Trzecia retencja w tym pliku: kopie publiczne zdjęć wizyt bez wpisu galerii (autopilot A5).
 * Kopia zostaje bez wpisu, gdy usunięcie wpisu galerii nie umiało jej usunąć (log ze stałym kodem
 * `public_copy_orphaned`) albo gdy po zapisie kopii nie powstał wpis, a sprzątnięcie od razu się nie
 * udało. Przebieg listuje folder `zdjecia-wizyt/` bieżącego sterownika magazynu i usuwa obiekty
 * starsze niż `ORPHANED_COPY_MIN_AGE_MS`, których nazwy nie wskazuje ŻADEN wpis galerii salonu
 * (porównanie po nazwie obiektu w adresie, niezależnie od hosta — adres z innego źródła też chroni
 * obiekt). Godzina zapasu: kopia z trwającego dodawania do galerii czeka na swój wpis. Cron biegnie
 * raz na dobę, więc kopia bez wpisu znika najpóźniej po ok. dobie, w terminie 7 dni z runbooka.
 * Kopie w zasobniku innym niż bieżący (np. po przenosinach) zostają do ręcznej procedury
 * (docs/runbook-zdjecia-wizyt.md). Log tylko z licznikami i stałym kodem, bez nazw i adresów.
 */
const ORPHANED_COPY_MIN_AGE_MS = 60 * 60_000;
/** Obiektów na stronę listy. */
const ORPHANED_COPY_PAGE_SIZE = 1000;
/**
 * Budżet jednego przebiegu: przebieg przechodzi cały folder stronami, aż do końca albo do
 * budżetu czasu lub stron (ochrona limitu czasu crona). Po przekroczeniu loguje stały kod
 * `public_copy_sweep_incomplete` (alert) i zwraca `complete: false`.
 */
const ORPHANED_COPY_TIME_BUDGET_MS = 60_000;
const ORPHANED_COPY_MAX_PAGES = 100;
/** Stały kod logu: usunięcie jednej kopii się nie udało, przebieg poszedł dalej. */
const ORPHANED_COPY_DELETE_FAILED_CODE = "public_copy_delete_failed";
const COPY_FOLDER_PREFIX = `${VISIT_PHOTO_COPY_FOLDER}/`;
/** Nazwa kopii: `zdjecia-wizyt/<salonId>/<uuid>[-sufiks Blob].<jpg|png|webp>` (grupa 1 = salon). */
const COPY_OBJECT_RE = new RegExp(
  `^${VISIT_PHOTO_COPY_FOLDER}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-[A-Za-z0-9]{1,64})?[.](jpg|png|webp)$`
);

export type OrphanedCopyCleanupResult = {
  /** Usunięte kopie bez wpisu galerii. */
  deleted: number;
  /** `false`, gdy przebieg nie przeszedł całego folderu w budżecie (log `public_copy_sweep_incomplete`). */
  complete: boolean;
};

/** Nazwa obiektu kopii z adresu wpisu galerii (od folderu kopii) albo null. */
function copyObjectNameFromUrl(url: string | null): string | null {
  if (!url) return null;
  const index = url.indexOf(COPY_FOLDER_PREFIX);
  return index === -1 ? null : url.slice(index);
}

/** Nazwy kopii wskazane przez wpisy galerii podanych salonów (oba pola adresu, z powiązaniem i bez). */
async function referencedCopyNames(salonIds: string[]): Promise<Set<string>> {
  const pattern = `%/${COPY_FOLDER_PREFIX}%`;
  const rows = await dbSystem
    .select({ before: galleryPhotos.beforePhotoUrl, after: galleryPhotos.afterPhotoUrl })
    .from(galleryPhotos)
    .where(
      and(
        inArray(galleryPhotos.salonId, salonIds),
        or(like(galleryPhotos.afterPhotoUrl, pattern), like(galleryPhotos.beforePhotoUrl, pattern))
      )
    );
  const names = new Set<string>();
  for (const row of rows) {
    for (const url of [row.before, row.after]) {
      const name = copyObjectNameFromUrl(url);
      if (name) names.add(name);
    }
  }
  return names;
}

/** Wynik strony: usunięte kopie i liczba obiektów, których usunięcie się nie udało. */
type PageSweepResult = { deleted: number; failed: number };

/**
 * Usuwa kopie z jednej strony listy, których nie wskazuje żaden wpis galerii. Błąd usunięcia jednego
 * obiektu nie przerywa przebiegu: jest liczony, a reszta idzie dalej (ten obiekt dostanie kolejna doba).
 */
async function deleteUnreferencedCopies(objects: PublicObjectInfo[], cutoff: number): Promise<PageSweepResult> {
  const candidates = objects.flatMap((object) => {
    const match = COPY_OBJECT_RE.exec(object.name);
    // Brak daty (NaN) nie przechodzi progu: obiekt bez znanego wieku zostaje.
    const createdAt = object.createdAt.getTime();
    return match && Number.isFinite(createdAt) && createdAt < cutoff ? [{ ...object, salonId: match[1]! }] : [];
  });
  if (candidates.length === 0) return { deleted: 0, failed: 0 };

  const referenced = await referencedCopyNames([...new Set(candidates.map((c) => c.salonId))]);
  let deleted = 0;
  let failed = 0;
  for (const candidate of candidates) {
    if (referenced.has(candidate.name)) continue;
    try {
      await deleteFile(candidate.url);
      deleted += 1;
    } catch {
      // Bez nazwy, adresu i komunikatu błędu (wskazują wizerunek); sam licznik trafia do logu zbiorczego.
      failed += 1;
    }
  }
  return { deleted, failed };
}

/**
 * Usuwa kopie publiczne zdjęć wizyt, których nie wskazuje żaden wpis galerii (starsze niż godzina).
 * Przechodzi cały folder stronami w jednym przebiegu, więc kopia dalej w liście nie czeka w nieskończoność.
 * `timeBudgetMs` inny niż domyślny tylko w testach.
 */
export async function cleanupOrphanedVisitPhotoCopies(
  now: Date = new Date(),
  timeBudgetMs: number = ORPHANED_COPY_TIME_BUDGET_MS
): Promise<OrphanedCopyCleanupResult> {
  const cutoff = now.getTime() - ORPHANED_COPY_MIN_AGE_MS;
  const startedAt = Date.now();
  let cursor: string | null = null;
  let deleted = 0;
  let failed = 0;
  let pages = 0;
  let complete = false;

  for (;;) {
    const page: PublicObjectListing = await listPublicObjects(COPY_FOLDER_PREFIX, ORPHANED_COPY_PAGE_SIZE, cursor);
    pages += 1;
    const sweep = await deleteUnreferencedCopies(page.objects, cutoff);
    deleted += sweep.deleted;
    failed += sweep.failed;
    cursor = page.nextCursor;
    if (cursor === null) {
      complete = true;
      break;
    }
    if (pages >= ORPHANED_COPY_MAX_PAGES || Date.now() - startedAt >= timeBudgetMs) break;
  }

  if (deleted > 0) {
    logger.warn("[VisitPhotos] orphaned public copies removed", { code: "public_copy_orphaned", deleted });
  }
  if (failed > 0) {
    logger.error("[VisitPhotos] orphaned copy delete failed", { code: ORPHANED_COPY_DELETE_FAILED_CODE, failed, deleted });
  }
  if (!complete) {
    logger.warn("[VisitPhotos] orphaned copy sweep incomplete", { code: "public_copy_sweep_incomplete", pages, deleted });
  }
  // Błąd usunięcia obiektu oznacza przebieg niepełny: reszta została posprzątana, ten obiekt czeka na następny.
  return { deleted, complete: complete && failed === 0 };
}
