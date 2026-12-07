import { logger } from "@/lib/logger";
import { getSmsMode } from "@/lib/notification-settings";
import { parseSmsBlockedSalonIds } from "@/lib/sms-salon-block";

/**
 * Lista operatora salonów, które mogą wybrać tryb SMS "provider" (wysyłka
 * automatyczna przez MyHelper), zmienna SMS_PROVIDER_SALON_IDS: identyfikatory
 * salonów (UUID) rozdzielone przecinkami, spacje ignorowane, pusta albo brak =
 * nikt. Do czasu pakietów SMS koszt wysyłki idzie z konta MyHelper u dostawcy,
 * więc o tym, kto może z niej korzystać, decyduje operator zmianą zmiennej
 * i nowym wdrożeniem, bez migracji bazy. Format jak SMS_BLOCKED_SALON_IDS
 * (`@/lib/sms-salon-block`), to samo parsowanie.
 */

let cache: { raw: string; ids: ReadonlySet<string> } | null = null;

/**
 * Lista z bieżącej wartości zmiennej. Wynik zapamiętany dla tej samej
 * wartości, więc ostrzeżenie o niepoprawnych wpisach idzie raz na wartość —
 * z liczbą wpisów, bez ich treści.
 */
function providerSalonIds(): ReadonlySet<string> {
  const raw = process.env.SMS_PROVIDER_SALON_IDS ?? "";
  if (cache?.raw !== raw) {
    const parsed = parseSmsBlockedSalonIds(raw);
    if (parsed.invalid > 0) {
      logger.warn("SMS_PROVIDER_SALON_IDS: niepoprawne wpisy pominięte", { invalid: parsed.invalid });
    }
    cache = { raw, ids: parsed.ids };
  }
  return cache.ids;
}

/** Czy salon jest na liście operatora do wysyłki automatycznej przez MyHelper? */
export function isSmsProviderSalonListed(salonId: string): boolean {
  const ids = providerSalonIds();
  return ids.size > 0 && ids.has(salonId.toLowerCase());
}

/**
 * Czy salon wysyła SMS-y do klientów przez dostawcę: jest na liście operatora
 * i ma zapisany tryb "provider". Lista najpierw (bez bazy). Fail-closed: błąd
 * odczytu trybu daje "off" (`getSmsMode`), więc false. Flagę
 * SMS_PROVIDER_ENABLED i blokadę operatora sprawdza wołający (`sendSms`,
 * `@/lib/sms-provider-mode`).
 */
export async function salonSendsViaProvider(salonId: string): Promise<boolean> {
  if (!isSmsProviderSalonListed(salonId)) return false;
  return (await getSmsMode(salonId)) === "provider";
}
