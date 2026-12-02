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
 * - `sendEmail` blokuje wywołania z `salonId` salonu demo. Pole jest
 *   wymagane w typie (`string | null`); `null` mają tylko e-maile konta
 *   (weryfikacja, reset hasła), które idą do właściciela konta. Newsletter
 *   (`/api/newsletters/[id]/send`) odpowiada dla demo 409 jeszcze przed
 *   odczytem odbiorców;
 * - publiczne odczyty opinii (`/api/salons/[id]`, profil pracownika) pomijają
 *   opinie demo niezależnie od modułu opinii: opinie demo są zmyślone, a panel
 *   i AI czytają je normalnie;
 * - publiczna lista salonów (`catalog.ts`) w ogóle pomija salon demo;
 *   wizytówka demo działa z linku;
 * - publiczne zapisy (rezerwacja gościa i klienta portalu, zadatki, lista
 *   oczekujących, opinia) dostają 409 `DEMO_SALON` (`demoSalonRefusal`):
 *   obca osoba nie zostawi imienia ani numeru w kartotece, którą pokazujemy
 *   innym właścicielkom. Personel salonu demo dodaje wizyty z panelu
 *   normalnie, a wolne terminy (`available-slots`) zostają otwarte;
 * - wizytówka, rezerwacja i panel salonu demo mają pasek „Salon
 *   demonstracyjny” (`components/demo-salon-banner.tsx`).
 *
 * To nie jest lokalny „Beauty Studio Demo” z `src/lib/server/system/seed.ts`
 * (id `…000000000001`): tamten seed działa tylko poza produkcją i
 * `isDemoSalon` go nie obejmuje.
 *
 * Moduł bez importów i efektów ubocznych: importują go skrypty seeda i spec
 * Playwrighta.
 */

export const DEMO_SALON_ID = "00000000-0000-4000-8000-d00000000001";

/** Id salonu demo bez myślników: postać, do której `isDemoSalon` sprowadza wejście. */
const DEMO_SALON_KEY = DEMO_SALON_ID.replace(/-/g, "");

/** Znaki, które Postgres pomija przy czytaniu `uuid`: klamry i myślniki. */
const UUID_DECORATION = /[{}-]/g;

/**
 * Czy to salon demonstracyjny. Puste lub brakujące id to nie salon demo.
 *
 * Porównanie w tej samej postaci, w jakiej Postgres czyta `uuid`: bez
 * względu na wielkość liter, z klamrami albo bez, z myślnikami w dowolnych
 * miejscach albo bez nich (`{D0…}`, 32 znaki bez myślników). Trasa, która
 * nie sprawdza formatu id, przekazuje do bazy taki zapis, a baza trafia
 * w salon demo; porównanie samych napisów przepuściłoby wtedy blokadę.
 * Szersze dopasowanie niczego nie otwiera, bo `isDemoSalon` tylko odbiera
 * możliwości.
 */
export function isDemoSalon(salonId: string | null | undefined): boolean {
  if (typeof salonId !== "string") return false;
  return salonId.trim().toLowerCase().replace(UUID_DECORATION, "") === DEMO_SALON_KEY;
}

/** Kod odpowiedzi 409 dla zapisu, którego salon demo nie przyjmuje. */
export const DEMO_SALON_CODE = "DEMO_SALON";

/** Komunikat 409 dla rezerwacji, zadatku i listy oczekujących w salonie demo. */
export const DEMO_SALON_BOOKING_MESSAGE =
  "To salon demonstracyjny z przykładowymi danymi. Rezerwacje online są w nim wyłączone.";

/** Komunikat 409 dla opinii o wizycie w salonie demo. */
export const DEMO_SALON_REVIEW_MESSAGE =
  "To salon demonstracyjny z przykładowymi danymi. Opinie są w nim wyłączone.";

/**
 * Treść odpowiedzi 409 dla publicznego zapisu w salonie demo. Trasa wysyła ją
 * przed zapisem, a gdy salon zna z żądania, także przed odczytem jego danych:
 * `NextResponse.json(demoSalonRefusal(), { status: 409 })`. Zwykły obiekt,
 * bo ten moduł nie ma importów (czytają go seed i Playwright).
 */
export function demoSalonRefusal(message: string = DEMO_SALON_BOOKING_MESSAGE): {
  success: false;
  code: typeof DEMO_SALON_CODE;
  error: string;
} {
  return { success: false, code: DEMO_SALON_CODE, error: message };
}
