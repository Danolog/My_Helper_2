/**
 * Stałe salonu demo do zrzutów ekranu (zadanie 3.8): wspólne dla
 * `scripts/seed-demo.ts` i `tests/marketing/screenshots.spec.ts`.
 *
 * Moduł bez efektów ubocznych (bez połączenia z bazą przy imporcie), więc spec
 * Playwrighta może go importować — w odróżnieniu od samego seeda.
 */

export const DEMO_SALON_ID = "00000000-0000-4000-8000-d00000000001";
export const DEMO_SALON_NAME = "Pracownia Urody Lena";
export const DEMO_OWNER_EMAIL = "demo-zrzuty@example.com";

// Hasło wyłącznie testowe: konto istnieje tylko w bazie CI joba zrzutów
// (workflow Marketing Screenshots z gałęzi feat/zrzuty-ci, push na feat/zrzuty-*;
// poza main, bo strażnik jobów z bazą #190/#194). DEMO_PASSWORD pozwala je nadpisać.
const DEMO_PASSWORD_TEST_ONLY_DEFAULT = "DemoZrzuty123!";

export function demoOwnerPassword(): string {
  return process.env.DEMO_PASSWORD || DEMO_PASSWORD_TEST_ONLY_DEFAULT;
}
