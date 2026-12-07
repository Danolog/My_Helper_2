import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
// Bony B2: trasa systemowa (requireCronSecret, wiele salonów) — lista z wyjścia rejestru system/,
// każdy bon wygasa przez forSalon (expireVoucherOrders → expireVoucherOrder).
import { findExpiredVoucherOrders } from "@/lib/server/system";
import { expireVoucherOrders } from "@/lib/server/voucher-expiry";

/**
 * GET/POST /api/cron/voucher-orders-expiry
 *
 * Wygasza zamówienia bonów bez potwierdzonej wpłaty po 72 h (informacja przed zamówieniem,
 * `voucherPreContractInfo`) i wysyła kupującej e-mail o wygaśnięciu. Salony tylko do odczytu
 * są pomijane (opis w `src/lib/server/voucher-expiry.ts`).
 *
 * 200: przebieg bez błędów bazy (także przy pominiętych bonach i nieudanych e-mailach).
 * 500: błąd odczytu listy albo co najmniej jeden bon, którego nie dało się wygasić z powodu błędu;
 * reszta bonów jest wtedy już przetworzona, a nieudane czekają na kolejny przebieg.
 * Odpowiedź ma tylko liczby, bez id i danych kupujących.
 */
async function handleExpiry(request: Request) {
  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    const result = await expireVoucherOrders(await findExpiredVoucherOrders());
    if (result.found > 0) logger.info("[Cron] Voucher orders expiry", { ...result });

    if (result.failed > 0) {
      return NextResponse.json(
        { success: false, error: "Nie udało się wygasić części zamówień bonów", ...result },
        { status: 500 }
      );
    }
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    logger.error("[Cron] Voucher orders expiry error", { ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się wygasić zamówień bonów" }, { status: 500 });
  }
}

// Cloud Scheduler wywołuje trasę z nagłówkiem Authorization: Bearer CRON_SECRET; obie metody
// przechodzą przez requireCronSecret.
export async function GET(request: Request) {
  return handleExpiry(request);
}

export async function POST(request: Request) {
  return handleExpiry(request);
}
