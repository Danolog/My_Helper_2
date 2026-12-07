/**
 * Wygasanie nieopłaconych zamówień bonów (PR bony B2): przebieg crona
 * `/api/cron/voucher-orders-expiry` (`runVoucherOrdersExpiry`) po listach z wyjść systemowych
 * `findSalonsWithExpiredVoucherOrders` i `findExpiredVoucherOrders`. Trasa podaje je jako
 * `VoucherExpirySource`: wyjścia `system/` importuje wyłącznie trasa (migawka L7).
 *
 * - Najpierw salony z przeterminowanymi zamówieniami i ich dostęp, dopiero potem zamówienia
 *   salonów z pełnym dostępem; limit przebiegu liczy się po tym filtrze, więc salony tylko do
 *   odczytu nie zajmują go na stałe (recenzja PR #743, zmiana 1).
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
import type { ExpiredVoucherOrderRef, SalonExpiredVoucherOrders } from "@/lib/server/system";
import { expireVoucherOrder, type ExpiredVoucherOrderNotice } from "@/lib/server/vouchers";
import { renderVoucherExpiryEmail } from "@/lib/vouchers/expiry-email";

/** Odczyty list przebiegu (wyjścia systemowe przekazuje trasa crona). */
export interface VoucherExpirySource {
  /** Salony z przeterminowanymi zamówieniami i liczbą tych zamówień. */
  listSalons(): Promise<SalonExpiredVoucherOrders[]>;
  /** Przeterminowane zamówienia tylko podanych salonów (najwyżej limit jednego przebiegu). */
  listOrders(salonIds: readonly string[]): Promise<ExpiredVoucherOrderRef[]>;
}

export interface VoucherExpiryRunResult {
  /** Zamówienia salonów z pełnym dostępem wzięte do przebiegu (najwyżej limit jednego przebiegu). */
  found: number;
  /** Faktycznie wygaszone w tym przebiegu. */
  expired: number;
  /**
   * Zamówienia salonów tylko do odczytu (albo bez odczytu dostępu), pominięte w tym przebiegu;
   * wszystkie zamówienia takich salonów, poza `found` i bez limitu przebiegu.
   */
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

/**
 * Dzieli salony na te z pełnym dostępem i pominięte. Pominięcie to `logger.warn`: salon, który
 * odszedł, zostaje tylko do odczytu na stałe, a jego zamówienia nie wygasną (widoczne w logach).
 */
async function splitSalonsByWriteAccess(
  salons: readonly SalonExpiredVoucherOrders[]
): Promise<{ writableSalonIds: string[]; skippedReadOnly: number }> {
  const writableSalonIds: string[] = [];
  let skippedReadOnly = 0;
  for (const { salonId, count } of salons) {
    const access = await readSalonWriteAccess(salonId);
    if (access.mode === "full") {
      writableSalonIds.push(salonId);
      continue;
    }
    skippedReadOnly += count;
    logger.warn("[Vouchers] Expiry skipped, salon read-only", { salonId, count });
  }
  return { writableSalonIds, skippedReadOnly };
}

/**
 * Jeden przebieg crona: salony z przeterminowanymi zamówieniami → dostęp salonu → zamówienia
 * salonów z pełnym dostępem → wygaśnięcie. Błąd odczytu listy rzuca (trasa zwraca 500).
 */
export async function runVoucherOrdersExpiry(source: VoucherExpirySource): Promise<VoucherExpiryRunResult> {
  const salons = await source.listSalons();
  if (salons.length === 0) return expireVoucherOrders([]);
  const { writableSalonIds, skippedReadOnly } = await splitSalonsByWriteAccess(salons);
  const refs = await source.listOrders(writableSalonIds);
  return expireVoucherOrders(refs, skippedReadOnly);
}

/**
 * Wygasza zamówienia z listy (kolejność listy, salonami); zwraca liczby przebiegu. Lista ma
 * zawierać tylko salony z pełnym dostępem (`runVoucherOrdersExpiry`); `skippedReadOnly` to liczba
 * zamówień pominiętych przed listą. Dostęp nie jest tu czytany ponownie: salon, który traci go
 * w tej sekundzie, może dostać jedno wygaśnięcie (okno pomijalne, recenzja PR #743).
 */
async function expireVoucherOrders(
  refs: readonly ExpiredVoucherOrderRef[],
  skippedReadOnly = 0
): Promise<VoucherExpiryRunResult> {
  const result: VoucherExpiryRunResult = {
    found: refs.length,
    expired: 0,
    skippedReadOnly,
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
