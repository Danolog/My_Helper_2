/**
 * Atrapa `@/lib/sms-provider-salons` dla testów, w których salon ma wysyłać SMS-y przez
 * dostawcę (tryb "provider" z listy operatora SMS_PROVIDER_SALON_IDS): każdy salon jest na
 * liście i wysyła przez dostawcę. Testy szablonów, dostawcy i cronów nie muszą wtedy
 * stawiać trybu salonu w bazie ani listy w env.
 *
 * Prawdziwą listę i odczyt trybu sprawdza `__tests__/lib/sms-provider-salons.test.ts`,
 * a pominięcie salonu bez trybu "provider" — testy bramki salonu i `sendSms`.
 */
import { vi } from "vitest";
import type * as SmsProviderSalons from "@/lib/sms-provider-salons";

/** Moduł atrapy: wszystkie eksporty `@/lib/sms-provider-salons`, każdy przepuszcza salon. */
export function smsProviderSalonsAllMock(): typeof SmsProviderSalons {
  return {
    isSmsProviderSalonListed: vi.fn(() => true),
    salonSendsViaProvider: vi.fn(async () => true),
  };
}
