import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { readSalonPrivacyNoticeUrl } from "@/lib/server/salon-privacy-notice";
import { requireVoucherStaff } from "@/lib/server/voucher-definitions";
import { deliverVoucherPdf } from "@/lib/server/voucher-delivery";
import { getVoucherDetails } from "@/lib/server/voucher-registry";
import {
  cancelVoucher,
  extendVoucherValidity,
  inSalonSaleEmailLimitReached,
  markVoucherPayment,
  readVoucherResendOrigin,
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
 *   inaczej stary kod działa dalej, a odpowiedź to `emailSent: false`. Bon sprzedany w salonie
 *   (recenzja Leo, PR #772): bez adresu kupującego (w bonie e-mail salonu) → 409 `NO_BUYER_EMAIL`,
 *   bo nowy kod unieważniłby wydrukowany bon; dzienny limit e-maili salonu wyczerpany → 429
 *   `SALON_EMAIL_DAILY_LIMIT` z `Retry-After`; błąd odczytu limitu → 503 `EMAIL_LIMIT_UNAVAILABLE`;
 *   e-mail niesie link do informacji salonu o danych osobowych (jak przy sprzedaży, recenzja Ryana,
 *   PR #772), a błąd jej odczytu → 503 `PRIVACY_NOTICE_UNAVAILABLE`. We wszystkich czterech
 *   przypadkach bez e-maila i bez nowego kodu (stary działa dalej). Bon z zamówienia online tej
 *   informacji nie czyta (klauzulę kupujący dostał w formularzu i w potwierdzeniu);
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
 * wtedy bon jako niewysłany. Przy `emailSent: false` odpowiedź niesie `emailSkipReason` (zamknięta lista
 * z `deliverVoucherPdf`), żeby panel podał prawdziwą przyczynę, np. brak danych sprzedawcy zamiast
 * adresu kupującej (dług 1 z recenzji #793, wiążący wg Ryana). Kod bonu nie wychodzi w odpowiedzi ani
 * w logach (tylko w PDF).
 */

type RouteContext = { params: Promise<{ id: string }> };

const NOT_FOUND_MESSAGE = "Nie znaleziono bonu";
/** Limit e-maili salonu liczony w 24 h kroczących; godzina to bezpieczna podpowiedź ponowienia. */
const RESEND_LIMIT_RETRY_AFTER_SECONDS = 3600;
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
          ...(delivery.sent ? {} : { emailSkipReason: delivery.reason }),
        },
      });
    }

    if (input.action === "resend") {
      const routeSalonId = salonId;
      // Przed wydaniem kodu: odmowa tutaj zostawia działający kod z poprzedniego PDF.
      const origin = await readVoucherResendOrigin(routeSalonId, id);
      if (!origin.found) return changeErrorResponse("not_found", "resend");
      if (origin.issuedByStaff && origin.buyerEmailIsSalon) {
        return NextResponse.json(
          {
            success: false,
            code: "NO_BUYER_EMAIL",
            error: "Bon sprzedano bez adresu e-mail kupującego. Ponowna wysyłka unieważniłaby kod z wydrukowanego bonu.",
          },
          { status: 409 }
        );
      }
      let deliveryOptions: { privacyNoticeUrl: string | null } | undefined;
      if (origin.issuedByStaff) {
        // Błąd odczytu limitu zamyka wysyłkę (jak przy sprzedaży w salonie).
        const limitReached = await inSalonSaleEmailLimitReached(routeSalonId).catch((error: unknown) => {
          logger.error("[Vouchers API] In-salon e-mail limit check failed", { salonId: routeSalonId, voucherId: id, ...toErrorIdentity(error) });
          return null;
        });
        if (limitReached === null) {
          return NextResponse.json(
            { success: false, code: "EMAIL_LIMIT_UNAVAILABLE", error: "Nie udało się teraz wysłać bonu. Spróbuj ponownie za chwilę." },
            { status: 503, headers: { "Retry-After": "60" } }
          );
        }
        if (limitReached) {
          logger.warn("[Vouchers] PDF e-mail not sent", { salonId: routeSalonId, voucherId: id, reason: "salon_daily_limit" });
          return NextResponse.json(
            {
              success: false,
              code: "SALON_EMAIL_DAILY_LIMIT",
              error: "Wyczerpano dzienny limit e-maili z bonami sprzedanymi w salonie. Spróbuj ponownie jutro.",
            },
            { status: 429, headers: { "Retry-After": String(RESEND_LIMIT_RETRY_AFTER_SECONDS) } }
          );
        }
        // Bez odczytu informacji salonu o danych osobowych e-mail nie idzie (nie wiadomo, czy link jest).
        const privacyNoticeUrl = await readSalonPrivacyNoticeUrl(routeSalonId).catch((error: unknown) => {
          logger.error("[Vouchers API] Salon privacy notice read failed", { salonId: routeSalonId, voucherId: id, ...toErrorIdentity(error) });
          return undefined;
        });
        if (privacyNoticeUrl === undefined) {
          return NextResponse.json(
            { success: false, code: "PRIVACY_NOTICE_UNAVAILABLE", error: "Nie udało się teraz wysłać bonu. Spróbuj ponownie za chwilę." },
            { status: 503, headers: { "Retry-After": "60" } }
          );
        }
        deliveryOptions = { privacyNoticeUrl };
      }
      const reissueCode = async () => {
        const result = await reissueVoucherCode(routeSalonId, id, actor);
        if (result.ok) logger.info("[Vouchers API] Voucher code reissued", { salonId: routeSalonId, voucherId: id, userId });
        return result;
      };
      const delivery = deliveryOptions
        ? await deliverVoucherPdf(routeSalonId, id, reissueCode, actor, deliveryOptions)
        : await deliverVoucherPdf(routeSalonId, id, reissueCode, actor);
      // Bon nieznany albo nieaktywny (z odczytu albo z wydania kodu): bez nowego kodu, 404/409 jak dotąd.
      if (!delivery.sent && (delivery.reason === "not_found" || delivery.reason === "invalid_state")) {
        return changeErrorResponse(delivery.reason, "resend");
      }
      return NextResponse.json({
        success: true,
        data: { emailSent: delivery.sent, ...(delivery.sent ? {} : { emailSkipReason: delivery.reason }) },
      });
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
