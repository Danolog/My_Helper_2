import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { requireVoucherStaff } from "@/lib/server/voucher-definitions";
import { deliverVoucherPdf } from "@/lib/server/voucher-delivery";
import { getVoucherDetails } from "@/lib/server/voucher-registry";
import {
  cancelVoucher,
  extendVoucherValidity,
  markVoucherPayment,
  reissueVoucherCode,
  type VoucherChangeError,
} from "@/lib/server/vouchers";
import { isValidUuid } from "@/lib/validations";
import { voucherActionSchema } from "@/lib/vouchers/order-schema";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";

/**
 * POST /api/vouchers/[id] — działanie salonu na sprzedanym bonie (PR bony 1b-ii). Wszystkie tylko
 * właściciel (`VOUCHER_PANEL_ROLES`: wpłata za bon przychodzi na telefon właścicielki):
 * - `mark_paid` — „Wpłata otrzymana”: bon aktywny, ważność od dziś, nowy kod i e-mail z PDF bonu;
 * - `resend` — ponowna wysyłka PDF: nowy kod (stary przestaje działać) i e-mail z PDF; nowy kod
 *   powstaje dopiero, gdy dane sprzedawcy są kompletne i limit wysyłek pozwala (`deliverVoucherPdf`),
 *   inaczej stary kod działa dalej, a odpowiedź to `emailSent: false`;
 * - `cancel` — anulowanie (zamówienie bez wpłaty albo odstąpienie; pieniądze zwraca salon poza
 *   MyHelper), tylko gdy bon jest nadal w stanie `expectedStatus` widzianym na liście;
 * - `extend` — przedłużenie ważności (tylko na później).
 *
 * Każde działanie zostawia zdarzenie w `voucher_events`; anulowania, przedłużenia i nowego kodu bez
 * zdarzenia nie przyjmie baza (migracje 0032, 0033). Kolejność: sesja (401) → salon (404) → rola
 * i moduł (403) → id (400) → ciało (400) → tryb tylko do odczytu (403) → zapis (404 bon innego
 * salonu albo nieznany, 409 zły stan).
 *
 * `mark_paid` i `resend` odpowiadają `emailSent`: wpłata i nowy kod są zapisane także wtedy, gdy
 * e-mail nie wyszedł (limit wysyłek, awaria dostawcy, brak danych sprzedawcy); panel pokazuje
 * wtedy bon jako niewysłany. Kod bonu nie wychodzi w odpowiedzi ani w logach (tylko w PDF).
 */

type RouteContext = { params: Promise<{ id: string }> };

const NOT_FOUND_MESSAGE = "Nie znaleziono bonu";
const INVALID_ID_MESSAGE = "Nieprawidłowy identyfikator bonu";
const INVALID_STATE_MESSAGES = {
  mark_paid: "Wpłatę można oznaczyć tylko przy zamówieniu oczekującym na wpłatę.",
  resend: "Bon można wysłać ponownie tylko, gdy jest aktywny.",
  cancel: "Stan bonu się zmienił. Odśwież listę i sprawdź bon przed anulowaniem.",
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

/**
 * GET /api/vouchers/[id] — szczegóły bonu z historią zdarzeń i wykorzystań (PR bony 2b). Tylko
 * właścicielka (`VOUCHER_PANEL_ROLES.registry`), salon z sesji, moduł włączony. Bez kodu bonu, jego
 * skrótu, dedykacji i id kont personelu. Bon innego salonu = 404 jak bon nieznany.
 * Kolejność: sesja (401) → salon (404) → rola i moduł (403) → id (400) → bon (404) → 200.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  let salonId: string | null = null;
  let voucherId: string | null = null;
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.registry);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;

    const { id } = await params;
    if (!isValidUuid(id)) return NextResponse.json({ success: false, error: INVALID_ID_MESSAGE }, { status: 400 });
    voucherId = id;

    const details = await getVoucherDetails(salonId, id);
    if (!details) return NextResponse.json({ success: false, error: NOT_FOUND_MESSAGE }, { status: 404 });
    return NextResponse.json({ success: true, data: details });
  } catch (error) {
    logger.error("[Vouchers API] Details failed", { salonId, voucherId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się pobrać szczegółów bonu" }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  let salonId: string | null = null;
  let voucherId: string | null = null;
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.markPaid);
    if (guard.error) return guard.error;
    const { userId, role } = guard.ctx;
    salonId = guard.ctx.salonId;

    const { id } = await params;
    if (!isValidUuid(id)) return NextResponse.json({ success: false, error: INVALID_ID_MESSAGE }, { status: 400 });
    voucherId = id;

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherActionSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const input = parsed.data;

    const allowed: readonly string[] = VOUCHER_PANEL_ROLES[input.action === "mark_paid" ? "markPaid" : input.action];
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
      const code = result.code;
      const delivery = await deliverVoucherPdf(salonId, id, async () => ({ ok: true, code }), actor);
      return NextResponse.json({
        success: true,
        data: {
          status: "active",
          paymentMarkedAt: result.paymentMarkedAt,
          validUntil: result.validUntil,
          emailSent: delivery.sent,
        },
      });
    }

    if (input.action === "resend") {
      const routeSalonId = salonId;
      const delivery = await deliverVoucherPdf(
        salonId,
        id,
        async () => {
          const result = await reissueVoucherCode(routeSalonId, id, actor);
          if (result.ok) logger.info("[Vouchers API] Voucher code reissued", { salonId: routeSalonId, voucherId: id, userId });
          return result;
        },
        actor
      );
      // Bon nieznany albo nieaktywny (z odczytu albo z wydania kodu): bez nowego kodu, 404/409 jak dotąd.
      if (!delivery.sent && (delivery.reason === "not_found" || delivery.reason === "invalid_state")) {
        return changeErrorResponse(delivery.reason, "resend");
      }
      return NextResponse.json({ success: true, data: { emailSent: delivery.sent } });
    }

    if (input.action === "cancel") {
      const result = await cancelVoucher(salonId, id, actor, input.expectedStatus);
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
    logger.error("[Vouchers API] Action failed", { salonId, voucherId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się zapisać zmiany bonu" }, { status: 500 });
  }
}
