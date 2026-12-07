/**
 * Wysyłka PDF bonu e-mailem do kupującej (PR bony 1b-ii, część B): po „Wpłata otrzymana” i przy
 * ponownej wysyłce z panelu. Wołający podaje funkcję `obtainCode`, która zwraca kod: przy wpłacie
 * gotowy kod z `markVoucherPayment`, przy ponownej wysyłce `reissueVoucherCode` (nowy kod, stary
 * przestaje działać, w jednej transakcji). Kod jawnie żyje tylko w pamięci tego wywołania i w PDF.
 *
 * Kolejność: dane bonu i salonu → limit wysyłek na adres odbiorcy (ten sam co e-mail zamówienia;
 * Ryan, warunek B pkt 4) → kod (`obtainCode`) → PDF → e-mail → zdarzenie `code_sent`, tylko gdy
 * wysłany kod jest nadal kodem aktywnego bonu (warunek Ethana, PR #742; inaczej
 * `code_superseded` albo `invalid_state` i panel pokazuje bon jako niewysłany). Kod powstaje
 * dopiero po przeszkodach przewidywalnych (brak danych sprzedawcy, limit wysyłek), więc ponowna
 * wysyłka, która i tak nie wyjdzie, nie unieważnia działającego kodu z poprzedniego PDF (recenzja
 * Leo, PR #742). Awarii dostawcy nie da się przewidzieć: wtedy nowy kod już jest, a panel pokazuje
 * bon jako niewysłany. Każda porażka kończy się wynikiem
 * `{ sent: false, reason }` (zamknięta lista), nigdy wyjątkiem: wpłata jest już zapisana, a panel
 * pokazuje bon jako niewysłany z przyciskiem ponownej wysyłki (recenzja Leo, PR #740). Do logu idą
 * tylko id salonu, id bonu i powód; nigdy kod, adres e-mail ani treść błędu.
 */
import { sendEmail } from "@/lib/email";
import { allowEmailToRecipient } from "@/lib/email-recipient-limit";
import { safeHttpUrl } from "@/lib/escape-html";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import {
  readVoucherForDelivery,
  recordVoucherCodeSent,
  type StaffActor,
  type VoucherChangeError,
} from "@/lib/server/vouchers";
import { renderVoucherPdfEmail } from "@/lib/vouchers/voucher-email";
import { renderVoucherPdf, VOUCHER_PDF_FILE_NAME } from "@/lib/vouchers/voucher-pdf";

export type VoucherDeliveryFailure =
  | "not_found"
  | "invalid_state"
  | "seller_data_missing"
  | "recipient_limit"
  | "send_failed"
  | "code_superseded"
  | "error";

export type VoucherDeliveryOutcome = { sent: true } | { sent: false; reason: VoucherDeliveryFailure };

/** Wydanie kodu do PDF; porażka (`not_found`, `invalid_state`) kończy dostawę bez wysyłki. */
export type ObtainVoucherCode = () => Promise<{ ok: true; code: string } | { ok: false; error: VoucherChangeError }>;

/** Strona rezerwacji salonu z naszej domeny albo null, gdy adres aplikacji nie jest http(s). */
export function voucherBookingUrl(salonId: string): string | null {
  const origin = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  return safeHttpUrl(`${origin}/salons/${salonId}/book`);
}

function notSent(salonId: string, voucherId: string, reason: VoucherDeliveryFailure): VoucherDeliveryOutcome {
  logger.warn("[Vouchers] PDF e-mail not sent", { salonId, voucherId, reason });
  return { sent: false, reason };
}

/** Dodatki e-maila: link do informacji salonu o danych osobowych (sprzedaż w salonie). */
export interface VoucherDeliveryOptions {
  privacyNoticeUrl?: string | null;
}

export async function deliverVoucherPdf(
  salonId: string,
  voucherId: string,
  obtainCode: ObtainVoucherCode,
  actor: StaffActor,
  options: VoucherDeliveryOptions = {}
): Promise<VoucherDeliveryOutcome> {
  try {
    const read = await readVoucherForDelivery(salonId, voucherId);
    if (!read.ok) return notSent(salonId, voucherId, read.error);
    const voucher = read.data;

    // Błąd sprawdzenia limitu = bez wysyłki (jak e-mail zamówienia).
    const allowed = await allowEmailToRecipient(voucher.buyerEmail).catch(() => false);
    if (!allowed) return notSent(salonId, voucherId, "recipient_limit");

    const issued = await obtainCode();
    if (!issued.ok) return notSent(salonId, voucherId, issued.error);
    const { code } = issued;

    const bookingUrl = voucherBookingUrl(salonId);
    const pdf = renderVoucherPdf({
      code,
      title: voucher.title,
      kind: voucher.kind,
      serviceName: voucher.serviceName,
      valueGr: voucher.initialValueGr,
      vatKind: voucher.vatKind,
      validUntil: voucher.validUntil,
      recipientName: voucher.recipientName,
      dedication: voucher.dedication,
      bookingUrl,
      seller: voucher.seller,
    });
    const email = renderVoucherPdfEmail({
      title: voucher.title,
      valueGr: voucher.initialValueGr,
      vatKind: voucher.vatKind,
      validUntil: voucher.validUntil,
      bookingUrl,
      seller: voucher.seller,
      privacyNoticeUrl: options.privacyNoticeUrl ?? null,
    });
    const result = await sendEmail({
      to: voucher.buyerEmail,
      salonId,
      ...email,
      attachments: [{ filename: VOUCHER_PDF_FILE_NAME, content: pdf }],
    });
    if (!result.success) return notSent(salonId, voucherId, "send_failed");

    logger.info("[Vouchers] PDF e-mail sent", { salonId, voucherId });
    // E-mail już wyszedł. Błąd zapisu śladu nie zmienia wyniku dla wołającego (panel pokaże bon
    // jako niewysłany, a ponowna wysyłka da nowy kod, więc nie powstaną dwa ważne kody).
    const recorded = await recordVoucherCodeSent(salonId, voucherId, actor, code).catch((error: unknown) => {
      logger.error("[Vouchers] PDF sent, event not recorded", { salonId, voucherId, ...toErrorIdentity(error) });
      return null;
    });
    // Kod z tego e-maila już nie działa (nowszy kod albo bon nieaktywny): kupująca nie ma ważnego
    // bonu, więc wynik to „niewysłany”, a panel proponuje ponowną wysyłkę.
    if (recorded && !recorded.recorded) return notSent(salonId, voucherId, recorded.reason);
    return { sent: true };
  } catch (error) {
    logger.error("[Vouchers] PDF delivery failed", { salonId, voucherId, ...toErrorIdentity(error) });
    return { sent: false, reason: "error" };
  }
}
