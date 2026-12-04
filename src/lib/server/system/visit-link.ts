/**
 * Wyjście systemowe (#193): link „Twoja wizyta” (`/w/<token>`).
 *
 * `resolveVisitToken`: klientka otwiera link bez sesji, więc salon wizyty
 * trzeba ustalić przed wejściem w `forSalon` (wzór `resolveWaitingListToken`).
 * Kontrakt: tylko odczyt, dopasowanie równościowe po skrócie tokenu (nie po
 * tokenie — tokenu w bazie nie ma), zwraca wyłącznie id wiersza tokenu, wizytę,
 * salon i stan ważności. Odczyt wizyty i salonu oraz każdy zapis (odwołanie,
 * unieważnienie) idą przez `forSalon(salonId)` z wyniku, z ponowionym
 * warunkiem stanu.
 *
 * `cleanupVisitLinkTokens`: retencja (cron z sekretem, wszystkie salony, więc
 * pula systemowa). Kasuje wiersz najpóźniej 30 dni po `expires_at` albo
 * `revoked_at`, a także wiersze wizyt zakończonych ponad 31 dni temu (link
 * przestał działać dobę po końcu wizyty, więc 30 dni po końcu ważności).
 * Partie we własnych krótkich transakcjach, `SKIP LOCKED`, limit partii na
 * przebieg, `lock_timeout` — jak `auth-retention.ts`. Log tylko z licznikiem.
 *
 * Każda nowa funkcja tutaj zmienia migawkę `system/` (R-Z1) i migawkę
 * importerów L7.
 */
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { appointmentAccessTokens, appointments } from "@/lib/schema";
import { dbSystem } from "./db-system";

/** Skrót SHA-256 tokenu: 64 znaki hex (jak CHECK w migracji 0022). */
const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;

export type VisitTokenTarget = {
  tokenId: string;
  appointmentId: string;
  salonId: string;
  source: string;
  expiresAt: Date;
  revokedAt: Date | null;
};

/** Wiersz tokenu dla skrótu; null, gdy skrót ma zły kształt albo jest nieznany. */
export async function resolveVisitToken(tokenHash: string): Promise<VisitTokenTarget | null> {
  if (!TOKEN_HASH_PATTERN.test(tokenHash)) return null;

  const [row] = await dbSystem
    .select({
      tokenId: appointmentAccessTokens.id,
      appointmentId: appointmentAccessTokens.appointmentId,
      salonId: appointmentAccessTokens.salonId,
      source: appointmentAccessTokens.source,
      expiresAt: appointmentAccessTokens.expiresAt,
      revokedAt: appointmentAccessTokens.revokedAt,
    })
    .from(appointmentAccessTokens)
    .where(eq(appointmentAccessTokens.tokenHash, tokenHash))
    .limit(1);

  return row ?? null;
}

const DELETE_BATCH_SIZE = 1000;
/** Górna granica jednego przebiegu: 50 partii × 1000 = 50 000 wierszy. */
const MAX_BATCHES = 50;
const LOCK_TIMEOUT = "5s";
const DAY_MS = 24 * 60 * 60_000;
/** Wiersz znika 30 dni po `expires_at` albo `revoked_at`. */
const VISIT_TOKEN_RETENTION_MS = 30 * DAY_MS;
/** …albo 30 dni po końcu ważności liczonej od wizyty (koniec wizyty + 24 h). */
const VISIT_END_RETENTION_MS = 31 * DAY_MS;

export type VisitTokenCleanupResult = {
  /** Usunięte wiersze tokenów (RETURNING). */
  deleted: number;
  /** `false`, gdy przebieg doszedł do limitu partii; resztę dokończy następny. */
  complete: boolean;
};

async function deleteBatch(now: Date): Promise<number> {
  const retentionCutoff = new Date(now.getTime() - VISIT_TOKEN_RETENTION_MS);
  const visitEndCutoff = new Date(now.getTime() - VISIT_END_RETENTION_MS);
  return dbSystem.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`));
    const rows = await tx
      .delete(appointmentAccessTokens)
      .where(
        inArray(
          appointmentAccessTokens.id,
          tx
            .select({ id: appointmentAccessTokens.id })
            .from(appointmentAccessTokens)
            .innerJoin(
              appointments,
              and(
                eq(appointments.id, appointmentAccessTokens.appointmentId),
                eq(appointments.salonId, appointmentAccessTokens.salonId)
              )
            )
            .where(
              or(
                lt(appointmentAccessTokens.expiresAt, retentionCutoff),
                lt(appointmentAccessTokens.revokedAt, retentionCutoff),
                lt(appointments.endTime, visitEndCutoff)
              )
            )
            .limit(DELETE_BATCH_SIZE)
            .for("update", { of: appointmentAccessTokens, skipLocked: true })
        )
      )
      .returning({ id: appointmentAccessTokens.id });
    return rows.length;
  });
}

/**
 * Kasuje wiersze tokenów po okresie retencji (wszystkie salony). Jedna chwila
 * odcięcia na przebieg. Idempotentne.
 */
export async function cleanupVisitLinkTokens(): Promise<VisitTokenCleanupResult> {
  const now = new Date();
  let deleted = 0;
  let complete = false;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const count = await deleteBatch(now);
    deleted += count;
    if (count < DELETE_BATCH_SIZE) {
      complete = true;
      break;
    }
  }

  const result: VisitTokenCleanupResult = { deleted, complete };
  if (deleted > 0 || !complete) {
    logger.info("[VisitLink] purged", { event: "purged", ...result });
  }
  return result;
}
