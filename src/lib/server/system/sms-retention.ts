/**
 * Wyjście systemowe: retencja 12 miesięcy SMS-ów w `notifications` i liczby kolejki usunięć
 * u dostawcy SMS (`sms_provider_deletions`, migracja 0029). Cron z sekretem
 * (`/api/cron/sms-deletions`), bez sesji, na wszystkich salonach — więc pula systemowa,
 * jak pozostałe crony wielu salonów (`auth-retention.ts`, `deposits-cleanup.ts`), nie
 * `forSalon` per salon. Rola puli to właściciel tabel (omija RLS: polityki bez FORCE), dlatego
 * każde dopisanie do kolejki ma jawny `salon_id` (`queueSmsProviderDeletions`).
 *
 * Retencja: SMS (`type = 'sms'`) starszy niż 12 miesięcy jest USUWANY, nie anonimizowany.
 * Wiersz bez treści nadal wskazywałby klienta (`client_id`), dostawcę i identyfikator
 * wiadomości, a teksty dla salonów obiecują „12 miesięcy, potem usuwamy”. Kopia u dostawcy
 * czeka w kolejce, do której wiersze trafiają w TEJ SAMEJ transakcji i PRZED usunięciem.
 *
 * Partie po `RETENTION_BATCH_SIZE` wierszy, każda we własnej krótkiej transakcji, z limitem
 * partii na przebieg. Wybór partii blokuje wiersze (`FOR UPDATE SKIP LOCKED`, kolejność
 * `created_at, id`): wiersz zmieniany równolegle (np. anonimizacja klienta) wpadnie do
 * następnego przebiegu. Anonimizacja klienta (`anonymizeClientData`) blokuje powiadomienia
 * klienta w tej samej kolejności PRZED dopisaniem do kolejki, więc retencja nigdy nie czeka
 * na anonimizację (pomija jej wiersze), a anonimizacja czeka na wiersze partii, zanim cokolwiek
 * zapisze — bez zakleszczenia.
 * Granica wieku po stronie bazy (`SMS_RETENTION_CUTOFF_SQL`) w wyborze i w kolejce.
 *
 * Log i wynik: wyłącznie liczby — bez identyfikatorów wiadomości, salonów i klientów.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { notifications, smsProviderDeletions } from "@/lib/schema";
import {
  SMS_DELETION_REQUEST_CONFIRM_DAYS,
  SMS_DELETIONS_OVERDUE_DAYS,
  SMS_RETENTION_CUTOFF_SQL,
  queueSmsProviderDeletions,
} from "@/lib/server/retention/sms-provider-deletions";
import { dbSystem } from "./db-system";

const RETENTION_BATCH_SIZE = 500;
/** Górna granica jednego przebiegu: 20 partii × 500 = 10 000 SMS-ów. */
const MAX_RETENTION_BATCHES = 20;
const LOCK_TIMEOUT = "5s";

export type SmsRetentionResult = {
  /** Usunięte wiersze `notifications` (SMS starsze niż 12 miesięcy). */
  deleted: number;
  /** Nowe wiersze kolejki usunięć u dostawcy (bez tych, które już w niej były). */
  queued: number;
  /** `false`, gdy przebieg doszedł do limitu partii: resztę weźmie następny. */
  complete: boolean;
};

type BatchResult = { deleted: number; queued: number };

async function retainBatch(): Promise<BatchResult> {
  return dbSystem.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`));
    const picked = await tx
      .select({ id: notifications.id, salonId: notifications.salonId })
      .from(notifications)
      .where(and(eq(notifications.type, "sms"), sql`${notifications.createdAt} < ${sql.raw(SMS_RETENTION_CUTOFF_SQL)}`))
      .orderBy(notifications.createdAt, notifications.id)
      .limit(RETENTION_BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (picked.length === 0) return { deleted: 0, queued: 0 };

    const bySalon = new Map<string, string[]>();
    for (const row of picked) bySalon.set(row.salonId, [...(bySalon.get(row.salonId) ?? []), row.id]);

    // Kolejka PRZED usunięciem, w tej samej transakcji.
    let queued = 0;
    for (const [salonId, ids] of bySalon) {
      queued += await queueSmsProviderDeletions(tx, {
        salonId,
        notificationIds: ids,
        retentionExpired: true,
        source: "retention_12m",
      });
    }

    const deleted = await tx
      .delete(notifications)
      .where(
        and(
          inArray(
            notifications.id,
            picked.map((r) => r.id)
          ),
          eq(notifications.type, "sms")
        )
      )
      .returning({ id: notifications.id });
    return { deleted: deleted.length, queued };
  });
}

/**
 * Usuwa SMS-y starsze niż 12 miesięcy (wszystkie salony), najpierw dopisując wysłane przez
 * dostawcę do kolejki usunięć. Idempotentne: drugi przebieg bez starych wierszy zwraca zera.
 */
export async function retainSmsNotifications(): Promise<SmsRetentionResult> {
  let deleted = 0;
  let queued = 0;
  for (let batch = 0; batch < MAX_RETENTION_BATCHES; batch += 1) {
    const r = await retainBatch();
    deleted += r.deleted;
    queued += r.queued;
    if (r.deleted < RETENTION_BATCH_SIZE) {
      if (deleted > 0) logger.info("[Cron] SMS notifications retention", { deleted, queued, complete: true });
      return { deleted, queued, complete: true };
    }
  }
  logger.info("[Cron] SMS notifications retention", { deleted, queued, complete: false });
  return { deleted, queued, complete: false };
}

export type SmsProviderDeletionStats = {
  /** Wiersze bez prośby do dostawcy (`requested_at IS NULL`). */
  pending: number;
  /** W tym bez identyfikatora wiadomości (prośba po przedziale dat). */
  pendingWithoutId: number;
  /** Wiek najstarszego wiersza bez prośby w pełnych dniach; 0, gdy kolejka pusta. */
  oldestPendingDays: number;
  /** Wiersze bez prośby starsze niż `SMS_DELETIONS_OVERDUE_DAYS`. */
  overdue: number;
  /** Prośby bez potwierdzenia starsze niż `SMS_DELETION_REQUEST_CONFIRM_DAYS`. */
  unconfirmed: number;
};

/** Liczby kolejki usunięć u dostawcy (wszystkie salony), bez identyfikatorów. */
export async function readSmsProviderDeletionStats(): Promise<SmsProviderDeletionStats> {
  const t = smsProviderDeletions;
  const pendingCond = sql`${t.requestedAt} IS NULL`;
  const [row] = await dbSystem
    .select({
      pending: sql<number>`count(*) FILTER (WHERE ${pendingCond})::int`.mapWith(Number),
      pendingWithoutId: sql<number>`count(*) FILTER (WHERE ${pendingCond} AND ${t.providerMessageId} IS NULL)::int`.mapWith(Number),
      oldestPendingDays: sql<number>`coalesce(floor(extract(epoch FROM now() - min(${t.queuedAt}) FILTER (WHERE ${pendingCond})) / 86400), 0)::int`.mapWith(Number),
      overdue: sql<number>`count(*) FILTER (WHERE ${pendingCond} AND ${t.queuedAt} < now() - ${sql.raw(`interval '${SMS_DELETIONS_OVERDUE_DAYS} days'`)})::int`.mapWith(Number),
      unconfirmed: sql<number>`count(*) FILTER (WHERE ${t.requestedAt} IS NOT NULL AND ${t.confirmedAt} IS NULL AND ${t.requestedAt} < now() - ${sql.raw(`interval '${SMS_DELETION_REQUEST_CONFIRM_DAYS} days'`)})::int`.mapWith(Number),
    })
    .from(t);
  return {
    pending: row?.pending ?? 0,
    pendingWithoutId: row?.pendingWithoutId ?? 0,
    oldestPendingDays: row?.oldestPendingDays ?? 0,
    overdue: row?.overdue ?? 0,
    unconfirmed: row?.unconfirmed ?? 0,
  };
}
