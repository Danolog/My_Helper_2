import { NextResponse } from "next/server";
import { isValidUuid, parseBody } from "@/lib/api-validation";
import { voucherBlikTransferTitle } from "@/lib/blik-transfer-title";
import { DEMO_SALON_CODE, demoSalonRefusal, isDemoSalon } from "@/lib/demo-salon";
import { sendEmail } from "@/lib/email";
import { allowEmailToRecipient } from "@/lib/email-recipient-limit";
import { logger } from "@/lib/logger";
import { getClientIp, strictRateLimit, apiRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { isOnlineBookingOpen, requireWritableSalon } from "@/lib/salon-write-access";
import { issueVoucher, voucherSaleOffer, type IssueVoucherError } from "@/lib/server/vouchers";
import { renderVoucherOrderEmail } from "@/lib/vouchers/order-email";
import { voucherOrderSchema } from "@/lib/vouchers/order-schema";

/**
 * Publiczna sprzedaż bonów podarunkowych salonu (PR bony 1b-ii), bez logowania.
 *
 * GET — oferta do formularza: dane salonu (sprzedawcy: nazwa, adres, NIP, e-mail, telefon,
 * klauzula informacyjna) i aktywne bony z ceną brutto. Bez numeru BLIK.
 * POST — zamówienie: bon `pending_payment`, zdarzenie `issued` (kupująca), odpowiedź 201 z danymi
 * przelewu BLIK (numer, odbiorca, kwota, tytuł) i e-mail z potwierdzeniem i wzorem formularza
 * odstąpienia. Kod bonu nie wychodzi: PDF z nowym kodem idzie po oznaczeniu wpłaty.
 *
 * Warunki sprzedaży przy KAŻDYM żądaniu (Ryan, warunek 1b pkt 6): salon demo nigdy (409
 * `DEMO_SALON`), moduł włączony, komplet danych sprzedawcy, numer BLIK bonów z potwierdzeniem,
 * pełny dostęp salonu (tryb tylko do odczytu: GET pokazuje brak sprzedaży, POST 403
 * `SALON_READ_ONLY` jak rezerwacja online). POST sprawdza je w transakcji zapisu
 * (`issueVoucher` z kupującą), więc zmiana ustawień w trakcie żądania nie przepuści zamówienia.
 *
 * Ochrona: limit IP (POST jak rezerwacja z zadatkiem, GET jak wolne terminy), limity salonu
 * i adresu e-mail w transakcji zapisu (429 z tą samą treścią i `Retry-After: 3600`) oraz limit
 * wysyłek e-maili na adres odbiorcy we wszystkich salonach (`allowEmailToRecipient`: 3/h, 10/doba).
 * Po przekroczeniu limitu wysyłek zamówienie i tak powstaje, e-mail nie wychodzi, a odpowiedź
 * jest taka jak przy awarii wysyłki (`emailSent: false`, dane przelewu na ekranie).
 * E-mail nie niesie tekstu z formularza (imion, dedykacji): patrz `renderVoucherOrderEmail`.
 * Logi: id salonu, id bonu i powód z zamkniętej listy; bez imion, adresu e-mail, dedykacji
 * i numeru BLIK.
 */

const RATE_LIMIT_MESSAGE = "Zbyt wiele żądań. Spróbuj ponownie później.";
const ORDER_LIMIT_RETRY_AFTER_S = 3600;
export const VOUCHER_SALE_UNAVAILABLE_CODE = "VOUCHER_SALE_UNAVAILABLE";
const SALE_UNAVAILABLE_MESSAGE = "Ten salon nie sprzedaje teraz bonów online. Zapytaj o bon w salonie.";
const SALON_NOT_FOUND_MESSAGE = "Nie znaleziono salonu.";
const DEFINITION_UNAVAILABLE_MESSAGE = "Ten bon nie jest już dostępny. Odśwież stronę i wybierz ponownie.";
const ORDER_FAILED_MESSAGE = "Nie udało się złożyć zamówienia. Spróbuj ponownie.";
const DEMO_VOUCHER_MESSAGE = "To salon demonstracyjny z przykładowymi danymi. Sprzedaż bonów jest w nim wyłączona.";

type RouteContext = { params: Promise<{ id: string }> };

function rateLimited(resetMs: number) {
  return NextResponse.json(
    { success: false, error: RATE_LIMIT_MESSAGE },
    { status: 429, headers: { "Retry-After": String(Math.ceil(resetMs / 1000)) } }
  );
}

function saleUnavailable() {
  return NextResponse.json(
    { success: false, code: VOUCHER_SALE_UNAVAILABLE_CODE, error: SALE_UNAVAILABLE_MESSAGE },
    { status: 409 }
  );
}

function invalidSalonId() {
  return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator salonu" }, { status: 400 });
}

export async function GET(request: Request, { params }: RouteContext) {
  const limit = await apiRateLimit.checkAsync(getClientIp(request));
  if (!limit.success) return rateLimited(limit.reset);

  const { id: salonId } = await params;
  // Format przed forSalon: kontekst RLS rzutuje się na ::uuid (zły format = 500 z bazy).
  if (!isValidUuid(salonId)) return invalidSalonId();

  try {
    const offer = await voucherSaleOffer(salonId);
    if (!offer.ok) {
      if (offer.reason === "salon_not_found") {
        return NextResponse.json({ success: false, error: SALON_NOT_FOUND_MESSAGE }, { status: 404 });
      }
      return NextResponse.json({
        success: true,
        data: { available: false, reason: offer.reason === "demo_salon" ? DEMO_SALON_CODE : VOUCHER_SALE_UNAVAILABLE_CODE },
      });
    }
    if (!(await isOnlineBookingOpen(salonId))) {
      return NextResponse.json({ success: true, data: { available: false, reason: VOUCHER_SALE_UNAVAILABLE_CODE } });
    }
    return NextResponse.json({
      success: true,
      data: { available: true, seller: offer.seller, definitions: offer.definitions },
    });
  } catch (error) {
    logger.error("[Vouchers API] Sale offer read failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się pobrać oferty bonów" }, { status: 500 });
  }
}

/** Odpowiedź na odmowę wydania bonu (zamknięta lista błędów `issueVoucher`). */
function issueErrorResponse(salonId: string, error: IssueVoucherError) {
  switch (error) {
    case "demo_salon":
      return NextResponse.json(demoSalonRefusal(DEMO_VOUCHER_MESSAGE), { status: 409 });
    case "salon_not_found":
      return NextResponse.json({ success: false, error: SALON_NOT_FOUND_MESSAGE }, { status: 404 });
    case "definition_not_found":
    case "definition_inactive":
    case "service_not_available":
      return NextResponse.json({ success: false, error: DEFINITION_UNAVAILABLE_MESSAGE }, { status: 404 });
    case "rate_limited":
      logger.warn("[Vouchers API] Order refused — daily limit", { salonId, reason: "order_daily_limit" });
      return NextResponse.json(
        { success: false, error: RATE_LIMIT_MESSAGE },
        { status: 429, headers: { "Retry-After": String(ORDER_LIMIT_RETRY_AFTER_S) } }
      );
    case "online_sale_closed":
    case "module_disabled":
    case "seller_data_missing":
    case "payment_not_configured":
      logger.warn("[Vouchers API] Order refused — sale unavailable", { salonId, reason: error });
      return saleUnavailable();
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  // Limit po IP przed czymkolwiek: trasa publiczna zapisuje dane i wysyła e-mail.
  const limit = await strictRateLimit.checkAsync(getClientIp(request));
  if (!limit.success) return rateLimited(limit.reset);

  const { id: salonId } = await params;
  if (!isValidUuid(salonId)) return invalidSalonId();
  // Salon demo: przed odczytem ciała i danych salonu.
  if (isDemoSalon(salonId)) return NextResponse.json(demoSalonRefusal(DEMO_VOUCHER_MESSAGE), { status: 409 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Nieprawidłowe dane żądania", code: "VALIDATION_FAILED" },
      { status: 400 }
    );
  }
  const parsed = parseBody(voucherOrderSchema, body);
  if (!parsed.ok) {
    // Do logu same nazwy pól: wartości to dane kupującej.
    logger.warn("[Vouchers API] Order validation failed", { fields: Object.keys(parsed.error.details) });
    const firstMessage = Object.values(parsed.error.details)[0];
    return NextResponse.json(
      { ...parsed.error, error: firstMessage ?? parsed.error.error, code: "VALIDATION_FAILED" },
      { status: 400 }
    );
  }
  const order = parsed.data;

  try {
    // Salon tylko do odczytu: ta sama bramka i odpowiedź co rezerwacja online gościa (403 SALON_READ_ONLY).
    const readOnly = await requireWritableSalon(salonId, "public");
    if (readOnly) return readOnly;

    const result = await issueVoucher(salonId, {
      definitionId: order.definitionId,
      buyerName: order.buyerName,
      buyerEmail: order.buyerEmail,
      recipientName: order.recipientName ?? null,
      dedication: order.dedication ?? null,
      actor: { kind: "buyer" },
    });
    if (!result.ok) return issueErrorResponse(salonId, result.error);
    // Wydanie kupującej zawsze niesie dane sprzedaży (issueVoucher z kupującą).
    if (!result.sale) throw new Error("Zamówienie bonu bez danych sprzedaży");

    const { seller, blikPhone } = result.sale;
    const transferTitle = voucherBlikTransferTitle(result.voucherId);
    logger.info("[Vouchers API] Voucher ordered", { salonId, voucherId: result.voucherId });

    // Potwierdzenie e-mailem: best-effort, zamówienie już istnieje, dane przelewu są na ekranie.
    // Limit wysyłek na adres odbiorcy: przy przekroczeniu bez e-maila i bez 429 (kupująca, której
    // adres ktoś zasypał, nadal może zamówić; odpowiedź nie odróżnia limitu od awarii wysyłki).
    const emailAllowed = await allowEmailToRecipient(order.buyerEmail).catch((error: unknown) => {
      logger.warn("[Vouchers API] Recipient limit check failed", { salonId, voucherId: result.voucherId, ...toErrorIdentity(error) });
      return false;
    });
    let emailSent = false;
    if (emailAllowed) {
      const email = renderVoucherOrderEmail({
        title: result.title,
        grossGr: result.initialValueGr,
        vatKind: result.vatKind,
        validityMonths: result.validityMonths,
        transferTitle,
        blikPhone,
        orderedAt: result.orderedAt,
        seller,
      });
      const sent = await sendEmail({ to: order.buyerEmail, salonId, ...email }).catch((error: unknown) => {
        logger.warn("[Vouchers API] Order e-mail failed", { salonId, voucherId: result.voucherId, ...toErrorIdentity(error) });
        return null;
      });
      if (sent && !sent.success) {
        logger.warn("[Vouchers API] Order e-mail not sent", { salonId, voucherId: result.voucherId, reason: sent.error });
      }
      emailSent = sent?.success === true;
    } else {
      logger.warn("[Vouchers API] Order e-mail skipped", { salonId, voucherId: result.voucherId, reason: "recipient_email_limit" });
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          voucherId: result.voucherId,
          title: result.title,
          amountGr: result.initialValueGr,
          vatKind: result.vatKind,
          blik: { phone: blikPhone, recipient: seller.legalName, title: transferTitle },
          emailSent,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    // Sama tożsamość błędu: treść błędu bazy niesie parametry zapytania (dane kupującej).
    logger.error("[Vouchers API] Order failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: ORDER_FAILED_MESSAGE }, { status: 500 });
  }
}
