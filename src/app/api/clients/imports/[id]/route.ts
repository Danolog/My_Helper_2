import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { isRetryableLockFailure } from "@/lib/pg-lock-failure";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { clientImportDisabledResponse } from "@/lib/server/frozen-guard";
import { IMPORT_BUSY_CODE, IMPORT_BUSY_RETRY_AFTER_SECONDS } from "@/lib/server/client-import";
import {
  ClientImportRevertConflict,
  IMPORT_ALREADY_REVERTED_CODE,
  IMPORT_NOT_FOUND_CODE,
  IMPORT_REVERT_EXPIRED_CODE,
  IMPORT_REVERT_WINDOW_DAYS,
  revertClientImport,
} from "@/lib/server/client-import-revert";

/**
 * DELETE /api/clients/imports/[id] — cofnięcie paczki importu (spec
 * „Przeprowadzka”, sekcja 13; E-6).
 *
 * Kolejność: 401 bez sesji, 403 rola inna niż właścicielka, 400 id nie jest
 * uuid, potem jedna transakcja (`revertClientImport`): 404 paczka cudza albo
 * nieistniejąca, 409 `ALREADY_REVERTED`, 409 `REVERT_EXPIRED` (ponad 7 dni),
 * 409 `IMPORT_BUSY` z `Retry-After` (blokada salonu zajęta ponad 5 s),
 * 200 `{ reverted, kept }`. Błąd → 500 bez treści.
 *
 * Bez `requireWritableSalon`: cofnięcie działa także w trybie tylko do odczytu
 * (R-5, E-6; wyjątek w `__tests__/lint/salon-write-access-guard.test.ts`), bo
 * tylko usuwa karty z paczki i zapisuje, kto i kiedy cofnął. Bez bramki umowy
 * powierzenia z tego samego powodu. Logi: tylko `salonId`, `importId` i liczby.
 */

/** Tylko właścicielka — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

const importIdSchema = z.uuid();

function refused(status: number, code: string, error: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ success: false, code, error }, { status, headers });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const disabled = clientImportDisabledResponse();
  if (disabled) return disabled;

  let salonId: string | undefined;
  let importId: string | undefined;
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;
    const { userId } = guard.ctx;

    const parsedId = importIdSchema.safeParse((await params).id);
    if (!parsedId.success) return refused(400, "INVALID_ID", "Nieprawidłowy identyfikator importu");
    importId = parsedId.data;

    const outcome = await revertClientImport({ salonId, userId, importId });

    switch (outcome.kind) {
      case "notFound":
        return refused(404, IMPORT_NOT_FOUND_CODE, "Nie znaleziono importu");
      case "alreadyReverted":
        logger.info("[ClientImport API] Revert refused: already reverted", { salonId, importId });
        return refused(409, IMPORT_ALREADY_REVERTED_CODE, "Ten import został już cofnięty.");
      case "expired":
        logger.info("[ClientImport API] Revert refused: window expired", { salonId, importId });
        return refused(
          409,
          IMPORT_REVERT_EXPIRED_CODE,
          `Import można cofnąć tylko przez ${IMPORT_REVERT_WINDOW_DAYS} dni.`
        );
      case "reverted":
        logger.info("[ClientImport API] Import reverted", {
          salonId,
          importId,
          revertedCount: outcome.reverted,
          keptCount: outcome.kept,
        });
        return NextResponse.json({ success: true, data: { reverted: outcome.reverted, kept: outcome.kept } });
    }
  } catch (error) {
    if (error instanceof ClientImportRevertConflict) {
      // Wiersz cofnięty równolegle mimo blokady: transakcja wycofana, nic nie usunięte.
      logger.warn("[ClientImport API] Revert conflict", { salonId, importId });
      return refused(409, IMPORT_ALREADY_REVERTED_CODE, "Ten import został już cofnięty.");
    }
    if (isRetryableLockFailure(error)) {
      logger.info("[ClientImport API] Revert: salon import lock busy", { salonId, importId, ...toErrorIdentity(error) });
      return refused(409, IMPORT_BUSY_CODE, "Trwa import albo inne cofnięcie. Spróbuj ponownie za chwilę.", {
        "Retry-After": String(IMPORT_BUSY_RETRY_AFTER_SECONDS),
      });
    }
    logger.error("[ClientImport API] Revert DELETE Error", { salonId, importId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się cofnąć importu. Nic nie zostało usunięte." },
      { status: 500 }
    );
  }
}
