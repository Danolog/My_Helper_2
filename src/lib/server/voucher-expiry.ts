/**
 * Wygasanie nieopłaconych zamówień bonów (PR bony B2): przebieg crona
 * `/api/cron/voucher-orders-expiry` po liście z wyjścia systemowego `findExpiredVoucherOrders`.
 *
 * - Każdy bon wygasa we własnej transakcji `expireVoucherOrder` (forSalon, blokada wiersza,
 *   ponowne sprawdzenie stanu i wieku). Bon opłacony w międzyczasie zostaje aktywny.
 * - **Salon tylko do odczytu jest pomijany** (warunek Ethana, PR #740 pkt 2): taki salon nie może
 *   oznaczyć wpłaty (403 `SALON_READ_ONLY`), więc wygaśnięcie anulowałoby zamówienie, za które
 *   kupująca mogła już zapłacić, bez szansy na potwierdzenie. Zamówienia czekają, aż salon odzyska
 *   pełny dostęp; wtedy kolejny przebieg je wygasza, jeśli nadal są nieopłacone. Błąd odczytu
 *   dostępu też oznacza pominięcie (`readSalonWriteAccess` zwraca wtedy tryb inny niż pełny).
 * - Po wygaśnięciu e-mail do kupującej (bez tekstu z formularza) przez limit na adres odbiorcy;
 *   porażka e-maila nie cofa wygaśnięcia i nie przerywa przebiegu.
 * - Błąd jednego bonu nie zatrzymuje pozostałych; wołający dostaje liczbę błędów.
 *
 * Logi: id salonu, id bonu, liczby i powody z zamkniętej listy; nigdy adres e-mail ani treść.
 */
import { sendEmail } from "@/lib/email";
import { allowEmailToRecipient } from "@/lib/email-recipient-limit";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import type { ExpiredVoucherOrderRef } from "@/lib/server/system";
import { expireVoucherOrder, type ExpiredVoucherOrderNotice } from "@/lib/server/vouchers";
import { renderVoucherExpiryEmail } from "@/lib/vouchers/expiry-email";

export interface VoucherExpiryRunResult {
  /** Zamówienia z listy (najwyżej limit jednego przebiegu). */
  found: number;
  /** Faktycznie wygaszone w tym przebiegu. */
  expired: number;
  /** Pominięte, bo salon jest tylko do odczytu (albo nie dało się odczytać jego dostępu). */
  skippedReadOnly: number;
  /** Zmienione od odczytu listy (opłacone, anulowane, usunięte): bez zmiany. */
  skippedChanged: number;
  /** Błąd bazy przy wygaszaniu (bon bez zmiany, kolejny przebieg spróbuje ponownie). */
  failed: number;
  emailsSent: number;
  emailsNotSent: number;
}

type ExpiryEmailFailure = "recipient_limit" | "send_failed" | "error";

/** E-mail o wygaśnięciu; `null` = wysłany, inaczej powód z zamkniętej listy. Nigdy nie rzuca. */
async function sendExpiryEmail(salonId: string, voucherId: string, notice: ExpiredVoucherOrderNotice): Promise<ExpiryEmailFailure | null> {
  try {
    // Błąd sprawdzenia limitu = bez wysyłki (jak e-mail zamówienia i PDF).
    const allowed = await allowEmailToRecipient(notice.buyerEmail).catch(() => false);
    if (!allowed) return "recipient_limit";
    const email = renderVoucherExpiryEmail({
      title: notice.title,
      grossGr: notice.initialValueGr,
      vatKind: notice.vatKind,
      orderedAt: notice.orderedAt,
      seller: notice.seller,
    });
    const result = await sendEmail({ to: notice.buyerEmail, salonId, ...email });
    return result.success ? null : "send_failed";
  } catch (error) {
    logger.error("[Vouchers] Expiry e-mail failed", { salonId, voucherId, ...toErrorIdentity(error) });
    return "error";
  }
}

/** Wygasza zamówienia z listy (kolejność listy, salonami); zwraca liczby przebiegu. */
export async function expireVoucherOrders(refs: readonly ExpiredVoucherOrderRef[]): Promise<VoucherExpiryRunResult> {
  const result: VoucherExpiryRunResult = {
    found: refs.length,
    expired: 0,
    skippedReadOnly: 0,
    skippedChanged: 0,
    failed: 0,
    emailsSent: 0,
    emailsNotSent: 0,
  };

  const bySalon = new Map<string, string[]>();
  for (const { salonId, voucherId } of refs) {
    const ids = bySalon.get(salonId);
    if (ids) ids.push(voucherId);
    else bySalon.set(salonId, [voucherId]);
  }

  for (const [salonId, voucherIds] of bySalon) {
    const access = await readSalonWriteAccess(salonId);
    if (access.mode !== "full") {
      result.skippedReadOnly += voucherIds.length;
      logger.info("[Vouchers] Expiry skipped, salon read-only", { salonId, count: voucherIds.length });
      continue;
    }

    for (const voucherId of voucherIds) {
      let outcome: Awaited<ReturnType<typeof expireVoucherOrder>>;
      try {
        outcome = await expireVoucherOrder(salonId, voucherId);
      } catch (error) {
        result.failed++;
        logger.error("[Vouchers] Order expiry failed", { salonId, voucherId, ...toErrorIdentity(error) });
        continue;
      }
      if (!outcome.ok) {
        result.skippedChanged++;
        continue;
      }
      result.expired++;
      logger.info("[Vouchers] Order expired", { salonId, voucherId });

      const emailFailure = await sendExpiryEmail(salonId, voucherId, outcome.notice);
      if (emailFailure) {
        result.emailsNotSent++;
        logger.warn("[Vouchers] Expiry e-mail not sent", { salonId, voucherId, reason: emailFailure });
      } else {
        result.emailsSent++;
      }
    }
  }

  return result;
}
