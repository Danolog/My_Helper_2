import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { createExcelWorkbook, excelResponseHeaders } from "@/lib/excel-export";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireVoucherStaff } from "@/lib/server/voucher-definitions";
import { listVoucherRegistry } from "@/lib/server/voucher-registry";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";
import { voucherRegistryQuerySchema } from "@/lib/vouchers/registry";
import {
  VOUCHER_EXPORT_HEADERS,
  voucherExportFilename,
  voucherExportRows,
  voucherRegistryCsv,
} from "@/lib/vouchers/registry-export";

/**
 * GET /api/vouchers/registry?state=…&format=json|csv|xlsx — rejestr bonów salonu (PR bony 2b).
 * Tylko właścicielka (`VOUCHER_PANEL_ROLES.registry`: rejestr ma dane kupujących; Ryan, #744),
 * salon z sesji, moduł „Bony podarunkowe” włączony.
 *
 * - `state` — stan rejestru (oczekujące, aktywne, częściowo wykorzystane, wykorzystane,
 *   przeterminowane, anulowane) albo `all` (domyślnie);
 * - `format` — `json` do panelu (domyślnie, najwyżej `VOUCHER_REGISTRY_LIMIT` bonów), `csv` albo
 *   `xlsx` do pobrania (zawsze wszystkie bony).
 *
 * Bez kodu bonu i jego skrótu (także w eksporcie); bon opisuje podpis z id. Każdy bon ma saldo
 * z bazy i sumę wykorzystań; rozjazd jest oznaczony i trafia do logu (`voucher-registry.ts`).
 * Kolejność: sesja (401) → salon (404) → rola i moduł (403) → parametry (400) → 200.
 */
export async function GET(request: Request) {
  let salonId: string | null = null;
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.registry);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;

    // Tylko znane parametry; salon zawsze z sesji, inne parametry (np. salonId) nie mają znaczenia.
    const searchParams = new URL(request.url).searchParams;
    const parsed = parseBody(voucherRegistryQuerySchema, {
      state: searchParams.get("state") ?? undefined,
      format: searchParams.get("format") ?? undefined,
    });
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const { state, format } = parsed.data;

    // Eksport bez limitu panelu: plik dla księgowej nie może być po cichu ucięty.
    const { items, truncated } = await listVoucherRegistry(salonId, state, { all: format !== "json" });

    if (format === "csv") {
      return new NextResponse(voucherRegistryCsv(items), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${voucherExportFilename(state, "csv")}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "xlsx") {
      const buf = await createExcelWorkbook([
        { name: "Rejestr bonów", headers: [...VOUCHER_EXPORT_HEADERS], rows: voucherExportRows(items) },
      ]);
      return new Response(Buffer.from(buf), {
        status: 200,
        headers: { ...excelResponseHeaders(voucherExportFilename(state, "xlsx")), "Cache-Control": "no-store" },
      });
    }

    return NextResponse.json({ success: true, data: { items, truncated } });
  } catch (error) {
    logger.error("[Vouchers API] Registry failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się pobrać rejestru bonów" }, { status: 500 });
  }
}
