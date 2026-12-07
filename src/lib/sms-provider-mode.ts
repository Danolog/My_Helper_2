import { getSmsMode } from "@/lib/notification-settings";
import { resolveSmsMode, type SmsMode } from "@/lib/salon-phone-sms";
import { isSmsProviderEnabled } from "@/lib/sms";
import { isSmsProviderSalonListed, salonSendsViaProvider } from "@/lib/sms-provider-salons";
import { isSmsSalonBlocked } from "@/lib/sms-salon-block";

/**
 * Tryb SMS "provider" (wysyłka automatyczna przez MyHelper) po stronie
 * serwera: kto może go wybrać i według jakiego trybu działają przyciski
 * „wyślij z telefonu”. Samą wysyłkę bramkuje `sendSms` (`@/lib/sms`) tym
 * samym warunkiem.
 *
 * `salonId` musi pochodzić z sesji albo z zapytania systemowego (cron),
 * nigdy z adresu ani body — jak w `getSmsMode`.
 */

/**
 * Czy salon może korzystać z wysyłki przez dostawcę: wysyłka włączona
 * (SMS_PROVIDER_ENABLED="1"), salon na liście operatora
 * (SMS_PROVIDER_SALON_IDS) i niezablokowany (SMS_BLOCKED_SALON_IDS). Bez
 * odczytu bazy — o tym, czy salon tryb wybrał, mówi `isSalonOnProviderSms`.
 */
export function isSmsProviderAvailableForSalon(salonId: string): boolean {
  return isSmsProviderEnabled() && isSmsProviderSalonListed(salonId) && !isSmsSalonBlocked(salonId);
}

/**
 * Czy SMS-y do klientów salonu wysyła teraz serwer: wysyłka dostępna dla
 * salonu i zapisany tryb "provider" — ten sam warunek, którym `sendSms`
 * bramkuje wysyłkę. Fail-closed: błąd odczytu trybu daje "off"
 * (`getSmsMode`), więc false.
 */
export async function isSalonOnProviderSms(salonId: string): Promise<boolean> {
  if (!isSmsProviderEnabled() || isSmsSalonBlocked(salonId)) return false;
  return salonSendsViaProvider(salonId);
}

/**
 * Tryb, według którego działają przyciski SMS i lista „SMS do wysłania”:
 * zapisany "provider" bez dostępnej wysyłki działa jak "phone"
 * (`resolveSmsMode`). Błąd odczytu → "off".
 */
export async function getEffectiveSmsMode(salonId: string): Promise<SmsMode> {
  const stored = await getSmsMode(salonId);
  return resolveSmsMode(stored, isSmsProviderAvailableForSalon(salonId));
}
