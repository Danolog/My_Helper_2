import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { clientImportDisabledResponse } from "@/lib/server/frozen-guard";
import { SUBMIT_ERROR_TEXTS } from "@/lib/client-import/review-texts";
import { DPA_REQUIRED_CODE, getDpaAcceptanceState, readImportKeys } from "@/lib/server/client-import";

/**
 * GET /api/clients/import/keys — znormalizowane klucze telefonów (E.164)
 * i e-maili kartoteki salonu do podglądu importu (spec sekcja 5 i 10).
 *
 * Te same bramki co `POST /api/clients/import`: 401 bez sesji, 403 rola inna
 * niż właścicielka, 403 `SALON_READ_ONLY`, 403 `DPA_REQUIRED` (ekran importu
 * pokazuje wtedy akceptację umowy, `POST /api/legal/dpa-acceptance`). Odpowiedź bez imion i bez id kart. Kluczy
 * nie logujemy — tylko liczby.
 */

const OWNER_ONLY = { roles: [] } as const;

export async function GET() {
  const disabled = clientImportDisabledResponse();
  if (disabled) return disabled;

  let salonId: string | undefined;
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;

    const salonReadOnly = await requireWritableSalon(salonId);
    if (salonReadOnly) return salonReadOnly;

    const dpaState = await getDpaAcceptanceState(salonId);
    if (dpaState !== "current") {
      logger.info("[ClientImport API] Keys refused: no current DPA acceptance", { salonId, dpaState });
      return NextResponse.json(
        {
          success: false,
          code: DPA_REQUIRED_CODE,
          // Stan umowy dla ekranu: klient wybiera własny tekst ze stałych.
          dpaState: dpaState === "outdated" ? "outdated" : "missing",
          // Ten sam tekst co ekran i POST (recenzja #697, Leo N-9).
          error: dpaState === "outdated" ? SUBMIT_ERROR_TEXTS.DPA_CHANGED : SUBMIT_ERROR_TEXTS.DPA_REQUIRED,
        },
        { status: 403 }
      );
    }

    const keys = await readImportKeys(salonId);
    logger.info("[ClientImport API] Keys read", {
      salonId,
      phoneKeyCount: keys.phones.length,
      emailKeyCount: keys.emails.length,
    });
    return NextResponse.json(
      { success: true, data: keys },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    logger.error("[ClientImport API] Keys GET Error", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się sprawdzić kartoteki" },
      { status: 500 }
    );
  }
}
