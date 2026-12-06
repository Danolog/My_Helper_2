import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import { isSmsProviderEnabled } from "@/lib/sms";
import {
  SMS_BALANCE_CHECK_FAILED_LOG,
  SMS_BALANCE_LOW_LOG,
  readJustSendBalance,
  smsBalanceAlertThreshold,
} from "@/lib/sms-balance";

/**
 * POST /api/cron/sms-balance
 *
 * Kontrola salda konta JustSend przed jego wyczerpaniem: INSUFFICIENT_FUNDS
 * zatrzymuje SMS-y wszystkich salonów naraz, a pojedyncza wysyłka kończy się
 * tylko wpisem „failed”.
 *
 * - Bez SMS_PROVIDER_ENABLED="1" albo bez JUSTSEND_APP_KEY: 200 z `checked:
 *   false` i powodem, bez wywołania dostawcy i bez alertu (stan zamierzony).
 * - Saldo poniżej progu (SMS_BALANCE_ALERT_THRESHOLD, domyślnie
 *   `DEFAULT_SMS_BALANCE_ALERT_THRESHOLD`): `logger.error` ze stałym
 *   komunikatem SMS_BALANCE_LOW_LOG, saldem i progiem; odpowiedź 200.
 * - Błąd odczytu: `logger.error` ze stałym komunikatem
 *   SMS_BALANCE_CHECK_FAILED_LOG (powód, kod HTTP); odpowiedź 502, więc
 *   Cloud Scheduler ponawia próbę.
 * Odpowiedź i log niosą z danych konta tylko saldo — bez klucza, identyfikatora
 * konta i treści odpowiedzi dostawcy.
 */
async function handleBalanceCheck(request: Request) {
  try {
    const cronError = await requireCronSecret(request);
    if (cronError) return cronError;

    if (!isSmsProviderEnabled()) {
      logger.info("SMS balance check skipped: SMS provider disabled");
      return NextResponse.json({ success: true, data: { checked: false, reason: "provider_disabled" } });
    }

    const appKey = process.env.JUSTSEND_APP_KEY;
    if (!appKey) {
      logger.info("SMS balance check skipped: no JustSend app key");
      return NextResponse.json({ success: true, data: { checked: false, reason: "no_app_key" } });
    }

    const threshold = smsBalanceAlertThreshold();
    const result = await readJustSendBalance(appKey);
    if (!result.ok) {
      logger.error(SMS_BALANCE_CHECK_FAILED_LOG, {
        reason: result.reason,
        ...(result.status !== undefined ? { status: result.status } : {}),
      });
      return NextResponse.json({ success: false, error: "balance_check_failed" }, { status: 502 });
    }

    const low = result.balance < threshold;
    if (low) {
      logger.error(SMS_BALANCE_LOW_LOG, { balance: result.balance, threshold });
    } else {
      logger.info("SMS provider balance checked", { balance: result.balance, threshold });
    }

    return NextResponse.json({
      success: true,
      data: { checked: true, balance: result.balance, threshold, low },
    });
  } catch (error) {
    logger.error("SMS balance cron fatal error", { error });
    return NextResponse.json({ success: false, error: "Failed to check SMS balance" }, { status: 500 });
  }
}

// GET dla Cloud Scheduler (metoda GET, Authorization: Bearer CRON_SECRET);
// POST dla wywołań ręcznych. Oba przez requireCronSecret.
export async function GET(request: Request) {
  return handleBalanceCheck(request);
}

export async function POST(request: Request) {
  return handleBalanceCheck(request);
}
