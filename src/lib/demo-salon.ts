/**
 * Salon demonstracyjny: jeden salon na produkcji o stałym id, z danymi
 * przykładowymi (seed w `scripts/seed-demo.ts`). Pokazujemy go właścicielkom
 * salonów i daje asystentowi AI historię do odpowiedzi.
 *
 * Jedyne źródło id salonu demo dla aplikacji i skryptów
 * (`scripts/seed-demo-constants.ts` je stąd re-eksportuje). Bez kolumny w bazie
 * i bez migracji: salon demo to zwykły salon rozpoznawany po id.
 *
 * Co aplikacja robi inaczej dla salonu demo (`isDemoSalon`):
 * - `sendSms` i `sendPushNotification` (`lib/push.ts`) niczego nie wysyłają
 *   i nie zapisują w `notifications` (dane demo są fikcyjne, a obca
 *   rezerwacja w demo mogła podać prawdziwy numer lub adres);
 * - `sendEmail` blokuje tylko wywołania z `salonId` salonu demo: bez
 *   `salonId` e-mail wychodzi (e-maile konta, np. reset hasła). Trasy, które
 *   wysyłają klientom bez `salonId`, muszą same sprawdzić `isDemoSalon`;
 *   dziś to newsletter (`/api/newsletters/[id]/send`, odpowiedź 409);
 * - publiczne odczyty opinii (`/api/salons/[id]`, profil pracownika) pomijają
 *   opinie demo niezależnie od modułu opinii: opinie demo są zmyślone, a panel
 *   i AI czytają je normalnie;
 * - publiczna lista salonów (`catalog.ts`) w ogóle pomija salon demo;
 *   wizytówka demo działa z linku.
 *
 * Moduł bez importów i efektów ubocznych: importują go skrypty seeda i spec
 * Playwrighta.
 */

export const DEMO_SALON_ID = "00000000-0000-4000-8000-d00000000001";

/**
 * Czy to salon demonstracyjny. Puste lub brakujące id to nie salon demo.
 * Wielkość liter nie ma znaczenia: UUID w adresie może przyjść wielkimi
 * literami, a Postgres porówna je jak małe (inaczej omija się blokady demo).
 */
export function isDemoSalon(salonId: string | null | undefined): boolean {
  return typeof salonId === "string" && salonId.toLowerCase() === DEMO_SALON_ID;
}
