import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/auth-middleware";
import { logger } from "@/lib/logger";
import {
  SMS_DELETION_REQUEST_CONFIRM_DAYS,
  SMS_DELETION_REQUESTS_UNCONFIRMED_LOG,
  SMS_DELETIONS_CHECK_FAILED_LOG,
  SMS_DELETIONS_OVERDUE_DAYS,
  SMS_DELETIONS_OVERDUE_LOG,
  SMS_RETENTION_FAILED_LOG,
} from "@/lib/server/retention/sms-provider-deletions";
// Trasa systemowa (requireCronSecret, wszystkie salony) — wyjścia z rejestru system/
import { readSmsProviderDeletionStats, retainSmsNotifications } from "@/lib/server/system";

/**
 * GET/POST /api/cron/sms-deletions (raz dziennie)
 *
 * 1. Retencja 12 miesięcy SMS-ów w `notifications`: SMS-y wysłane przez dostawcę trafiają
 *    do kolejki usunięć u dostawcy (`retention_12m`), potem wiersze są usuwane — w jednej
 *    transakcji na partię (`retainSmsNotifications`).
 * 2. Liczby kolejki `sms_provider_deletions` (po retencji, więc obejmują jej wiersze):
 *    - najstarszy wiersz bez prośby do dostawcy starszy niż `SMS_DELETIONS_OVERDUE_DAYS`
 *      → `logger.error(SMS_DELETIONS_OVERDUE_LOG)`;
 *    - prośba bez potwierdzenia starsza niż `SMS_DELETION_REQUEST_CONFIRM_DAYS`
 *      → `logger.error(SMS_DELETION_REQUESTS_UNCONFIRMED_LOG)`.
 *    Oba stany zwracają 200 (to zaległość procedury ręcznej, nie awaria; ponowienie
 *    Schedulera nic nie zmieni). Alert: `myhelper-sms-deletions-alert` w monitoring.sh.
 * Błąd retencji albo odczytu: osobny stały komunikat i 500 (Scheduler ponawia). Błąd
 * retencji nie zatrzymuje odczytu liczb.
 *
 * Log i odpowiedź: wyłącznie liczby — bez identyfikatorów wiadomości, salonów i klientów.
 * Działa niezależnie od SMS_PROVIDER_ENABLED: retencja dotyczy też SMS-ów wysłanych
 * wcześniej, a kolejka — wiadomości, które już są u dostawcy.
 */
async function handle(request: Request) {
  try {
    return await run(request);
  } catch (error) {
    logger.error("SMS deletions cron fatal error", { error });
    return NextResponse.json({ success: false, error: "Failed to run SMS deletions cron" }, { status: 500 });
  }
}

async function run(request: Request) {
  const cronError = await requireCronSecret(request);
  if (cronError) return cronError;

  let retention: Awaited<ReturnType<typeof retainSmsNotifications>> | null = null;
  try {
    retention = await retainSmsNotifications();
  } catch (error) {
    logger.error(SMS_RETENTION_FAILED_LOG, { error });
  }

  let stats: Awaited<ReturnType<typeof readSmsProviderDeletionStats>> | null = null;
  try {
    stats = await readSmsProviderDeletionStats();
  } catch (error) {
    logger.error(SMS_DELETIONS_CHECK_FAILED_LOG, { error });
  }

  if (stats) {
    if (stats.overdue > 0) {
      logger.error(SMS_DELETIONS_OVERDUE_LOG, {
        overdue: stats.overdue,
        oldestPendingDays: stats.oldestPendingDays,
        thresholdDays: SMS_DELETIONS_OVERDUE_DAYS,
      });
    }
    if (stats.unconfirmed > 0) {
      logger.error(SMS_DELETION_REQUESTS_UNCONFIRMED_LOG, {
        unconfirmed: stats.unconfirmed,
        thresholdDays: SMS_DELETION_REQUEST_CONFIRM_DAYS,
      });
    }
    logger.info("SMS provider deletions checked", { ...stats });
  }

  if (!retention || !stats) {
    return NextResponse.json(
      {
        success: false,
        error: !retention ? "sms_retention_failed" : "sms_deletions_check_failed",
        ...(retention ? { retention } : {}),
        ...(stats ? { stats } : {}),
      },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true, data: { retention, stats } });
}

// GET dla Cloud Scheduler (metoda GET, Authorization: Bearer CRON_SECRET);
// POST dla wywołań ręcznych. Oba przez requireCronSecret.
export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
