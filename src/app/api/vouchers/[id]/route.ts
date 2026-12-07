import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { requireVoucherStaff } from "@/lib/server/voucher-definitions";
import {
  cancelVoucher,
  extendVoucherValidity,
  markVoucherPayment,
  type VoucherChangeError,
} from "@/lib/server/vouchers";
import { isValidUuid } from "@/lib/validations";
import { voucherActionSchema } from "@/lib/vouchers/order-schema";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";

/**
 * POST /api/vouchers/[id] — działanie salonu na sprzedanym bonie (PR bony 1b-ii):
 * - `mark_paid` — „Wpłata otrzymana”: bon aktywny, ważność od dziś; właściciel i recepcja;
 * - `cancel` — anulowanie (zamówienie bez wpłaty albo odstąpienie; pieniądze zwraca salon poza
 *   MyHelper); tylko właściciel;
 * - `extend` — przedłużenie ważności (tylko na później); tylko właściciel.
 *
 * Każde działanie zostawia zdarzenie w `voucher_events`; anulowania i przedłużenia bez
 * zdarzenia nie przyjmie baza (migracja 0032). Kolejność: sesja (401) → salon (404) → rola i moduł
 * (403) → id (400) → ciało (400) → rola działania (403) → tryb tylko do odczytu (403) → zapis
 * (404 bon innego salonu albo nieznany, 409 zły stan).
 *
 * Kod bonu z oznaczenia wpłaty nie wychodzi w odpowiedzi ani w logach (trafi tylko do PDF).
 */

type RouteContext = { params: Promise<{ id: string }> };

const NOT_FOUND_MESSAGE = "Nie znaleziono bonu";
const INVALID_STATE_MESSAGES = {
  mark_paid: "Wpłatę można oznaczyć tylko przy zamówieniu oczekującym na wpłatę.",
  cancel: "Anulować można tylko bon oczekujący na wpłatę albo aktywny.",
  extend: "Ważność można przedłużyć tylko przy bonie aktywnym albo przeterminowanym.",
} as const;

const EXTEND_DATE_MESSAGES = {
  invalid_date: "Podaj nową datę ważności",
  not_later: "Nowa data musi być późniejsza niż obecna data ważności",
  not_in_future: "Nowa data musi być w przyszłości",
} as const;

function changeErrorResponse(error: VoucherChangeError, action: keyof typeof INVALID_STATE_MESSAGES) {
  if (error === "not_found") return NextResponse.json({ success: false, error: NOT_FOUND_MESSAGE }, { status: 404 });
  return NextResponse.json(
    { success: false, code: "VOUCHER_INVALID_STATE", error: INVALID_STATE_MESSAGES[action] },
    { status: 409 }
  );
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.markPaid);
    if (guard.error) return guard.error;
    const { salonId, userId, role } = guard.ctx;

    const { id } = await params;
    if (!isValidUuid(id)) return NextResponse.json({ success: false, error: NOT_FOUND_MESSAGE }, { status: 400 });

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherActionSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const input = parsed.data;

    const allowed: readonly string[] =
      input.action === "mark_paid"
        ? VOUCHER_PANEL_ROLES.markPaid
        : input.action === "cancel"
          ? VOUCHER_PANEL_ROLES.cancel
          : VOUCHER_PANEL_ROLES.extend;
    if (role !== "owner" && !allowed.includes(role)) {
      return NextResponse.json({ success: false, error: "Brak uprawnien" }, { status: 403 });
    }

    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const actor = { kind: "staff" as const, userId };

    if (input.action === "mark_paid") {
      const result = await markVoucherPayment(salonId, id, actor);
      if (!result.ok) return changeErrorResponse(result.error, "mark_paid");
      logger.info("[Vouchers API] Payment marked", { salonId, voucherId: id, userId, role });
      return NextResponse.json({
        success: true,
        data: { status: "active", paymentMarkedAt: result.paymentMarkedAt, validUntil: result.validUntil },
      });
    }

    if (input.action === "cancel") {
      const result = await cancelVoucher(salonId, id, actor);
      if (!result.ok) return changeErrorResponse(result.error, "cancel");
      logger.info("[Vouchers API] Voucher cancelled", { salonId, voucherId: id, userId, from: result.previousStatus });
      return NextResponse.json({ success: true, data: { status: "cancelled" } });
    }

    const result = await extendVoucherValidity(salonId, id, new Date(input.validUntil), actor);
    if (!result.ok) {
      if (result.error === "not_found" || result.error === "invalid_state") return changeErrorResponse(result.error, "extend");
      return NextResponse.json(
        { success: false, error: "Validation failed", details: { validUntil: EXTEND_DATE_MESSAGES[result.error] } },
        { status: 400 }
      );
    }
    logger.info("[Vouchers API] Validity extended", { salonId, voucherId: id, userId });
    return NextResponse.json({ success: true, data: { status: result.status, validUntil: result.validUntil } });
  } catch (error) {
    logger.error("[Vouchers API] Action failed", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się zapisać zmiany bonu" }, { status: 500 });
  }
}
