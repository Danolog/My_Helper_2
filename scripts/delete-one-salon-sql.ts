/**
 * Usunięcie JEDNEGO salonu na jego prośbę: jedno źródło dwóch plików SQL
 * w `infra/db/cleanup/` (runbook: docs/runbook-usuniecie-jednego-salonu.md).
 *
 * Podstawa: regulamin pkt 6.4 i 6.6 (wypowiedzenie przez salon, dane po rozwiązaniu umowy),
 * umowa powierzenia (zwrot i usunięcie danych po zakończeniu umowy), strona kontaktu (prośba
 * z adresu e-mail konta, realizacja do miesiąca). Blok jest wzorowany na usunięciu danych
 * testowych (`scripts/cleanup-test-data-sql.ts`): ta sama transakcja pliku, kontrola roli,
 * inwentarza i wyzwalaczy, blokada tabel, liczby przed i po, wariant próby i produkcji.
 *
 * Różnica: blok dotyka jednego salonu. Salon wskazują dwie stałe, które wykonujący wpisuje
 * w edytorze Cloud SQL Studio (id salonu i id konta właściciela z odczytu weryfikacji).
 * W repo stoją w nich znaczniki, a blok bez podmiany odmawia. Każdy wiersz innych salonów
 * i kont ma po bloku tę samą liczbę i ten sam skrót treści co przed (kaskada albo SET NULL
 * w cudzym wierszu = rozbieżność i ROLLBACK całości).
 *
 * Decyzja na tabelę (`DELETE_SALON_SCOPES`):
 * - `delete`: warunek SQL na wierszu `t` do usunięcia (`$1` = id salonu, konta do usunięcia
 *   w `pg_temp.delete_salon_users`);
 * - `anonymize`: wiersz zostaje, a blok czyści w nim dane osób i powiązania (jedyny wyjątek
 *   bez czyszczenia: wycofanie zgody właściciela usuwanego konta, `CONSENT_REVOKE_*`);
 * - `split`: część wierszy salonu znika, część zostaje zanonimizowana (warunki rozłączne);
 * - `keep`: tabela bez zmian, z uzasadnieniem (np. ślady akceptacji regulaminu i DPA).
 *
 * Konta (`ACCOUNT_RULE`): kandydaci to konto właściciela i konta personelu salonu. Konto
 * znika tylko wtedy, gdy nie ma śladu poza tym salonem: nie jest właścicielem ani
 * pracownikiem innego salonu, nie rezerwowało wizyt w innym salonie, nie dodało wpisu na
 * listę oczekujących innego salonu, nie ma innego salonu w ulubionych, nie akceptowało
 * dokumentów dla innego salonu i nie włączało pilotażu innemu salonowi (konto administratora).
 * Konta klientek portalu nie są kandydatami: zostają, a znikają
 * tylko ich dane w tym salonie (wizyty, karta klienta, ulubiony salon).
 *
 * Dokumenty (decyzja Ethana i Ryana): faktury salonu (`invoices`) wystawia salon swoim
 * klientkom i to on je przechowuje, więc MyHelper oddaje je w kopii i usuwa. Zostają tylko
 * płatności salonu za abonament (`subscription_payments`, rozliczenie MyHelper) z rodzicami:
 * anulowaną subskrypcją i wierszem salonu bez danych. Salon z subskrypcją Stripe blok odrzuca.
 *
 * Moduł bez efektów ubocznych: test jednostkowy porównuje pliki SQL z `renderDeleteSalonSql`
 * i listę ze schematem, a test pg (`__tests__/pg/delete-one-salon.pg.test.ts`, tylko CI)
 * uruchamia oba pliki na bazie z salonem demo i dwoma salonami. Pliki odświeża
 * `pnpm exec tsx scripts/delete-one-salon-render.ts`.
 */

import { allowedGuardTriggersSql } from "./db-guard-triggers";
import { smsProviderDeletionsInsertSql } from "../src/lib/server/retention/sms-provider-deletions";
import { DEMO_OWNER_USER_ID, DEMO_SALON_ID } from "./seed-demo-constants";

/** Znacznik w stałej id salonu; blok odmawia, dopóki wykonujący go nie podmieni. */
export const SALON_ID_PLACEHOLDER = "<ID_SALONU>";

/** Znacznik w stałej id konta właściciela; blok odmawia, dopóki wykonujący go nie podmieni. */
export const OWNER_ID_PLACEHOLDER = "<ID_KONTA_WLASCICIELA>";

/**
 * Ustawienie-znacznik transakcji pliku (jak `mh.cleanup_tx` w bloku danych testowych): bez
 * `BEGIN` i `SET LOCAL` z pliku blok odmawia, zanim cokolwiek zablokuje albo zmieni.
 */
export const TX_MARKER_SETTING = "mh.delete_salon_tx";

/** Komunikat odmowy bloku uruchomionego poza transakcją pliku (test i runbook go cytują). */
export const TX_MARKER_REFUSAL =
  "[delete-salon] Odmowa: blok uruchomiony poza transakcją pliku (zaznaczony fragment albo tryb autocommit)";

/** Komunikat odmowy dla salonu z subskrypcją u dostawcy płatności (test pg go cytuje). */
export const STRIPE_REFUSAL =
  "[delete-salon] Odmowa: salon ma subskrypcję Stripe; najpierw anulowanie i usunięcie klienta u dostawcy";

/** Kod wyjątku-wartownika, którym wariant próby wycofuje zmiany (klasa spoza standardu). */
export const REHEARSAL_SQLSTATE = "MHP02";

/** Lokalne limity transakcji: Cloud SQL Studio przerywa zapytania po 5 min, blokada nie czeka. */
export const LOCK_TIMEOUT = "5s";
export const STATEMENT_TIMEOUT = "120s";

/** Tabela migracji drizzle-kit: jedyna tabela spoza listy, której blok nie dotyka. */
export const MIGRATIONS_TABLE = "drizzle.__drizzle_migrations";

/** Nazwa salonu zachowanego bez danych (rodzic płatności abonamentu). */
export const RETAINED_SALON_NAME = "Salon usunięty";

/** Tabela tymczasowa z kontami do usunięcia (liczona raz, przed jakąkolwiek zmianą). */
export const USERS_TEMP_TABLE = "pg_temp.delete_salon_users";

export type DeleteSalonVariant = "rehearsal" | "production";

/** Ścieżki plików wygenerowanych względem katalogu repo. */
export const DELETE_SALON_SQL_FILES: Readonly<Record<DeleteSalonVariant, string>> = {
  rehearsal: "infra/db/cleanup/delete-one-salon.rehearsal.sql",
  production: "infra/db/cleanup/delete-one-salon.production.sql",
};

export interface AnonymizeStep {
  /** Warunek SQL na wierszu `t` do anonimizacji (wiersz zostaje w tabeli). */
  where: string;
  /** Lista przypisań `SET` (kolumny bez aliasu, wartości mogą czytać `t`). */
  set: string;
  /** Warunek prawdziwy dla wiersza po anonimizacji (kontrola po zmianie). */
  done: string;
  /** Jedno zdanie: dlaczego wiersz zostaje i co z niego znika. */
  reason: string;
}

export type DeleteSalonScope =
  | { kind: "delete"; where: string }
  | { kind: "anonymize"; anonymize: AnonymizeStep }
  | { kind: "split"; where: string; anonymize: AnonymizeStep }
  | { kind: "keep"; reason: string };

/**
 * Zgoda właściciela na e-maile MyHelper (`owner_marketing_consents`, spec 7.2): usunięcie konta
 * wycofuje zgodę, wiersz zostaje jako dowód. Jedyna anonimizacja bez „kolumna = NULL”; test
 * dopuszcza ją tylko dla tej tabeli i dokładnie tych przypisań. Warunek obejmuje wszystkie zgody
 * usuwanego konta (także już wycofane), bo musi być prawdziwy przed i po zmianie (kontrola
 * liczby i skrótu pozostałych wierszy); `coalesce` zostawia wcześniejszą datę wycofania.
 */
export const CONSENT_REVOKE_TABLE = "owner_marketing_consents";
export const CONSENT_REVOKE_SET = "revoked_at = coalesce(t.revoked_at, now())";
export const CONSENT_REVOKE_DONE = "t.revoked_at IS NOT NULL";

/** Parametr id salonu w każdym warunku (blok wykonuje je przez `EXECUTE … USING`). */
const S = "$1";
const inSalon = `t.salon_id = ${S}`;
const deletedUser = (column: string) => `t.${column} IN (SELECT id FROM ${USERS_TEMP_TABLE})`;
const parentInSalon = (column: string, parent: string) =>
  `EXISTS (SELECT 1 FROM public.${parent} p WHERE p.id = t.${column} AND p.salon_id = ${S})`;
/** Wiersz bez salon_id: do usunięcia, gdy KTÓRYKOLWIEK rodzic z kaskadą należy do salonu. */
const anyParentInSalon = (...parents: Array<[column: string, parentTable: string]>) =>
  parents.map(([column, parent]) => parentInSalon(column, parent)).join(" OR ");

/** Salon ma płatności abonamentu, które zostają (jedyny powód zachowania wiersza salonu). */
const salonHasSubscriptionPayments = "EXISTS (SELECT 1 FROM public.subscription_payments d WHERE d.salon_id = t.id)";
const subscriptionHasPayments = "EXISTS (SELECT 1 FROM public.subscription_payments d WHERE d.subscription_id = t.id)";

const del = (where: string): DeleteSalonScope => ({ kind: "delete", where });

/**
 * Każda tabela schematu z decyzją. Test jednostkowy porównuje klucze z tabelami
 * `src/lib/schema.ts` i wymaga, żeby każda tabela z `salon_id` albo kluczem obcym do tabeli
 * salonu lub konta była usuwana albo stała na liście `RETAINED_TABLES` z uzasadnieniem.
 */
export const DELETE_SALON_SCOPES: Readonly<Record<string, DeleteSalonScope>> = {
  // Wiersze z salon_id: wszystkie wiersze salonu.
  salon_slug_history: del(inSalon),
  clients: del(inSalon),
  // Historia importów listy klientów: bez danych klientów, znika z salonem (E-8).
  client_imports: del(inSalon),
  employees: del(inSalon),
  service_categories: del(inSalon),
  services: del(inSalon),
  appointments: del(inSalon),
  appointment_access_tokens: del(inSalon),
  deposit_status_events: del(inSalon),
  gallery_photos: del(inSalon),
  // Zdjęcia wizyt (0036): wiersze znikają z salonem; obiekty w zasobniku prywatnym usuwa krok 7
  // runbooka (prefiks <id salonu>/), a cykl życia zasobnika (30 dni) jest siatką bezpieczeństwa.
  visit_photos: del(inSalon),
  albums: del(inSalon),
  reviews: del(inSalon),
  notifications: del(inSalon),
  waiting_list: del(inSalon),
  product_categories: del(inSalon),
  products: del(inSalon),
  promotions: del(inSalon),
  promo_codes: del(inSalon),
  loyalty_points: del(inSalon),
  ai_conversations: del(inSalon),
  ai_generated_media: del(inSalon),
  newsletters: del(inSalon),
  marketing_consents: del(inSalon),
  // Rejestr zgód klientów salonu: dowód wobec klientek salonu, znika razem z salonem.
  client_consents: del(inSalon),
  // Ślad wysyłek powiadomień o okienkach (0044): dowód wysyłki salonu, znika razem z salonem.
  slot_offer_sends: del(inSalon),
  // Źródło rejestracji i zdarzenia pomiaru kreatora: bez danych osób, znikają z salonem.
  salon_signup_sources: del(inSalon),
  onboarding_events: del(inSalon),
  // Bony podarunkowe salonu (0030): oferta, sprzedane bony i ich wykorzystania. Zobowiązanie salonu
  // wobec kupujących trwa poza MyHelper; przed usunięciem salon pobiera eksport rejestru (runbook).
  voucher_redemptions: del(inSalon),
  // Ślad audytowy bonu (0031): bez danych kupującej, znika razem z bonem.
  voucher_events: del(inSalon),
  vouchers: del(inSalon),
  voucher_definitions: del(inSalon),
  deposit_payments: del(inSalon),
  scheduled_posts: del(inSalon),
  // Paragony fiskalne: żadna ścieżka aplikacji ich nie zapisuje, a wiersz wymaga wizyty
  // (FK NOT NULL z kaskadą), więc bez wizyty nie da się go zachować. Blok odmawia, gdy salon
  // ma choć jeden paragon (decyzja Ethana i Ryana, runbook), więc ten warunek usuwa zero wierszy.
  fiscal_receipts: del(inSalon),
  // Ulubiony salon: wiersze tego salonu i wszystkie wiersze usuwanych kont.
  favorite_salons: del(`${inSalon} OR ${deletedUser("client_user_id")}`),
  // Wiersze bez salon_id: przez rodzica z kaskadą w tym salonie.
  time_blocks: del(anyParentInSalon(["employee_id", "employees"])),
  work_schedules: del(anyParentInSalon(["employee_id", "employees"])),
  employee_services: del(anyParentInSalon(["employee_id", "employees"], ["service_id", "services"])),
  employee_service_prices: del(
    `${anyParentInSalon(["employee_id", "employees"], ["service_id", "services"])} OR EXISTS (SELECT 1 FROM public.service_variants v JOIN public.services p ON p.id = v.service_id WHERE v.id = t.variant_id AND p.salon_id = ${S})`,
  ),
  employee_commissions: del(anyParentInSalon(["employee_id", "employees"], ["appointment_id", "appointments"])),
  service_variants: del(anyParentInSalon(["service_id", "services"])),
  service_products: del(anyParentInSalon(["service_id", "services"], ["product_id", "products"])),
  appointment_materials: del(anyParentInSalon(["appointment_id", "appointments"], ["product_id", "products"])),
  treatment_history: del(anyParentInSalon(["appointment_id", "appointments"])),
  product_usage: del(anyParentInSalon(["product_id", "products"], ["appointment_id", "appointments"])),
  photo_albums: del(anyParentInSalon(["photo_id", "gallery_photos"], ["album_id", "albums"])),
  // Punkty lojalnościowe: rodzic z kaskadą to konto punktów; wizyta ma SET NULL.
  loyalty_transactions: del(anyParentInSalon(["loyalty_id", "loyalty_points"])),
  // Faktury salonu wobec jego klientek: przechowuje je salon jako wystawca, więc MyHelper
  // oddaje je w kopii (runbook, krok 3) i usuwa razem z resztą danych salonu.
  invoices: del(inSalon),
  salon_subscriptions: {
    kind: "split",
    where: `${inSalon} AND NOT ${subscriptionHasPayments}`,
    anonymize: {
      where: `${inSalon} AND ${subscriptionHasPayments}`,
      set: "status = 'canceled', canceled_at = coalesce(t.canceled_at, now()), scheduled_plan_id = NULL, scheduled_change_at = NULL, pilot_set_by = NULL",
      done: "t.status = 'canceled' AND t.canceled_at IS NOT NULL AND t.scheduled_plan_id IS NULL AND t.scheduled_change_at IS NULL AND t.pilot_set_by IS NULL",
      reason:
        "Subskrypcja z płatnościami jest rodzicem płatności (klucz obcy z kaskadą), więc zostaje jako anulowana, a subskrypcja bez płatności znika. Konto, które włączyło pilotaż, odpina blok jawnie (pilot_set_by = NULL), zamiast zostawiać to kaskadzie SET NULL.",
    },
  },
  salons: {
    kind: "split",
    where: `t.id = ${S} AND NOT ${salonHasSubscriptionPayments}`,
    anonymize: {
      where: `t.id = ${S} AND ${salonHasSubscriptionPayments}`,
      set: `name = '${RETAINED_SALON_NAME}', phone = NULL, email = NULL, address = NULL, industry_type = NULL, settings_json = '{}'::jsonb, owner_id = NULL, slug = NULL, updated_at = now()`,
      done: `t.name = '${RETAINED_SALON_NAME}' AND t.phone IS NULL AND t.email IS NULL AND t.address IS NULL AND t.industry_type IS NULL AND t.settings_json = '{}'::jsonb AND t.owner_id IS NULL AND t.slug IS NULL`,
      reason:
        "Salon z płatnościami abonamentu zostaje jako ich rodzic (klucze obce z kaskadą), bez nazwy, kontaktu, ustawień, właściciela i adresu strony.",
    },
  },
  subscription_payments: {
    kind: "keep",
    reason:
      "Płatność salonu za abonament to rozliczenie MyHelper z salonem, przechowywane do 31 grudnia roku R+6 (R = rok ostatniej płatności), bez danych osób poza identyfikatorem płatności.",
  },
  // Ślady akceptacji regulaminu i umowy powierzenia: bez FK, mają przetrwać salon i konto.
  legal_acceptances: {
    kind: "keep",
    reason:
      "Zapis akceptacji regulaminu i umowy powierzenia MyHelper przechowuje jako administrator przez czas umowy i 3 lata po jej końcu, a schemat celowo nie ma tu kluczy obcych.",
  },
  // Zgoda właściciela na e-maile MyHelper: bez FK, dowód przetrwa salon i konto (spec 7.2).
  // Usunięcie konta ustawia revoked_at; retencja 3 lata od końca roku z datą revoked_at.
  owner_marketing_consents: {
    kind: "anonymize",
    anonymize: {
      where: deletedUser("user_id"),
      set: CONSENT_REVOKE_SET,
      done: CONSENT_REVOKE_DONE,
      reason:
        "Dowód zgody na e-maile MyHelper zostaje, a usunięcie konta wycofuje zgodę (revoked_at), od której liczymy 3 lata od końca roku wycofania.",
    },
  },
  // Konta do usunięcia (ACCOUNT_RULE) i ich wiersze logowania.
  session: del(deletedUser("user_id")),
  account: del(deletedUser("user_id")),
  push_subscriptions: del(deletedUser("user_id")),
  temporary_access: del(`${deletedUser("user_id")} OR ${deletedUser("granted_by")}`),
  // Weryfikacja e-maila (identyfikator = adres, bez względu na wielkość liter) i reset hasła
  // (wartość = id konta).
  verification: del(
    `lower(t.identifier) IN (SELECT lower(email) FROM ${USERS_TEMP_TABLE}) OR t.value IN (SELECT id FROM ${USERS_TEMP_TABLE})`,
  ),
  user: del(deletedUser("id")),
  // Tabele wspólne bez salon_id i user_id.
  subscription_plans: {
    kind: "keep",
    reason: "Katalog planów Basic i Pro jest wspólny dla wszystkich salonów.",
  },
  auth_rate_limit: {
    kind: "keep",
    reason: "Liczniki prób logowania mają tylko klucze HMAC bez adresów i wygasają same.",
  },
  // Kolejka usunięć u dostawcy SMS: blok najpierw dopisuje do niej SMS-y salonu
  // (SMS_QUEUE_INSERT), a potem jej nie zmienia; bez FK, przeżywa usunięcie salonu.
  sms_provider_deletions: {
    kind: "keep",
    reason:
      "Identyfikatory SMS-ów salonu wysłanych przez dostawcę muszą przetrwać usunięcie salonu, dopóki dostawca nie potwierdzi usunięcia swojej kopii (prośba raz w miesiącu), bez numeru i treści.",
  },
  // Ślad zdjęć wizyt i zgód (migracja 0041): bez FK, przeżywa usunięcie salonu; wyzwalacz
  // odrzuca usunięcie wiersza młodszego niż 365 dni także w tym bloku.
  visit_photo_audit_events: {
    kind: "keep",
    reason:
      "Ślad zdjęć wizyt i zgód (kto, kiedy, numer wersji oświadczenia; bez danych wprost identyfikujących klientkę; skrót HMAC adresu odbiorcy to dane pseudonimizowane) przechowujemy 365 dni bez możliwości skrócenia, także po usunięciu salonu; starsze wpisy usuwa cron retencji.",
  },
};

/**
 * Dopisanie SMS-ów salonu do kolejki usunięć u dostawcy (`$1` = id salonu). Blok wykonuje je
 * po blokadzie tabel i PRZED liczeniem stanu „przed”, więc kolejka (tabela `keep`) ma po
 * usunięciu tę samą liczbę i skrót co przed nim, a identyfikator jest w niej, zanim
 * `notifications` straci wiersz.
 */
export const SMS_QUEUE_INSERT = smsProviderDeletionsInsertSql("n.salon_id = $1", "salon_deleted");

/**
 * Tabele z danymi salonu, z których blok nie usuwa wszystkiego (wiersze zostają w całości
 * albo po anonimizacji). Test jednostkowy wymaga, żeby każda tabela salonu lub konta, która
 * nie jest w całości usuwana, stała na tej liście.
 */
export const RETAINED_TABLES: readonly string[] = [
  "salon_subscriptions",
  "salons",
  "subscription_payments",
  "legal_acceptances",
  "owner_marketing_consents",
  "sms_provider_deletions",
  "visit_photo_audit_events",
];

/**
 * Reguła wyboru kont do usunięcia: SQL wstawiający do tabeli tymczasowej, wykonywany raz,
 * przed zmianami. `$1` = id salonu, `$2` = id konta właściciela, `$3` = id konta demo.
 */
export const ACCOUNT_RULE = [
  `INSERT INTO ${USERS_TEMP_TABLE} (id, email)`,
  'SELECT u.id, u.email FROM public."user" u',
  " WHERE u.id IS DISTINCT FROM $3",
  "   AND (u.id = $2 OR u.id IN (SELECT e.user_id FROM public.employees e WHERE e.salon_id = $1))",
  "   AND NOT EXISTS (SELECT 1 FROM public.salons s WHERE s.owner_id = u.id AND s.id <> $1)",
  "   AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = u.id AND e.salon_id <> $1)",
  "   AND NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.booked_by_user_id = u.id AND a.salon_id <> $1)",
  "   AND NOT EXISTS (SELECT 1 FROM public.waiting_list w WHERE w.created_by_user_id = u.id AND w.salon_id <> $1)",
  "   AND NOT EXISTS (SELECT 1 FROM public.favorite_salons f WHERE f.client_user_id = u.id AND f.salon_id <> $1)",
  "   AND NOT EXISTS (SELECT 1 FROM public.legal_acceptances l WHERE l.user_id = u.id AND l.salon_id <> $1)",
  "   AND NOT EXISTS (SELECT 1 FROM public.salon_subscriptions ps WHERE ps.pilot_set_by = u.id AND ps.salon_id <> $1)",
].join("\n");

/**
 * Kolejność: tabela podrzędna przed tabelą, na którą wskazuje (test sprawdza każdy klucz obcy
 * schematu). Blok najpierw anonimizuje, potem usuwa, więc kaskada z usuwanego rodzica nie
 * trafia w zachowany wiersz, który już stracił powiązanie. Tabele `keep` na końcu.
 */
export const DELETE_SALON_ORDER: readonly string[] = [
  "photo_albums",
  "loyalty_transactions",
  "employee_commissions",
  "employee_service_prices",
  "employee_services",
  "service_products",
  "appointment_materials",
  "product_usage",
  "treatment_history",
  // Bony (0030): wykorzystanie → bon → definicja, przed wizytami i usługami, na które wskazują.
  "voucher_redemptions",
  "voucher_events",
  "vouchers",
  "voucher_definitions",
  "appointment_access_tokens",
  "deposit_status_events",
  "deposit_payments",
  "fiscal_receipts",
  "invoices",
  "reviews",
  "waiting_list",
  "time_blocks",
  "work_schedules",
  "salon_subscriptions",
  "marketing_consents",
  // Ślad wysyłek o okienkach (0044): przed kartami klientów, na które wskazuje.
  "slot_offer_sends",
  "client_consents",
  "salon_signup_sources",
  "onboarding_events",
  "loyalty_points",
  "notifications",
  "ai_conversations",
  "promo_codes",
  "promotions",
  // gallery_photos.visit_photo_id → visit_photos → wizyty, karty, pracownicy, usługi (0036).
  "gallery_photos",
  "visit_photos",
  "appointments",
  "albums",
  "service_variants",
  "services",
  "service_categories",
  "products",
  "product_categories",
  "clients",
  // clients.import_id wskazuje na client_imports: karta (podrzędna) przed paczką.
  "client_imports",
  "employees",
  "ai_generated_media",
  "newsletters",
  "scheduled_posts",
  "salon_slug_history",
  "favorite_salons",
  "salons",
  // Zgody usuwanych kont: wycofanie (UPDATE), bez kluczy obcych, przed usunięciem kont.
  "owner_marketing_consents",
  "session",
  "account",
  "temporary_access",
  "push_subscriptions",
  "verification",
  "user",
  "subscription_payments",
  "legal_acceptances",
  "sms_provider_deletions",
  "visit_photo_audit_events",
  "subscription_plans",
  "auth_rate_limit",
];

const VARIANT_LABEL: Readonly<Record<DeleteSalonVariant, string>> = {
  rehearsal: "PRÓBA",
  production: "PRODUKCJA",
};

const VARIANT_HEADER: Readonly<Record<DeleteSalonVariant, string[]>> = {
  rehearsal: [
    "-- WARIANT: PRÓBA. Kończy się ROLLBACK i niczego nie zmienia (także uruchomiony bez BEGIN).",
    "-- Miejsce: klon PITR. Na produkcji uruchamiamy plik delete-one-salon.production.sql.",
  ],
  production: [
    "-- WARIANT: PRODUKCJA. Kończy się COMMIT: dane salonu znikają NA STAŁE.",
    "-- Warunki przed uruchomieniem: potwierdzenie z adresu konta, kopia faktur i danych wysłana (albo pisemna rezygnacja)",
    "-- i zielona próba na klonie z tymi samymi id. Bez nich nie uruchamiaj.",
  ],
};

/** Kolumny planu: [warunek usunięcia, warunek anonimizacji, przypisania SET, warunek po]. */
export function planColumns(scope: DeleteSalonScope): [string, string, string, string] {
  switch (scope.kind) {
    case "delete":
      return [scope.where, "false", "", "true"];
    case "anonymize":
      return ["false", scope.anonymize.where, scope.anonymize.set, scope.anonymize.done];
    case "split":
      return [scope.where, scope.anonymize.where, scope.anonymize.set, scope.anonymize.done];
    case "keep":
      return ["false", "false", "", "true"];
  }
}

/** Wiersz tablicy planu: `['tabela', $w$usuń$w$, $w$anonimizuj$w$, $w$set$w$, $w$po$w$]`. */
function planRow(table: string): string {
  const scope = DELETE_SALON_SCOPES[table];
  if (!scope) throw new Error(`[delete-one-salon] Tabela bez decyzji w DELETE_SALON_SCOPES: ${table}`);
  const columns = planColumns(scope);
  if (columns.some((column) => column.includes("$w$"))) {
    throw new Error(`[delete-one-salon] Warunek tabeli ${table} zawiera znacznik $w$`);
  }
  return `    ['${table}', ${columns.map((column) => "$w$" + column + "$w$").join(", ")}]`;
}

/** Tekst bloku SQL dla wariantu. Wynik jest deterministyczny (test porównuje go z plikiem). */
export function renderDeleteSalonSql(variant: DeleteSalonVariant): string {
  const missing = Object.keys(DELETE_SALON_SCOPES).filter((table) => !DELETE_SALON_ORDER.includes(table));
  if (missing.length > 0 || DELETE_SALON_ORDER.length !== Object.keys(DELETE_SALON_SCOPES).length) {
    throw new Error(`[delete-one-salon] DELETE_SALON_ORDER nie odpowiada DELETE_SALON_SCOPES (${missing.join(", ")})`);
  }
  const label = VARIANT_LABEL[variant];
  const ending =
    variant === "rehearsal"
      ? "ROLLBACK;  -- PRÓBA: zawsze ROLLBACK. Nie zmieniaj na COMMIT, na produkcję jest osobny plik."
      : "COMMIT;";
  const plan = DELETE_SALON_ORDER.map(planRow).join(",\n");
  const accountRule = ACCOUNT_RULE.split("\n")
    .map((line) => "    " + line)
    .join("\n");

  return `${VARIANT_HEADER[variant].join("\n")}
--
-- Usunięcie jednego salonu na jego prośbę (regulamin pkt 6.4 i 6.6).
-- Runbook: docs/runbook-usuniecie-jednego-salonu.md. Plik wygenerowany przez
-- scripts/delete-one-salon-render.ts ze scripts/delete-one-salon-sql.ts; nie edytuj w repo.
--
-- PRZED URUCHOMIENIEM wpisz w edytorze Studio dwie stałe w bloku niżej: salon_input (id salonu)
-- i owner_input (id konta właściciela), obie z odczytu weryfikacji z runbooka. Pliku
-- z wpisanymi id nie zapisuj w repo. Bez podmiany znaczników blok odmawia.
--
-- Uruchamiaj CAŁY plik naraz (w Cloud SQL Studio „Run”, bez zaznaczania fragmentu),
-- jako właściciel tabel (myhelper_svc). Wynik: dwie tabele z liczbami
-- (delete_salon_summary i delete_salon_report), bez wierszy z bazy. Każda rozbieżność
-- kończy blok błędem „[delete-salon] …” i niczego nie zmienia.
-- Id salonu demo i konta demo to stałe z repo (src/lib/demo-salon.ts,
-- scripts/seed-demo-constants.ts): blok odmawia ich usunięcia.

BEGIN;
SET LOCAL ${TX_MARKER_SETTING} = 'on';
SET LOCAL lock_timeout = '${LOCK_TIMEOUT}';
SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}';
SET LOCAL row_security = off;

DO $delete_salon$
DECLARE
  rehearsal constant boolean := ${variant === "rehearsal" ? "true" : "false"};
  -- Czas bloku do rejestru usunięć (próg przeglądu skali w runbooku).
  started constant timestamptz := clock_timestamp();
  variant_label constant text := '${label}';
  -- Wpisz id z odczytu weryfikacji (runbook, krok 2). Tylko te dwie linie się zmieniają.
  salon_input constant text := '${SALON_ID_PLACEHOLDER}';
  owner_input constant text := '${OWNER_ID_PLACEHOLDER}';
  demo_salon constant uuid := '${DEMO_SALON_ID}';
  demo_user constant text := '${DEMO_OWNER_USER_ID}';
  -- Kolejność: tabela podrzędna przed tabelą, na którą wskazuje. Kolumny: tabela, warunek
  -- usunięcia, warunek anonimizacji, przypisania SET, warunek po anonimizacji (alias t,
  -- $1 = id salonu). false = brak tej akcji; wiersze poza obiema akcjami muszą zostać bez zmian.
  plan constant text[][] := ARRAY[
${plan}
  ];
  n_tables constant int := array_length(plan, 1);
  tables text[] := ARRAY[]::text[];
  target_salon uuid;
  bad text;
  i int;
  n bigint;
  h text;
  to_delete bigint[] := ARRAY[]::bigint[];
  to_anonymize bigint[] := ARRAY[]::bigint[];
  target_h_before text[] := ARRAY[]::text[];
  other_n_before bigint[] := ARRAY[]::bigint[];
  other_h_before text[] := ARRAY[]::text[];
  deleted bigint[] := ARRAY[]::bigint[];
  anonymized bigint[] := ARRAY[]::bigint[];
  other_n_after bigint[] := ARRAY[]::bigint[];
  candidates bigint;
  users_to_delete bigint;
  c_salon_rows bigint;
  c_salon_with_data bigint;
  c_appointments bigint;
  c_clients bigint;
  c_employees bigint;
  c_slugs bigint;
  c_users bigint;
  c_demo_salon bigint;
  c_invoices bigint;
  c_subscription_payments bigint;
  sms_queued bigint;
BEGIN
  -- 0. Tylko w transakcji pliku (BEGIN i SET LOCAL wyżej); inaczej odmowa przed czymkolwiek.
  IF current_setting('${TX_MARKER_SETTING}', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '${TX_MARKER_REFUSAL}';
  END IF;

  -- 1. Wpisane id: format i zakaz salonu demo (przed jakimkolwiek odczytem danych).
  IF salon_input !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon_input to nie id salonu (wpisz uuid z odczytu weryfikacji)';
  END IF;
  IF owner_input = '' OR owner_input ~ '[<>[:space:]]' THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: owner_input to nie id konta (wpisz id właściciela z odczytu weryfikacji)';
  END IF;
  target_salon := salon_input::uuid;
  IF target_salon = demo_salon OR owner_input = demo_user THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon demo i konto demo nie są usuwane tym blokiem';
  END IF;

  FOR i IN 1..n_tables LOOP
    tables := tables || plan[i][1];
  END LOOP;

  -- 2. Rola, inwentarz, wyzwalacze.
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relname = ANY (tables)
     AND pg_get_userbyid(c.relowner) <> current_user;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: rola połączenia nie jest właścicielem tabel: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname, ', ' ORDER BY ns.nspname, c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p')
     AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
     -- pg_toast% obejmuje też pg_toast_temp_N; tabele tymczasowe sesji (pg_temp_N) to nie inwentarz.
     AND ns.nspname NOT LIKE 'pg_toast%'
     AND ns.nspname NOT LIKE 'pg\\_temp\\_%'
     AND ns.nspname || '.' || c.relname <> '${MIGRATIONS_TABLE}'
     AND NOT (ns.nspname = 'public' AND c.relname = ANY (tables));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: tabele spoza listy bloku: %', bad;
  END IF;

  SELECT string_agg(t, ', ' ORDER BY t) INTO bad
    FROM unnest(tables) AS t
   WHERE to_regclass(format('public.%I', t)) IS NULL;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: brak tabel z listy bloku: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname || '.' || tg.tgname, ', ' ORDER BY ns.nspname, c.relname, tg.tgname) INTO bad
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE NOT tg.tgisinternal
     AND ${allowedGuardTriggersSql()};
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: wyzwalacze użytkownika: %', bad;
  END IF;

  -- 3. Blokada zapisu wszystkich tabel z listy do końca transakcji (odczyty aplikacji działają).
  EXECUTE (SELECT 'LOCK TABLE ' || string_agg(format('public.%I', t), ', ') || ' IN SHARE MODE' FROM unnest(tables) AS t);

  -- 4. Salon: dokładnie jeden wiersz o tym id i z tym właścicielem; brak paragonów fiskalnych
  --    i subskrypcji u dostawcy płatności.
  SELECT count(*) INTO n FROM public.salons WHERE id = target_salon AND owner_id = owner_input;
  IF n <> 1 THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon o tym id nie istnieje albo nie należy do tego konta (wierszy: %)', n;
  END IF;
  SELECT count(*) INTO n FROM public.fiscal_receipts WHERE salon_id = target_salon;
  IF n <> 0 THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon ma paragony fiskalne (%); ich eksport i usunięcie wprowadzi dopiero funkcja paragonów', n;
  END IF;
  -- Subskrypcja Stripe: dostawca dalej pobierałby opłaty, a identyfikator klienta prowadzi
  -- do danych osobowych u dostawcy. Najpierw anulowanie i usunięcie klienta w Stripe.
  SELECT count(*) INTO n FROM public.salon_subscriptions
   WHERE salon_id = target_salon AND (stripe_subscription_id IS NOT NULL OR stripe_customer_id IS NOT NULL);
  IF n <> 0 THEN
    RAISE EXCEPTION '${STRIPE_REFUSAL}';
  END IF;

  -- 5. Konta do usunięcia (reguła z runbooka), liczone raz, przed jakąkolwiek zmianą.
  CREATE TEMP TABLE delete_salon_users (id text PRIMARY KEY, email text NOT NULL) ON COMMIT DROP;
  EXECUTE $rule$
${accountRule}
  $rule$ USING target_salon, owner_input, demo_user;
  GET DIAGNOSTICS users_to_delete = ROW_COUNT;
  SELECT count(*) INTO candidates FROM public."user" u
   WHERE u.id = owner_input OR u.id IN (SELECT e.user_id FROM public.employees e WHERE e.salon_id = target_salon);

  -- 5a. Kolejka usunięć u dostawcy SMS: identyfikatory SMS-ów salonu, zanim znikną
  --     z notifications (przed stanem „przed”, więc kolejka liczy się jak tabela bez zmian).
  EXECUTE $sms$
${SMS_QUEUE_INSERT.split("\n").map((line) => "    " + line).join("\n")}
  $sms$ USING target_salon;
  GET DIAGNOSTICS sms_queued = ROW_COUNT;

  -- 6. Stan przed: liczby do usunięcia i do anonimizacji, skrót wierszy salonu, liczba i skrót
  --    wszystkich pozostałych wierszy (inne salony, inne konta, tabele wspólne).
  FOR i IN 1..n_tables LOOP
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n USING target_salon;
    to_delete := to_delete || n;
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][3]) INTO n USING target_salon;
    to_anonymize := to_anonymize || n;
    EXECUTE format(
      'SELECT coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE (%s) OR (%s)',
      ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO h USING target_salon;
    target_h_before := target_h_before || h;
    EXECUTE format(
      'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE ((%s) OR (%s)) IS NOT TRUE',
      ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO n, h USING target_salon;
    other_n_before := other_n_before || n;
    other_h_before := other_h_before || h;
  END LOOP;

  -- 7. Anonimizacja, usunięcie i kontrole. W próbie podtransakcja kończy się
  --    wyjątkiem-wartownikiem, który wycofuje zmiany; liczby zostają w zmiennych.
  BEGIN
    FOR i IN 1..n_tables LOOP
      IF plan[i][3] = 'false' THEN
        anonymized := anonymized || 0::bigint;
        CONTINUE;
      END IF;
      EXECUTE format('UPDATE public.%I AS t SET %s WHERE %s', plan[i][1], plan[i][4], plan[i][3]) USING target_salon;
      GET DIAGNOSTICS n = ROW_COUNT;
      anonymized := anonymized || n;
    END LOOP;

    FOR i IN 1..n_tables LOOP
      IF plan[i][2] = 'false' THEN
        deleted := deleted || 0::bigint;
        CONTINUE;
      END IF;
      EXECUTE format('DELETE FROM public.%I AS t WHERE %s', plan[i][1], plan[i][2]) USING target_salon;
      GET DIAGNOSTICS n = ROW_COUNT;
      deleted := deleted || n;
    END LOOP;

    FOR i IN 1..n_tables LOOP
      IF deleted[i] <> to_delete[i] OR anonymized[i] <> to_anonymize[i] THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: usunięto % z %, zanonimizowano % z % (kaskada albo zmiana w trakcie)',
          plan[i][1], deleted[i], to_delete[i], anonymized[i], to_anonymize[i];
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n USING target_salon;
      IF n <> 0 THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: po usunięciu zostało % wierszy do usunięcia', plan[i][1], n;
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][3]) INTO n USING target_salon;
      IF n <> to_anonymize[i] THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: zostało % zanonimizowanych wierszy, oczekiwano %', plan[i][1], n, to_anonymize[i];
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE (%s) AND (%s) IS NOT TRUE', plan[i][1], plan[i][3], plan[i][5])
        INTO n USING target_salon;
      IF n <> 0 THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: % wierszy bez pełnej anonimizacji', plan[i][1], n;
      END IF;
      EXECUTE format(
        'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE ((%s) OR (%s)) IS NOT TRUE',
        ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO n, h USING target_salon;
      IF n <> other_n_before[i] OR h <> other_h_before[i] THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: wiersze innych salonów i kont zmieniły się (przed %, po %)',
          plan[i][1], other_n_before[i], n;
      END IF;
      other_n_after := other_n_after || n;
    END LOOP;

    -- Odczyt kontrolny w tej samej transakcji: po salonie zostają tylko płatności abonamentu.
    SELECT count(*) INTO c_salon_rows FROM public.salons WHERE id = target_salon;
    SELECT count(*) INTO c_salon_with_data FROM public.salons
     WHERE id = target_salon AND (owner_id IS NOT NULL OR slug IS NOT NULL OR name <> '${RETAINED_SALON_NAME}');
    SELECT count(*) INTO c_appointments FROM public.appointments WHERE salon_id = target_salon;
    SELECT count(*) INTO c_clients FROM public.clients WHERE salon_id = target_salon;
    SELECT count(*) INTO c_employees FROM public.employees WHERE salon_id = target_salon;
    SELECT count(*) INTO c_slugs FROM public.salon_slug_history WHERE salon_id = target_salon;
    SELECT count(*) INTO c_users FROM public."user" WHERE id IN (SELECT id FROM pg_temp.delete_salon_users);
    SELECT count(*) INTO c_demo_salon FROM public.salons WHERE id = demo_salon AND owner_id = demo_user;
    SELECT count(*) INTO c_invoices FROM public.invoices WHERE salon_id = target_salon;
    SELECT count(*) INTO c_subscription_payments FROM public.subscription_payments WHERE salon_id = target_salon;
    IF c_salon_with_data <> 0 OR c_appointments <> 0 OR c_clients <> 0 OR c_employees <> 0 OR c_slugs <> 0
       OR c_users <> 0 OR c_invoices <> 0
       OR c_salon_rows <> (CASE WHEN c_subscription_payments > 0 THEN 1 ELSE 0 END) THEN
      RAISE EXCEPTION '[delete-salon] Rozbieżność: odczyt po salon=% salon_z_danymi=% wizyty=% klienci=% pracownicy=% adresy=% konta=% faktury=%',
        c_salon_rows, c_salon_with_data, c_appointments, c_clients, c_employees, c_slugs, c_users, c_invoices;
    END IF;

    IF rehearsal THEN
      RAISE EXCEPTION USING ERRCODE = '${REHEARSAL_SQLSTATE}', MESSAGE = '[delete-salon] próba: wycofanie zmian';
    END IF;
  EXCEPTION WHEN SQLSTATE '${REHEARSAL_SQLSTATE}' THEN
    -- Tylko wartownik próby; każdy inny błąd przerywa cały blok.
    NULL;
  END;

  -- 8. Próba: dowód, że wycofanie zadziałało (wiersze salonu i kont jak przed blokiem).
  IF rehearsal THEN
    FOR i IN 1..n_tables LOOP
      EXECUTE format(
        'SELECT coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE (%s) OR (%s)',
        ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO h USING target_salon;
      IF h <> target_h_before[i] THEN
        RAISE EXCEPTION '[delete-salon] Próba nie wycofała zmian: %', plan[i][1];
      END IF;
    END LOOP;
  END IF;

  -- 9. Wynik: tylko liczby i nazwy tabel (bez id, nazw i adresów).
  CREATE TEMP TABLE delete_salon_summary (
    wariant text, konta_kandydaci bigint, konta_do_usuniecia bigint, konta_zachowane bigint,
    usuniete_razem bigint, zanonimizowane_razem bigint, salon_zachowany_bez_danych bigint,
    zachowane_platnosci_subskrypcji bigint,
    po_wizyty bigint, po_klienci bigint, po_pracownicy bigint, po_adresy bigint, po_konta bigint, po_faktury bigint,
    po_salon_demo bigint, tabele bigint, czas_bloku_s numeric, kolejka_sms_dostawcy bigint
  ) ON COMMIT DROP;
  CREATE TEMP TABLE delete_salon_report (
    lp int, tabela text, do_usuniecia bigint, usuniete bigint, do_anonimizacji bigint, zanonimizowane bigint,
    inne_przed bigint, inne_po bigint
  ) ON COMMIT DROP;
  FOR i IN 1..n_tables LOOP
    INSERT INTO delete_salon_report VALUES (
      i, plan[i][1], to_delete[i], deleted[i], to_anonymize[i], anonymized[i], other_n_before[i], other_n_after[i]);
  END LOOP;
  INSERT INTO delete_salon_summary VALUES (
    variant_label, candidates, users_to_delete, candidates - users_to_delete,
    (SELECT sum(x) FROM unnest(deleted) AS x), (SELECT sum(x) FROM unnest(anonymized) AS x), c_salon_rows,
    c_subscription_payments,
    c_appointments, c_clients, c_employees, c_slugs, c_users, c_invoices, c_demo_salon, n_tables,
    round(extract(epoch FROM clock_timestamp() - started)::numeric, 1), sms_queued
  );
END
$delete_salon$;

SELECT * FROM delete_salon_summary;
SELECT * FROM delete_salon_report ORDER BY lp;

${ending}
`;
}
