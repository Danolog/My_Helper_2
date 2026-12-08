import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
// #193: trasa systemowa (requireCronSecret, wszystkie konta) — wyjście z rejestru system/
import {
  cleanupExpiredAuthRecords,
  cleanupExpiredVisitPhotoAudit,
  cleanupExpiredVisitPhotos,
  cleanupOrphanedVisitPhotoCopies,
  cleanupVisitLinkTokens,
} from "@/lib/server/system";

/**
 * POST /api/cron/cleanup-expired-auth
 *
 * Retention for Better Auth tables: deletes sessions and verification records
 * whose `expires_at` is already in the past. Better Auth rejects such rows
 * anyway, so this only removes dead data (IP address, user agent, one-time
 * tokens) that would otherwise stay in the database indefinitely.
 *
 * Active sessions (`expires_at` not in the past) are never touched, so running
 * this during the day does not sign anyone out.
 *
 * Ten sam przebieg kasuje wiersze tokenów linku „Twoja wizyta”
 * (`appointment_access_tokens`) najpóźniej 30 dni po `expires_at` albo
 * `revoked_at`, niezależnie od flagi VISIT_LINK_ENABLED. Błąd jednej
 * retencji nie zatrzymuje drugiej; odpowiedź 500, gdy którakolwiek się nie udała.
 *
 * Trzecia retencja: zdjęcia wizyt (`visit_photos`) starsze niż 32 dni — obiekt
 * w prywatnym zasobniku, potem wiersz (`system/visit-photos-retention.ts`),
 * niezależnie od flagi VISIT_PHOTOS_ENABLED. Bez nowego zadania harmonogramu.
 *
 * Czwarta: ślad zdjęć i zgód (`visit_photo_audit_events`) starszy niż 365 dni
 * (ten sam plik systemowy). Młodszych wpisów wyzwalacz nie pozwala usunąć; przy
 * wyłączonym wyzwalaczu ta retencja odmawia (kod VISIT_PHOTO_AUDIT_GUARD_OFF, 500).
 *
 * Piąta: kopie publiczne zdjęć wizyt bez wpisu galerii (`public_copy_orphaned`), starsze niż
 * godzina — obiekty w folderze `zdjecia-wizyt/` bieżącego magazynu (ten sam plik systemowy).
 *
 * System path — the queries run in `system/auth-retention.ts` and
 * `system/visit-link.ts` (#193).
 */
async function handleCleanup(request: Request) {
  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    const [auth, visit, photos, photoAudit, orphanedCopies] = await Promise.allSettled([
      cleanupExpiredAuthRecords(),
      cleanupVisitLinkTokens(),
      cleanupExpiredVisitPhotos(),
      cleanupExpiredVisitPhotoAudit(),
      cleanupOrphanedVisitPhotoCopies(),
    ]);
    if (visit.status === "rejected") {
      logger.error("[Cron] Cleanup visit link tokens error", { ...toErrorIdentity(visit.reason) });
    }
    if (photos.status === "rejected") {
      logger.error("[Cron] Cleanup visit photos error", { ...toErrorIdentity(photos.reason) });
    }
    if (photoAudit.status === "rejected") {
      logger.error("[Cron] Cleanup visit photo audit error", { ...toErrorIdentity(photoAudit.reason) });
    }
    if (orphanedCopies.status === "rejected") {
      logger.error("[Cron] Cleanup orphaned visit photo copies error", { ...toErrorIdentity(orphanedCopies.reason) });
    }
    if (auth.status === "rejected") throw auth.reason;
    if (visit.status === "rejected") {
      return NextResponse.json(
        { success: false, error: "Nie udało się usunąć tokenów linków do wizyt" },
        { status: 500 }
      );
    }
    if (photos.status === "rejected") {
      return NextResponse.json(
        { success: false, error: "Nie udało się usunąć wygasłych zdjęć wizyt" },
        { status: 500 }
      );
    }
    if (photoAudit.status === "rejected") {
      return NextResponse.json(
        { success: false, error: "Nie udało się usunąć starego śladu zdjęć wizyt" },
        { status: 500 }
      );
    }
    if (orphanedCopies.status === "rejected") {
      return NextResponse.json(
        { success: false, error: "Nie udało się usunąć kopii zdjęć wizyt bez wpisu galerii" },
        { status: 500 }
      );
    }

    const { deletedSessions, deletedVerifications, complete } = auth.value;
    return NextResponse.json({
      success: true,
      message: `Usunięto ${deletedSessions} wygasłych sesji i ${deletedVerifications} wygasłych rekordów weryfikacji`,
      deletedSessions,
      deletedVerifications,
      complete,
      deletedVisitLinkTokens: visit.value.deleted,
      visitLinkTokensComplete: visit.value.complete,
      deletedVisitPhotos: photos.value.deleted,
      visitPhotosComplete: photos.value.complete,
      deletedVisitPhotoAudit: photoAudit.value.deleted,
      visitPhotoAuditComplete: photoAudit.value.complete,
      deletedOrphanedVisitPhotoCopies: orphanedCopies.value.deleted,
      orphanedVisitPhotoCopiesComplete: orphanedCopies.value.complete,
    });
  } catch (error) {
    logger.error("[Cron] Cleanup expired auth records error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się usunąć wygasłych sesji" },
      { status: 500 }
    );
  }
}

// GET for schedulers that call the path with GET (Authorization: Bearer CRON_SECRET);
// POST for external schedulers. Both go through requireCronSecret.
export async function GET(request: Request) {
  return handleCleanup(request);
}

export async function POST(request: Request) {
  return handleCleanup(request);
}