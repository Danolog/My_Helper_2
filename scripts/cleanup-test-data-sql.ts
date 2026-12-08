/**
 * Blok usunięcia danych testowych z bazy produkcyjnej: jedno źródło dwóch plików SQL
 * w `infra/db/cleanup/` (runbook: docs/runbook-usuniecie-danych-testowych.md).
 *
 * Na produkcji nie było prawdziwego salonu, więc kryterium jest jedno: usuwamy wszystko
 * poza salonem demo (`DEMO_SALON_ID`) i kontem demo (`DEMO_OWNER_USER_ID`). Blok nie
 * wybiera kont po adresach e-mail ani po nazwach.
 *
 * Dwa warianty z tego samego tekstu, różnią się tylko stałą `rehearsal` w bloku i ostatnią
 * instrukcją:
 * - `delete-test-data.rehearsal.sql` (próba na klonie PITR): usuwa w podtransakcji, liczy,
 *   sprawdza i wycofuje podtransakcję wyjątkiem-wartownikiem; kończy się `ROLLBACK`.
 * - `delete-test-data.production.sql` (na produkcji): te same kontrole, na końcu `COMMIT`.
 *
 * Kontrole w bloku (każda rozbieżność = `RAISE EXCEPTION`, czyli ROLLBACK całości):
 * - blok działa tylko w transakcji pliku: `SET LOCAL mh.cleanup_tx = 'on'` stoi po `BEGIN`,
 *   a `DO` bez tego ustawienia odmawia. Sam blok `DO` (zaznaczony fragment) albo plik wykonany
 *   instrukcja po instrukcji w trybie autocommit nie usunie więc niczego bez raportu i bez
 *   limitów czasu (`SET LOCAL` poza transakcją daje tylko ostrzeżenie i niczego nie ustawia);
 * - rola połączenia jest właścicielem każdej tabeli z listy, a `row_security = off` zamienia
 *   ewentualne filtrowanie RLS w błąd (okrojony widok bazy dałby fałszywe zera);
 * - inwentarz bazy: tabele w schematach niesystemowych to dokładnie tabele z `CLEANUP_SCOPES`
 *   (w `public`) i tabela migracji drizzle-kit; brak wyzwalaczy użytkownika (kaskada albo
 *   wyzwalacz nie zmieni tabeli spoza kontroli) poza strażnikami z `db-guard-triggers.ts`,
 *   które tylko odrzucają zmianę;
 * - przed: salon demo jest dokładnie jeden i należy do konta demo, konto demo istnieje,
 *   salonów poza demo jest najwyżej `MAX_NON_DEMO_SALONS`, kont poza kontem demo najwyżej
 *   `MAX_USERS_OUTSIDE_DEMO`;
 * - po: w każdej tabeli zero wierszy do usunięcia, liczba usuniętych = liczba „do usunięcia”
 *   sprzed bloku, a wiersze, które zostają (demo i tabele wyłączone), mają tę samą liczbę
 *   i ten sam skrót treści co przed; odczyt kontrolny z procedury 1a daje zera i salon demo = 1.
 *
 * Wynik to tylko liczby i nazwy tabel (dwa SELECT-y z tabel tymczasowych), bez wierszy z bazy.
 *
 * Moduł bez efektów ubocznych: test jednostkowy porównuje pliki SQL z `renderCleanupSql`
 * i listę z `src/lib/schema.ts`, a test pg (`__tests__/pg/cleanup-test-data.pg.test.ts`)
 * uruchamia oba pliki na bazie z salonem demo i dwoma salonami testowymi.
 * Pliki odświeża `pnpm exec tsx scripts/cleanup-test-data-render.ts`.
 */

import { allowedGuardTriggersSql } from "./db-guard-triggers";
import { smsProviderDeletionsInsertSql } from "../src/lib/server/retention/sms-provider-deletions";
import { DEMO_OWNER_USER_ID, DEMO_OWNER_VERIFICATION_ID, DEMO_SALON_ID } from "./seed-demo-constants";

/**
 * Najwięcej salonów poza demo, przy których blok jeszcze działa. Stan produkcji przed
 * usunięciem (odczyt po seedzie demo, 03.12): dwa salony testowe. Blok zaprojektowany na
 * „zero prawdziwych salonów” nie może zadziałać po pierwszym zaproszeniu: wtedy salonów
 * przybywa i blok odmawia zamiast usunąć prawdziwy salon. Podniesienie limitu = zmiana
 * w kodzie z pełną recenzją.
 */
export const MAX_NON_DEMO_SALONS = 2;

/**
 * Najwięcej kont poza kontem demo, przy których blok jeszcze działa. Rejestracja konta jest
 * otwarta (bramka bety blokuje tylko założenie salonu), więc obca osoba może dopisać konto
 * bez salonu, a limit salonów go nie zatrzyma. Liczby kont na produkcji nie odczytywaliśmy;
 * szacunek: dwa salony testowe, każdy z kontem właściciela i najwyżej kilkoma kontami
 * personelu lub klientów portalu, plus konto administratora, razem mniej niż 10. Więcej kont
 * oznacza rejestracje spoza zespołu, więc blok odmawia zamiast usunąć prawdziwe konta.
 * Dokładną liczbę pokazuje próba na klonie (`konta_poza_demo_przed`), a runbook porównuje ją
 * z odczytem tuż przed blokiem. Podniesienie limitu = zmiana w kodzie z pełną recenzją.
 */
export const MAX_USERS_OUTSIDE_DEMO = 10;

/** Tabela migracji drizzle-kit: jedyna tabela spoza listy, której blok nie dotyka. */
export const MIGRATIONS_TABLE = "drizzle.__drizzle_migrations";

/**
 * Ustawienie-znacznik transakcji pliku. Plik ustawia je przez `SET LOCAL` zaraz po `BEGIN`,
 * a blok `DO` odmawia, gdy nie ma wartości `on`. Poza jawną transakcją `SET LOCAL` nic nie
 * ustawia, więc blok uruchomiony bez `BEGIN` (zaznaczony fragment, autocommit) odmawia, zanim
 * cokolwiek zablokuje albo usunie. Prefiks `mh.` nie należy do żadnego rozszerzenia.
 */
export const TX_MARKER_SETTING = "mh.cleanup_tx";

/** Komunikat odmowy bloku uruchomionego poza transakcją pliku (test i runbook go cytują). */
export const TX_MARKER_REFUSAL =
  "[cleanup] Odmowa: blok uruchomiony poza transakcją pliku (zaznaczony fragment albo tryb autocommit)";

/** Kod wyjątku-wartownika, którym wariant próby wycofuje usunięcie (klasa spoza standardu). */
export const REHEARSAL_SQLSTATE = "MHP01";

/** Lokalne limity transakcji: Cloud SQL Studio przerywa zapytania po 5 min, blokada nie czeka. */
export const LOCK_TIMEOUT = "5s";
export const STATEMENT_TIMEOUT = "120s";

export type CleanupVariant = "rehearsal" | "production";

/** Ścieżki plików wygenerowanych względem katalogu repo. */
export const CLEANUP_SQL_FILES: Readonly<Record<CleanupVariant, string>> = {
  rehearsal: "infra/db/cleanup/delete-test-data.rehearsal.sql",
  production: "infra/db/cleanup/delete-test-data.production.sql",
};

export type CleanupScope =
  /** `where`: warunek SQL na wierszu `t`, prawdziwy dla wiersza do usunięcia. */
  | { kind: "delete"; where: string }
  /** Tabela wyłączona z usuwania: blok tylko sprawdza, że jej zawartość się nie zmieniła. */
  | { kind: "keep"; reason: string };

const demoSalon = `'${DEMO_SALON_ID}'::uuid`;
const demoUser = `'${DEMO_OWNER_USER_ID}'::text`;
const notDemoSalon = `t.salon_id IS DISTINCT FROM ${demoSalon}`;
const notDemoUser = (column: string) => `t.${column} IS DISTINCT FROM ${demoUser}`;

/**
 * Wiersz bez `salon_id` zostaje tylko wtedy, gdy ma co najmniej jednego rodzica, a KAŻDY
 * niepusty rodzic jest w salonie demo (ta sama definicja co odcisk seeda demo,
 * `DEMO_ISOLATION_SCOPES` w scripts/seed-demo-prod-guard.ts). Wiersz łączący demo z salonem
 * testowym jest więc do usunięcia razem z salonem testowym.
 */
function notAllParentsDemo(...parents: Array<[column: string, parentTable: string]>): string {
  const anyParent = parents.map(([column]) => `t.${column} IS NOT NULL`).join(" OR ");
  const eachParentDemo = parents
    .map(
      ([column, parent]) =>
        `(t.${column} IS NULL OR EXISTS (SELECT 1 FROM public.${parent} p WHERE p.id = t.${column} AND p.salon_id = ${demoSalon}))`,
    )
    .join(" AND ");
  return `NOT ((${anyParent}) AND ${eachParentDemo})`;
}

const del = (where: string): CleanupScope => ({ kind: "delete", where });

/**
 * Każda tabela schematu z decyzją: usunąć (warunek) albo zostawić (uzasadnienie).
 * Test jednostkowy porównuje klucze z tabelami `src/lib/schema.ts`, więc nowa tabela bez
 * decyzji tutaj = czerwony test, a blok na bazie z nową tabelą odmówi (inwentarz).
 */
export const CLEANUP_SCOPES: Readonly<Record<string, CleanupScope>> = {
  // Salon i wiersze z salon_id: wszystko poza salonem demo (także rezerwacje gości).
  salons: del(`t.id IS DISTINCT FROM ${demoSalon}`),
  salon_slug_history: del(notDemoSalon),
  clients: del(notDemoSalon),
  client_imports: del(notDemoSalon),
  voucher_redemptions: del(notDemoSalon),
  voucher_events: del(notDemoSalon),
  vouchers: del(notDemoSalon),
  voucher_definitions: del(notDemoSalon),
  employees: del(notDemoSalon),
  service_categories: del(notDemoSalon),
  services: del(notDemoSalon),
  appointments: del(notDemoSalon),
  appointment_access_tokens: del(notDemoSalon),
  deposit_status_events: del(notDemoSalon),
  // Akceptacje to dane kont testowych, a nie dowód wobec prawdziwego klienta (procedura 1a).
  legal_acceptances: del(`${notDemoSalon} OR ${notDemoUser("user_id")}`),
  gallery_photos: del(notDemoSalon),
  visit_photos: del(notDemoSalon),
  albums: del(notDemoSalon),
  reviews: del(notDemoSalon),
  notifications: del(notDemoSalon),
  waiting_list: del(notDemoSalon),
  product_categories: del(notDemoSalon),
  products: del(notDemoSalon),
  promotions: del(notDemoSalon),
  promo_codes: del(notDemoSalon),
  loyalty_points: del(notDemoSalon),
  invoices: del(notDemoSalon),
  ai_conversations: del(notDemoSalon),
  ai_generated_media: del(notDemoSalon),
  newsletters: del(notDemoSalon),
  marketing_consents: del(notDemoSalon),
  client_consents: del(notDemoSalon),
  slot_offer_sends: del(notDemoSalon),
  salon_signup_sources: del(notDemoSalon),
  onboarding_events: del(notDemoSalon),
  // Zgoda konta testowego na e-maile MyHelper to dana tego konta, nie dowód wobec prawdziwej
  // osoby (jak akceptacje); procedura usuwania jednego salonu zgodę usuwanego konta tylko
  // wycofuje (revoked_at) i zostawia jako dowód na 3 lata od końca roku z datą revoked_at.
  owner_marketing_consents: del(`${notDemoSalon} OR ${notDemoUser("user_id")}`),
  // Ulubiony salon konta testowego (także salon demo jako ulubiony) to dane tego konta.
  favorite_salons: del(`${notDemoSalon} OR ${notDemoUser("client_user_id")}`),
  salon_subscriptions: del(notDemoSalon),
  subscription_payments: del(notDemoSalon),
  deposit_payments: del(notDemoSalon),
  fiscal_receipts: del(notDemoSalon),
  scheduled_posts: del(notDemoSalon),
  // Konta: wszystkie poza kontem demo, z ich wierszami logowania.
  user: del(`t.id IS DISTINCT FROM ${demoUser}`),
  session: del(notDemoUser("user_id")),
  account: del(notDemoUser("user_id")),
  // Dostęp nadany przez konto testowe też jest daną testową (FK granted_by z kaskadą).
  temporary_access: del(`${notDemoUser("user_id")} OR ${notDemoUser("granted_by")}`),
  push_subscriptions: del(notDemoUser("user_id")),
  verification: del(`t.id IS DISTINCT FROM '${DEMO_OWNER_VERIFICATION_ID}'::text`),
  // Wiersze bez salon_id: zostają tylko przez rodziców z salonu demo.
  time_blocks: del(notAllParentsDemo(["employee_id", "employees"])),
  work_schedules: del(notAllParentsDemo(["employee_id", "employees"])),
  employee_services: del(notAllParentsDemo(["employee_id", "employees"], ["service_id", "services"])),
  employee_service_prices: del(notAllParentsDemo(["employee_id", "employees"], ["service_id", "services"])),
  employee_commissions: del(notAllParentsDemo(["employee_id", "employees"], ["appointment_id", "appointments"])),
  service_variants: del(notAllParentsDemo(["service_id", "services"])),
  service_products: del(notAllParentsDemo(["service_id", "services"], ["product_id", "products"])),
  appointment_materials: del(notAllParentsDemo(["appointment_id", "appointments"], ["product_id", "products"])),
  treatment_history: del(notAllParentsDemo(["appointment_id", "appointments"])),
  product_usage: del(notAllParentsDemo(["product_id", "products"], ["appointment_id", "appointments"])),
  photo_albums: del(notAllParentsDemo(["photo_id", "gallery_photos"], ["album_id", "albums"])),
  loyalty_transactions: del(notAllParentsDemo(["loyalty_id", "loyalty_points"], ["appointment_id", "appointments"])),
  // Tabele wspólne bez salon_id i user_id.
  subscription_plans: {
    kind: "keep",
    reason: "Katalog planów Basic i Pro jest wspólny dla wszystkich salonów, a subskrypcja demo wskazuje plan Pro.",
  },
  auth_rate_limit: {
    kind: "keep",
    reason: "Liczniki prób logowania mają tylko klucze HMAC bez adresów i wygasają same, a ich usunięcie zdjęłoby ochronę przed zgadywaniem haseł.",
  },
  // Kolejka usunięć u dostawcy SMS: blok najpierw dopisuje do niej SMS-y salonów testowych
  // (SMS_QUEUE_INSERT), a potem jej nie zmienia. Jedyna tabela z salon_id poza usuwaniem.
  sms_provider_deletions: {
    kind: "keep",
    reason: "Identyfikatory SMS-ów wysłanych przez dostawcę muszą przetrwać usunięcie salonów, dopóki dostawca nie potwierdzi usunięcia swojej kopii (prośba raz w miesiącu).",
  },
  // Ślad zdjęć wizyt i zgód (migracja 0041): wyzwalacz odrzuca usunięcie wiersza młodszego
  // niż 365 dni dla każdej roli; starsze usuwa cron retencji.
  visit_photo_audit_events: {
    kind: "keep",
    reason: "Ślad zdjęć wizyt i zgód (bez danych wprost identyfikujących klientkę; skrót HMAC adresu odbiorcy to dane pseudonimizowane) przechowujemy 365 dni bez możliwości skrócenia; starsze wpisy usuwa cron retencji.",
  },
};

/**
 * Dopisanie SMS-ów salonów testowych do kolejki usunięć u dostawcy (`$1` = id salonu demo).
 * Blok wykonuje je po blokadzie tabel i PRZED liczeniem stanu „przed”, więc kolejka (tabela
 * `keep`) ma po usunięciu tę samą liczbę i skrót co przed nim.
 */
export const SMS_QUEUE_INSERT = smsProviderDeletionsInsertSql("n.salon_id IS DISTINCT FROM $1", "test_data_deleted");

/**
 * Kolejność usuwania: tabela podrzędna przed tabelą, na którą wskazuje (test jednostkowy
 * sprawdza każdy klucz obcy z `schema.ts`, test pg — migracje). Dzięki temu kaskady nie
 * usuwają niczego „po cichu”, a liczba usuniętych wierszy każdej tabeli musi być równa
 * liczbie „do usunięcia” sprzed bloku. Tabele `keep` są na końcu (blok ich nie zmienia).
 */
export const CLEANUP_ORDER: readonly string[] = [
  "photo_albums",
  "loyalty_transactions",
  "employee_commissions",
  "employee_service_prices",
  "employee_services",
  "service_products",
  "appointment_materials",
  "product_usage",
  "treatment_history",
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
  "subscription_payments",
  "salon_subscriptions",
  "marketing_consents",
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
  "client_imports",
  "employees",
  "ai_generated_media",
  "newsletters",
  "scheduled_posts",
  "salon_slug_history",
  "legal_acceptances",
  "owner_marketing_consents",
  "favorite_salons",
  "salons",
  "session",
  "account",
  "temporary_access",
  "push_subscriptions",
  "verification",
  "user",
  "sms_provider_deletions",
  "visit_photo_audit_events",
  "subscription_plans",
  "auth_rate_limit",
];

const VARIANT_LABEL: Readonly<Record<CleanupVariant, string>> = {
  rehearsal: "PRÓBA",
  production: "PRODUKCJA",
};

const VARIANT_HEADER: Readonly<Record<CleanupVariant, string[]>> = {
  rehearsal: [
    "-- WARIANT: PRÓBA. Kończy się ROLLBACK i niczego nie usuwa (także uruchomiony bez BEGIN).",
    "-- Miejsce: klon PITR. Na produkcji uruchamiamy plik delete-test-data.production.sql.",
  ],
  production: [
    "-- WARIANT: PRODUKCJA. Kończy się COMMIT: dane testowe znikają NA STAŁE.",
    "-- Warunki przed uruchomieniem: zielona próba na klonie, kopia pre-cleanup na żądanie",
    "-- i kroki z runbooka. Bez nich nie uruchamiaj.",
  ],
};

/** Wiersz tablicy planu: `['tabela', $w$warunek$w$]`. Warunek `false` = tabela wyłączona. */
function planRow(table: string): string {
  const scope = CLEANUP_SCOPES[table];
  if (!scope) throw new Error(`[cleanup-test-data] Tabela bez decyzji w CLEANUP_SCOPES: ${table}`);
  const where = scope.kind === "delete" ? scope.where : "false";
  if (where.includes("$w$")) throw new Error(`[cleanup-test-data] Warunek tabeli ${table} zawiera znacznik $w$`);
  return `    ['${table}', $w$${where}$w$]`;
}

/** Tekst bloku SQL dla wariantu. Wynik jest deterministyczny (test porównuje go z plikiem). */
export function renderCleanupSql(variant: CleanupVariant): string {
  const missing = Object.keys(CLEANUP_SCOPES).filter((table) => !CLEANUP_ORDER.includes(table));
  if (missing.length > 0 || CLEANUP_ORDER.length !== Object.keys(CLEANUP_SCOPES).length) {
    throw new Error(`[cleanup-test-data] CLEANUP_ORDER nie odpowiada CLEANUP_SCOPES (${missing.join(", ")})`);
  }
  const label = VARIANT_LABEL[variant];
  const ending =
    variant === "rehearsal"
      ? "ROLLBACK;  -- PRÓBA: zawsze ROLLBACK. Nie zmieniaj na COMMIT, na produkcję jest osobny plik."
      : "COMMIT;";
  const plan = CLEANUP_ORDER.map(planRow).join(",\n");

  return `${VARIANT_HEADER[variant].join("\n")}
--
-- Usunięcie danych testowych: wszystko poza salonem demo i kontem demo.
-- Runbook: docs/runbook-usuniecie-danych-testowych.md. Plik wygenerowany przez
-- scripts/cleanup-test-data-render.ts ze scripts/cleanup-test-data-sql.ts; nie edytuj ręcznie.
--
-- Uruchamiaj CAŁY plik naraz (w Cloud SQL Studio „Run”, bez zaznaczania fragmentu),
-- jako właściciel tabel (myhelper_svc). Wynik: dwie tabele z liczbami
-- (cleanup_summary i cleanup_report), bez wierszy z bazy. Każda rozbieżność kontroli
-- kończy blok błędem „[cleanup] …” i niczego nie zmienia. Sam blok DO bez BEGIN i SET LOCAL
-- z tego pliku odmawia („[cleanup] Odmowa: blok uruchomiony poza transakcją pliku …”).
-- Id salonu demo i konta demo to stałe z repo (src/lib/demo-salon.ts,
-- scripts/seed-demo-constants.ts), nie dane klienta.

BEGIN;
SET LOCAL ${TX_MARKER_SETTING} = 'on';
SET LOCAL lock_timeout = '${LOCK_TIMEOUT}';
SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}';
SET LOCAL row_security = off;

DO $cleanup$
DECLARE
  rehearsal constant boolean := ${variant === "rehearsal" ? "true" : "false"};
  variant_label constant text := '${label}';
  demo_salon constant uuid := '${DEMO_SALON_ID}';
  demo_user constant text := '${DEMO_OWNER_USER_ID}';
  max_non_demo_salons constant int := ${MAX_NON_DEMO_SALONS};
  max_users_outside_demo constant int := ${MAX_USERS_OUTSIDE_DEMO};
  -- Kolejność: tabela podrzędna przed tabelą, na którą wskazuje. Warunek: wiersz do usunięcia
  -- (alias t). Warunek false = tabela wyłączona, blok sprawdza tylko, że się nie zmieniła.
  plan constant text[][] := ARRAY[
${plan}
  ];
  n_tables constant int := array_length(plan, 1);
  tables text[] := ARRAY[]::text[];
  bad text;
  i int;
  n bigint;
  h text;
  to_delete bigint[] := ARRAY[]::bigint[];
  keep_n_before bigint[] := ARRAY[]::bigint[];
  keep_h_before text[] := ARRAY[]::text[];
  deleted bigint[] := ARRAY[]::bigint[];
  keep_n_after bigint[] := ARRAY[]::bigint[];
  non_demo_salons bigint;
  users_outside_demo bigint;
  c_salons bigint;
  c_appointments bigint;
  c_clients bigint;
  c_acceptances bigint;
  c_demo_salon bigint;
  c_demo_user bigint;
  sms_queued bigint;
BEGIN
  -- 0. Tylko w transakcji pliku (BEGIN i SET LOCAL wyżej); inaczej odmowa przed czymkolwiek.
  IF current_setting('${TX_MARKER_SETTING}', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '${TX_MARKER_REFUSAL}';
  END IF;

  FOR i IN 1..n_tables LOOP
    tables := tables || plan[i][1];
  END LOOP;

  -- 1. Rola, inwentarz, wyzwalacze (przed jakimkolwiek odczytem danych).
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relname = ANY (tables)
     AND pg_get_userbyid(c.relowner) <> current_user;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: rola połączenia nie jest właścicielem tabel: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname, ', ' ORDER BY ns.nspname, c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p')
     AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
     -- pg_toast% obejmuje też pg_toast_temp_N; tabele tymczasowe innych sesji (pg_temp_N) to nie inwentarz.
     AND ns.nspname NOT LIKE 'pg_toast%'
     AND ns.nspname NOT LIKE 'pg\\_temp\\_%'
     AND ns.nspname || '.' || c.relname <> '${MIGRATIONS_TABLE}'
     AND NOT (ns.nspname = 'public' AND c.relname = ANY (tables));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: tabele spoza listy bloku: %', bad;
  END IF;

  SELECT string_agg(t, ', ' ORDER BY t) INTO bad
    FROM unnest(tables) AS t
   WHERE to_regclass(format('public.%I', t)) IS NULL;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: brak tabel z listy bloku: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname || '.' || tg.tgname, ', ' ORDER BY ns.nspname, c.relname, tg.tgname) INTO bad
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE NOT tg.tgisinternal
     AND ${allowedGuardTriggersSql()};
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: wyzwalacze użytkownika: %', bad;
  END IF;

  -- 2. Blokada zapisu wszystkich tabel z listy do końca transakcji (odczyty aplikacji działają).
  EXECUTE (SELECT 'LOCK TABLE ' || string_agg(format('public.%I', t), ', ') || ' IN SHARE MODE' FROM unnest(tables) AS t);

  -- 3. Stan przed: salon demo, konto demo, limity salonów i kont, liczby i skróty.
  SELECT count(*) INTO n FROM public.salons WHERE id = demo_salon AND owner_id = demo_user;
  IF n <> 1 THEN
    RAISE EXCEPTION '[cleanup] Odmowa: salon demo nie istnieje albo nie należy do konta demo (wierszy: %)', n;
  END IF;
  SELECT count(*) INTO n FROM public."user" WHERE id = demo_user;
  IF n <> 1 THEN
    RAISE EXCEPTION '[cleanup] Odmowa: brak konta demo (wierszy: %)', n;
  END IF;
  SELECT count(*) INTO non_demo_salons FROM public.salons WHERE id IS DISTINCT FROM demo_salon;
  IF non_demo_salons > max_non_demo_salons THEN
    RAISE EXCEPTION '[cleanup] Odmowa: salonów poza demo jest %, limit bloku to % (możliwe prawdziwe salony)',
      non_demo_salons, max_non_demo_salons;
  END IF;
  SELECT count(*) INTO users_outside_demo FROM public."user" WHERE id IS DISTINCT FROM demo_user;
  IF users_outside_demo > max_users_outside_demo THEN
    RAISE EXCEPTION '[cleanup] Odmowa: kont poza demo jest %, limit bloku to % (możliwe prawdziwe konta)',
      users_outside_demo, max_users_outside_demo;
  END IF;

  -- Kolejka usunięć u dostawcy SMS: identyfikatory SMS-ów salonów testowych, zanim znikną
  -- z notifications (przed stanem „przed”, więc kolejka liczy się jak tabela bez zmian).
  EXECUTE $sms$
${SMS_QUEUE_INSERT.split("\n").map((line) => "    " + line).join("\n")}
  $sms$ USING demo_salon;
  GET DIAGNOSTICS sms_queued = ROW_COUNT;

  FOR i IN 1..n_tables LOOP
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;
    to_delete := to_delete || n;
    EXECUTE format(
      'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE NOT (%s)',
      ',', '', plan[i][1], plan[i][2]) INTO n, h;
    keep_n_before := keep_n_before || n;
    keep_h_before := keep_h_before || h;
  END LOOP;

  -- 4. Usunięcie i kontrole. W próbie podtransakcja kończy się wyjątkiem-wartownikiem,
  --    który wycofuje usunięcie; liczby zostają w zmiennych.
  BEGIN
    FOR i IN 1..n_tables LOOP
      IF plan[i][2] = 'false' THEN
        deleted := deleted || 0::bigint;
        CONTINUE;
      END IF;
      EXECUTE format('DELETE FROM public.%I AS t WHERE %s', plan[i][1], plan[i][2]);
      GET DIAGNOSTICS n = ROW_COUNT;
      deleted := deleted || n;
    END LOOP;

    FOR i IN 1..n_tables LOOP
      IF deleted[i] <> to_delete[i] THEN
        RAISE EXCEPTION '[cleanup] Rozbieżność: %: usunięto %, do usunięcia było % (kaskada albo zmiana w trakcie)',
          plan[i][1], deleted[i], to_delete[i];
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;
      IF n <> 0 THEN
        RAISE EXCEPTION '[cleanup] Rozbieżność: %: po usunięciu zostało % wierszy do usunięcia', plan[i][1], n;
      END IF;
      EXECUTE format(
        'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE NOT (%s)',
        ',', '', plan[i][1], plan[i][2]) INTO n, h;
      IF n <> keep_n_before[i] OR h <> keep_h_before[i] THEN
        RAISE EXCEPTION '[cleanup] Rozbieżność: %: wiersze, które zostają (demo albo tabela wyłączona), zmieniły się (przed %, po %)',
          plan[i][1], keep_n_before[i], n;
      END IF;
      keep_n_after := keep_n_after || n;
    END LOOP;

    -- Odczyt kontrolny z procedury 1a, w tej samej transakcji.
    SELECT count(*) INTO c_salons FROM public.salons WHERE id <> demo_salon;
    SELECT count(*) INTO c_appointments FROM public.appointments WHERE salon_id <> demo_salon;
    SELECT count(*) INTO c_clients FROM public.clients WHERE salon_id <> demo_salon;
    SELECT count(*) INTO c_acceptances FROM public.legal_acceptances WHERE salon_id <> demo_salon;
    SELECT count(*) INTO c_demo_salon FROM public.salons WHERE id = demo_salon AND owner_id = demo_user;
    SELECT count(*) INTO c_demo_user FROM public."user" WHERE id = demo_user;
    IF c_salons <> 0 OR c_appointments <> 0 OR c_clients <> 0 OR c_acceptances <> 0
       OR c_demo_salon <> 1 OR c_demo_user <> 1 THEN
      RAISE EXCEPTION '[cleanup] Rozbieżność: odczyt 1a salony=% wizyty=% klienci=% akceptacje=% salon_demo=% konto_demo=%',
        c_salons, c_appointments, c_clients, c_acceptances, c_demo_salon, c_demo_user;
    END IF;

    IF rehearsal THEN
      RAISE EXCEPTION USING ERRCODE = '${REHEARSAL_SQLSTATE}', MESSAGE = '[cleanup] próba: wycofanie usunięcia';
    END IF;
  EXCEPTION WHEN SQLSTATE '${REHEARSAL_SQLSTATE}' THEN
    -- Tylko wartownik próby; każdy inny błąd przerywa cały blok.
    NULL;
  END;

  -- 5. Próba: dowód, że wycofanie zadziałało (liczby jak przed blokiem).
  IF rehearsal THEN
    FOR i IN 1..n_tables LOOP
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;
      IF n <> to_delete[i] THEN
        RAISE EXCEPTION '[cleanup] Próba nie wycofała usunięcia: % (przed %, teraz %)', plan[i][1], to_delete[i], n;
      END IF;
    END LOOP;
  END IF;

  -- 6. Wynik: tylko liczby i nazwy tabel.
  CREATE TEMP TABLE cleanup_summary (
    wariant text, salony_poza_demo_przed bigint, konta_poza_demo_przed bigint, usuniete_razem bigint,
    po_salony bigint, po_wizyty bigint, po_klienci bigint, po_akceptacje bigint,
    po_salon_demo bigint, po_konto_demo bigint, tabele bigint, kolejka_sms_dostawcy bigint
  ) ON COMMIT DROP;
  CREATE TEMP TABLE cleanup_report (
    lp int, tabela text, do_usuniecia bigint, usuniete bigint, zostaje_przed bigint, zostaje_po bigint
  ) ON COMMIT DROP;
  FOR i IN 1..n_tables LOOP
    INSERT INTO cleanup_report VALUES (i, plan[i][1], to_delete[i], deleted[i], keep_n_before[i], keep_n_after[i]);
  END LOOP;
  INSERT INTO cleanup_summary VALUES (
    variant_label, non_demo_salons, users_outside_demo, (SELECT sum(x) FROM unnest(deleted) AS x),
    c_salons, c_appointments, c_clients, c_acceptances, c_demo_salon, c_demo_user, n_tables, sms_queued
  );
END
$cleanup$;

SELECT * FROM cleanup_summary;
SELECT * FROM cleanup_report ORDER BY lp;

${ending}
`;
}
