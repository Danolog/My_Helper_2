import { NextResponse } from "next/server";
import { SUBMIT_ERROR_TEXTS } from "@/lib/client-import/review-texts";
import { logger } from "@/lib/logger";
import { isRetryableLockFailure } from "@/lib/pg-lock-failure";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { clientImportDisabledResponse } from "@/lib/server/frozen-guard";
import {
  CLIENT_LIMIT_CODE,
  DPA_REQUIRED_CODE,
  IMPORT_BODY_MAX_BYTES,
  IMPORT_BUSY_CODE,
  IMPORT_BUSY_RETRY_AFTER_SECONDS,
  IMPORT_DAILY_LIMIT,
  IMPORT_DAILY_LIMIT_CODE,
  IMPORT_INVALID_CODE,
  IMPORT_TOO_LARGE_CODE,
  SALON_CLIENT_LIMIT,
  getDpaAcceptanceState,
  parseClientImportRequest,
  readImportBody,
  runClientImport,
} from "@/lib/server/client-import";

/**
 * POST /api/clients/import — import listy klientek (spec „Przeprowadzka”, sekcja 10).
 *
 * Kolejność: 401 bez sesji, 403 rola inna niż właścicielka (bramka jak ustawienia
 * salonu), 403 `SALON_READ_ONLY`, 403 `DPA_REQUIRED`, 413 treść ponad 4 MB,
 * 400 walidacja (nieznane pole, ponad 2000 wierszy, limity pól, notatki bez
 * oświadczenia), potem jedna transakcja (`runClientImport`): 200 wynik (także
 * powtórka tego samego `clientRequestId`), 429 limit dobowy, 409 `CLIENT_LIMIT`,
 * 409 `IMPORT_BUSY` z `Retry-After` (blokada salonu zajęta ponad 5 s: inny import
 * albo cofnięcie). Błąd → 500 bez treści wierszy.
 *
 * Logi: tylko `salonId`, `importId`, liczby, numer wiersza, pole i kod.
 *
 * Pole `error` przy 429 i 409 `CLIENT_LIMIT` ma ten sam tekst co ekran
 * (`SUBMIT_ERROR_TEXTS`): okno kroczące 24 h, nie „dzisiaj/jutro”, liczby
 * z `IMPORT_LIMITS` (recenzja #694, Leo).
 */

/** Tylko właścicielka — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

function dpaRequired(outdated: boolean) {
  return NextResponse.json(
    {
      success: false,
      code: DPA_REQUIRED_CODE,
      // Stan umowy dla ekranu: klient wybiera własny tekst ze stałych.
      dpaState: outdated ? "outdated" : "missing",
      // Ten sam tekst co ekran (recenzja #697, Leo N-9): jedno źródło komunikatu.
      error: outdated ? SUBMIT_ERROR_TEXTS.DPA_CHANGED : SUBMIT_ERROR_TEXTS.DPA_REQUIRED,
    },
    { status: 403 }
  );
}

export async function POST(request: Request) {
  const disabled = clientImportDisabledResponse();
  if (disabled) return disabled;

  let salonId: string | undefined;
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;
    const { userId } = guard.ctx;

    const salonReadOnly = await requireWritableSalon(salonId);
    if (salonReadOnly) return salonReadOnly;

    const dpaState = await getDpaAcceptanceState(salonId);
    if (dpaState !== "current") {
      logger.info("[ClientImport API] Refused: no current DPA acceptance", { salonId, dpaState });
      return dpaRequired(dpaState === "outdated");
    }

    const read = await readImportBody(request, IMPORT_BODY_MAX_BYTES);
    if (!read.ok) {
      logger.info("[ClientImport API] Body refused", { salonId, reason: read.reason });
      return read.reason === "tooLarge"
        ? NextResponse.json(
            {
              success: false,
              code: IMPORT_TOO_LARGE_CODE,
              error: "Lista jest za duża do wysłania naraz. Podziel ją na mniejsze części.",
            },
            { status: 413 }
          )
        : NextResponse.json(
            { success: false, code: IMPORT_INVALID_CODE, error: "Nieprawidłowe dane żądania", issues: [] },
            { status: 400 }
          );
    }

    const parsed = parseClientImportRequest(read.body);
    if (!parsed.ok) {
      const first = parsed.issues[0];
      logger.info("[ClientImport API] Validation failed", {
        salonId,
        issueCount: parsed.issueCount,
        row: first?.row ?? null,
        field: first?.field ?? null,
        code: first?.code ?? null,
      });
      return NextResponse.json(
        {
          success: false,
          code: IMPORT_INVALID_CODE,
          error: "Nieprawidłowe dane importu. Nic nie zostało zapisane.",
          issues: parsed.issues,
          issueCount: parsed.issueCount,
        },
        { status: 400 }
      );
    }

    const outcome = await runClientImport({ salonId, userId, request: parsed.data });

    if (outcome.kind === "dailyLimit") {
      logger.info("[ClientImport API] Daily limit reached", { salonId, limit: IMPORT_DAILY_LIMIT });
      return NextResponse.json(
        {
          success: false,
          code: IMPORT_DAILY_LIMIT_CODE,
          error: SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT,
        },
        { status: 429, headers: { "Retry-After": String(outcome.retryAfterSeconds) } }
      );
    }

    if (outcome.kind === "clientLimit") {
      logger.info("[ClientImport API] Client limit reached", {
        salonId,
        existingCount: outcome.existing,
        toAddCount: outcome.toAdd,
        limit: SALON_CLIENT_LIMIT,
      });
      return NextResponse.json(
        {
          success: false,
          code: CLIENT_LIMIT_CODE,
          error: SUBMIT_ERROR_TEXTS.CLIENT_LIMIT,
        },
        { status: 409 }
      );
    }

    const { result } = outcome;
    logger.info("[ClientImport API] Import saved", {
      salonId,
      importId: result.importId,
      replayed: result.replayed,
      addedCount: result.added,
      duplicateCount: result.duplicates,
      duplicateByNameCount: result.duplicateByName,
      rejectedCount: result.rejected,
      notesSkippedCount: result.notesSkipped,
    });
    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    if (isRetryableLockFailure(error)) {
      // Transakcja wycofana, nic nie zapisane; ponowienie z tym samym clientRequestId jest bezpieczne.
      logger.info("[ClientImport API] Salon import lock busy", { salonId, ...toErrorIdentity(error) });
      return NextResponse.json(
        {
          success: false,
          code: IMPORT_BUSY_CODE,
          error: "Trwa inny import albo cofnięcie importu. Spróbuj ponownie za chwilę.",
        },
        { status: 409, headers: { "Retry-After": String(IMPORT_BUSY_RETRY_AFTER_SECONDS) } }
      );
    }
    logger.error("[ClientImport API] POST Error", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się zapisać importu. Nic nie zostało dodane." },
      { status: 500 }
    );
  }
}
