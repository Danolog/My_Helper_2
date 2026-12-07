import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireVoucherStaff } from "@/lib/server/voucher-definitions";
import { listVouchers } from "@/lib/server/vouchers";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";

/**
 * GET /api/vouchers — sprzedane bony salonu do panelu (zamówienia oczekujące na wpłatę i pozostałe,
 * najnowsze pierwsze). Tylko właściciel (`VOUCHER_PANEL_ROLES.list`, od części B), salon z sesji,
 * moduł „Bony podarunkowe” włączony. Bez skrótu kodu i bez dedykacji; z `pdfSent` (czy e-mail
 * z PDF dla obecnego kodu wyszedł).
 */
export async function GET() {
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.list);
    if (guard.error) return guard.error;
    const data = await listVouchers(guard.ctx.salonId);
    return NextResponse.json({ success: true, data });
  } catch (error) {
    logger.error("[Vouchers API] List failed", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się pobrać bonów" }, { status: 500 });
  }
}
