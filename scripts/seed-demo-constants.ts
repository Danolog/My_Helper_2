/**
 * Stałe salonu demo: wspólne dla generatora danych (`scripts/seed-demo-data.ts`),
 * zapisu (`scripts/seed-demo-write.ts`), seeda (`scripts/seed-demo.ts`),
 * testów i `tests/marketing/screenshots.spec.ts`.
 *
 * Moduł bez efektów ubocznych (bez połączenia z bazą przy imporcie), więc spec
 * Playwrighta może go importować — w odróżnieniu od samego seeda.
 */

// Id salonu demo żyje w aplikacji (`isDemoSalon` wyłącza dla niego wysyłki
// i publiczne opinie); skrypty biorą je stamtąd, żeby było jedno źródło.
export { DEMO_SALON_ID } from "../src/lib/demo-salon";
export const DEMO_SALON_NAME = "Pracownia Urody Lena";
export const DEMO_SALON_SLUG = "pracownia-urody-lena";
export const DEMO_OWNER_EMAIL = "demo-zrzuty@example.com";
export const DEMO_OWNER_NAME = "Lena Wiśniewska";

// Konto właścicielki demo (Better Auth). Stałe id: zapis seeda dotyka tylko tych wierszy.
export const DEMO_OWNER_USER_ID = "demo-owner-user-id-00001";
export const DEMO_OWNER_ACCOUNT_ID = "demo-owner-account-00001";
export const DEMO_OWNER_VERIFICATION_ID = "demo-owner-email-verify-001";

// Hasło wyłącznie testowe: konto istnieje tylko w bazie CI joba zrzutów
// (workflow Marketing Screenshots z gałęzi feat/zrzuty-ci, push na feat/zrzuty-*;
// poza main, bo strażnik jobów z bazą #190/#194). DEMO_PASSWORD pozwala je nadpisać.
const DEMO_PASSWORD_TEST_ONLY_DEFAULT = "DemoZrzuty123!";

export function demoOwnerPassword(): string {
  return process.env.DEMO_PASSWORD || DEMO_PASSWORD_TEST_ONLY_DEFAULT;
}
