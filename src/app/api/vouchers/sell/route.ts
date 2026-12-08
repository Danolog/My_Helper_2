import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { isDemoSalon } from "@/lib/demo-salon";
import { MODULE_DISABLED_MESSAGE } from "@/lib/features";
import { logger } from "@/lib/logger";
import { isRetryableLockFailure } from "@/lib/pg-lock-failure";
import { createRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { readSalonPrivacyNoticeUrl } from "@/lib/server/salon-privacy-notice";
import { requireVoucherStaff, VOUCHER_MODULE_DISABLED_CODE } from "@/lib/server/voucher-definitions";
import { deliverVoucherPdf, voucherBookingUrl, type VoucherDeliveryFailure } from "@/lib/server/voucher-delivery";
import {
  inSalonSaleEmailLimitReached,
  readVoucherForDelivery,
  sellVoucherInSalon,
  type SellVoucherInSalonError,
} from "@/lib/server/vouchers";
import { isValidUuid } from "@/lib/validations";
import { voucherSellInSalonSchema } from "@/lib/vouchers/order-schema";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";
import { renderVoucherPdf, VOUCHER_PDF_FILE_NAME } from "@/lib/vouchers/voucher-pdf";

/**
 * POST /api/vouchers/sell — sprzedaż bonu przy ladzie (zapłata w salonie, poza aplikacją): bon od
 * razu opłacony i aktywny (`sellVoucherInSalon`). Rola z `VOUCHER_PANEL_ROLES.sellInSalon` (dziś
 * tylko właściciel), salon wyłącznie z sesji, moduł „Bony podarunkowe” włączony.
 *
 * Nagłówek `Idempotency-Key` (UUID, jeden na jedną sprzedaż w formularzu) jest wymagany: powtórzone
 * żądanie z tym samym kluczem zwraca bon sprzedany za pierwszym razem (`replayed: true`, bez PDF,
 * bo kod istnieje jawnie tylko raz), a nie drugi aktywny bon.
 *
 * E-mail z PDF idzie tylko przy `sendEmail` i adresie kupującego (nigdy na adres salonu zapisany
 * w bonie bez danych kupującego), w limicie na salon (`inSalonSaleEmailLimitReached`) i na adres
 * odbiorcy (w `deliverVoucherPdf`), z linkiem do informacji salonu o danych osobowych, jeśli salon
 * ją podał. Salon demo: sprzedaż działa, e-mail nie. Gdy e-mail nie wyszedł, odpowiedź niesie PDF do
 * wydruku (base64) i powód; bon jest sprzedany tak czy inaczej.
 *
 * Kod bonu jest tylko w PDF w odpowiedzi (bez pamięci podręcznej); do logów idą id salonu, id bonu,
 * konto i powód, nigdy kod ani adres e-mail.
 *
 * Kolejność: sesja (401) → salon (404) → rola i moduł (403) → klucz (400) → ciało (400) → tryb tylko
 * do odczytu (403) → limit żądań (429) → sprzedaż (404 definicja innego salonu albo nieznana,
 * 409 stan oferty, dane sprzedawcy albo klucz użyty do innego bonu) → 200.
 */

const sellRateLimit = createRateLimit({ interval: 60_000, limit: 30, prefix: "voucher-sell" });

const NO_STORE = { "Cache-Control": "no-store" };

export type InSalonEmailSkipReason = "not_requested" | "demo_salon" | "salon_daily_limit" | VoucherDeliveryFailure;

const SELL_ERRORS: Record<SellVoucherInSalonError, { status: number; code?: string; error: string }> = {
  read_only: { status: 403, code: "SALON_READ_ONLY", error: "Salon jest w trybie tylko do odczytu." },
  salon_not_found: { status: 404, error: "Nie znaleziono salonu" },
  module_disabled: { status: 403, code: VOUCHER_MODULE_DISABLED_CODE, error: MODULE_DISABLED_MESSAGE },
  seller_data_missing: {
    status: 409,
    code: "VOUCHER_SELLER_DATA_MISSING",
    error: "Uzupełnij dane salonu na bonie: nazwę salonu, pełną nazwę firmy, adres, NIP i e-mail (najwyżej 254 znaki).",
  },
  request_key_reused: {
    status: 409,
    code: "IDEMPOTENCY_KEY_REUSED",
    error: "To żądanie sprzedało już inny bon. Odśwież formularz i spróbuj ponownie.",
  },
  definition_not_found: { status: 404, error: "Nie znaleziono bonu w ofercie salonu" },
  definition_inactive: { status: 409, code: "VOUCHER_DEFINITION_INACTIVE", error: "Ten bon jest wyłączony ze sprzedaży." },
  service_not_available: { status: 409, code: "VOUCHER_SERVICE_UNAVAILABLE", error: "Usługa z tego bonu nie jest już dostępna." },
};

/** PDF do wydruku z kodem ze sprzedaży; null, gdy bonu nie da się odczytać (np. braki danych sprzedawcy). */
async function printablePdf(salonId: string, voucherId: string, code: string): Promise<{ fileName: string; contentBase64: string } | null> {
  try {
    return await renderPrintablePdf(salonId, voucherId, code);
  } catch (error) {
    // Bon jest już sprzedany: błąd PDF nie zmienia odpowiedzi w 500 (panel wyśle PDF ponownie z listy).
    logger.error("[Vouchers API] In-salon PDF failed", { salonId, voucherId, ...toErrorIdentity(error) });
    return null;
  }
}

async function renderPrintablePdf(salonId: string, voucherId: string, code: string): Promise<{ fileName: string; contentBase64: string } | null> {
  const read = await readVoucherForDelivery(salonId, voucherId);
  if (!read.ok) return null;
  const v = read.data;
  const pdf = renderVoucherPdf({
    code,
    title: v.title,
    kind: v.kind,
    serviceName: v.serviceName,
    valueGr: v.initialValueGr,
    vatKind: v.vatKind,
    validUntil: v.validUntil,
    recipientName: v.recipientName,
    dedication: v.dedication,
    bookingUrl: voucherBookingUrl(salonId),
    seller: v.seller,
  });
  return { fileName: VOUCHER_PDF_FILE_NAME, contentBase64: Buffer.from(pdf).toString("base64") };
}

export async function POST(request: Request) {
  let salonId: string | null = null;
  let voucherId: string | null = null;
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.sellInSalon);
    if (guard.error) return guard.error;
    const { userId, role } = guard.ctx;
    salonId = guard.ctx.salonId;

    const requestKey = request.headers.get("idempotency-key")?.trim() ?? "";
    if (!isValidUuid(requestKey)) {
      return NextResponse.json(
        { success: false, code: "IDEMPOTENCY_KEY_REQUIRED", error: "Brak klucza żądania. Odśwież formularz i spróbuj ponownie." },
        { status: 400 }
      );
    }

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherSellInSalonSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const input = parsed.data;

    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const limit = await sellRateLimit.checkAsync(salonId);
    if (!limit.success) {
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: "Za dużo sprzedaży naraz. Spróbuj za chwilę." },
        { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))) } }
      );
    }

    const actor = { kind: "staff" as const, userId };
    const sold = await sellVoucherInSalon(salonId, actor, {
      definitionId: input.definitionId,
      buyerName: input.buyerName ?? null,
      buyerEmail: input.buyerEmail ?? null,
      recipientName: input.recipientName ?? null,
      dedication: input.dedication ?? null,
      requestKey,
    });
    if (!sold.ok) {
      const e = SELL_ERRORS[sold.error];
      return NextResponse.json({ success: false, ...(e.code ? { code: e.code } : {}), error: e.error }, { status: e.status });
    }
    voucherId = sold.voucherId;

    if (sold.replayed) {
      logger.info("[Vouchers API] In-salon sale replayed", { salonId, voucherId, userId });
      return NextResponse.json(
        {
          success: true,
          data: {
            voucherId,
            status: sold.status,
            validUntil: sold.validUntil,
            paymentMarkedAt: sold.paymentMarkedAt,
            replayed: true,
            emailSent: false,
            emailSkipReason: null,
            pdf: null,
          },
        },
        { headers: NO_STORE }
      );
    }

    // Wysyłka tylko na adres kupującego; e-mail salonu zapisany w bonie nie jest adresem kupującego.
    let emailSent = false;
    let emailSkipReason: InSalonEmailSkipReason | null = null;
    if (!input.sendEmail || sold.buyerEmailIsSalon) {
      emailSkipReason = "not_requested";
    } else if (isDemoSalon(salonId)) {
      emailSkipReason = "demo_salon";
    } else {
      const routeSalonId = salonId;
      const limitReached = await inSalonSaleEmailLimitReached(routeSalonId).catch((error: unknown) => {
        logger.error("[Vouchers API] In-salon e-mail limit check failed", { salonId: routeSalonId, voucherId, ...toErrorIdentity(error) });
        return null;
      });
      if (limitReached === null) {
        emailSkipReason = "error";
      } else if (limitReached) {
        emailSkipReason = "salon_daily_limit";
      } else {
        // Bez odczytu informacji salonu o danych osobowych e-mail nie idzie (nie wiadomo, czy link jest).
        const privacyNoticeUrl = await readSalonPrivacyNoticeUrl(routeSalonId).catch(() => undefined);
        if (privacyNoticeUrl === undefined) {
          emailSkipReason = "error";
        } else {
          const code = sold.code;
          const delivery = await deliverVoucherPdf(routeSalonId, sold.voucherId, async () => ({ ok: true, code }), actor, {
            privacyNoticeUrl,
          });
          emailSent = delivery.sent;
          if (!delivery.sent) emailSkipReason = delivery.reason;
        }
      }
    }

    const pdf = emailSent ? null : await printablePdf(salonId, sold.voucherId, sold.code);
    logger.info("[Vouchers API] Sold in salon", { salonId, voucherId, userId, role, emailSent, emailSkipReason });
    return NextResponse.json(
      {
        success: true,
        data: {
          voucherId,
          status: "active",
          validUntil: sold.validUntil,
          paymentMarkedAt: sold.paymentMarkedAt,
          replayed: false,
          emailSent,
          emailSkipReason,
          pdf,
        },
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    if (isRetryableLockFailure(error)) {
      return NextResponse.json(
        { success: false, code: "RETRY", error: "Sprzedaż tego bonu jeszcze trwa. Spróbuj ponownie za chwilę." },
        { status: 409, headers: { "Retry-After": "5" } }
      );
    }
    logger.error("[Vouchers API] In-salon sale failed", { salonId, voucherId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się sprzedać bonu" }, { status: 500 });
  }
}
