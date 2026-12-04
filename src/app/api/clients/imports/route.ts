import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { clientImportDisabledResponse } from "@/lib/server/frozen-guard";
import { listClientImports } from "@/lib/server/client-import-revert";

/**
 * GET /api/clients/imports — historia importów klientek salonu (spec
 * „Przeprowadzka”, sekcja 13).
 *
 * Tylko właścicielka: 401 bez sesji, 403 inna rola. Działa także w trybie tylko
 * do odczytu i bez akceptacji umowy powierzenia — historia prowadzi do cofnięcia,
 * a cofnięcie tylko usuwa karty. Odpowiedź: liczby, daty, źródło, stan cofnięcia
 * i `canRevert`; bez danych klientek, bez kont autorów i bez wersji oświadczeń.
 * Błąd → 500 bez treści.
 */

/** Tylko właścicielka — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

export async function GET() {
  const disabled = clientImportDisabledResponse();
  if (disabled) return disabled;

  let salonId: string | undefined;
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;

    const items = await listClientImports(salonId);
    logger.info("[ClientImport API] History read", { salonId, importCount: items.length });
    return NextResponse.json({ success: true, data: items }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error("[ClientImport API] History GET Error", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się wczytać historii importów" },
      { status: 500 }
    );
  }
}
