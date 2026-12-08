/**
 * Strażniki produkcyjnej ścieżki seeda demo (`scripts/seed-demo-prod.ts`, Cloud Run Job
 * `myhelper-seed-demo`, runbook: docs/runbook-salon-demo.md).
 *
 * Lokalny seed (`scripts/seed-demo.ts`) zostaje za `seed-host-guard`, który odmawia
 * produkcji — tego strażnika nie luzujemy. Produkcja ma osobne, wąskie wejście:
 *
 * 1. Cel (`resolveProdSeedConfig`): jawne `SEED_DEMO_TARGET=production` i połączenie
 *    z Cloud SQL przez gniazdo `/cloudsql/…` (sekret `postgres-url`, jak job migracji).
 *    Każdy inny cel = odmowa. Adres konta demo tylko w `example.com`, w domenie
 *    nadawcy aplikacji (`EMAIL_FROM`) albo w domenie firmy z `COMPANY_EMAIL_DOMAINS`;
 *    hasło z Secret Manager.
 * 2. Transakcja (`runIsolatedDemoWrite`), REPEATABLE READ, w której przed zapisem:
 *    - inwentarz bazy (`checkTableInventory`): tabele w schematach niesystemowych to
 *      dokładnie zakresy odcisku w `public` (+ tabela migracji drizzle-kit), a wyzwalaczy
 *      użytkownika nie ma poza strażnikami z `db-guard-triggers.ts` (tylko `RAISE`) —
 *      odcisk obejmuje więc każdą tabelę, którą kaskada FK albo wyzwalacz mogłyby
 *      zmienić, a nie tylko tabele znane z `schema.ts`;
 *    - rola połączenia jest właścicielem tabel (jak job migracji), a `row_security = off`
 *      zamienia ewentualne filtrowanie RLS w błąd — kontrola niżej nie może patrzeć
 *      na okrojony widok bazy;
 *    - wiersz `DEMO_SALON_ID` nie istnieje albo należy do `DEMO_OWNER_USER_ID`, a konto
 *      demo nie ma innego salonu ani miejsca w personelu innego salonu (stałe w kodzie,
 *      nie z env — `isDemoSalon` i seed wskazują ten sam salon);
 *    - odcisk (liczba + skrót treści) wierszy spoza demo w każdej tabeli z inwentarza.
 *    Po zapisie odcisk liczony jest ponownie w tej samej migawce. Różnica = wyjątek,
 *    czyli ROLLBACK całego zapisu i kod ≠ 0.
 *
 * Moduł bez efektów ubocznych przy imporcie: testy jednostkowe sprawdzają czyste funkcje,
 * a test pg (`__tests__/pg/seed-demo-isolation.pg.test.ts`) uruchamia transakcję.
 * Komunikaty nie zawierają adresu bazy, hasła ani adresu e-mail.
 */

import { sql, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { socketAwareConnection } from "../infra/db/pg-socket.mjs";
import { ALLOWED_GUARD_TRIGGERS } from "./db-guard-triggers";
import { DEMO_OWNER_USER_ID, DEMO_OWNER_VERIFICATION_ID, DEMO_SALON_ID } from "./seed-demo-constants";
import type { DemoDb } from "./seed-demo-write";

const LOG = "[seed-demo-prod]";

/** Jedyna wartość `SEED_DEMO_TARGET`, przy której ścieżka produkcyjna rusza. */
export const SEED_DEMO_TARGET_PRODUCTION = "production";
/** Katalog gniazd wbudowanego konektora Cloud SQL w Cloud Run. */
export const CLOUD_SQL_SOCKET_DIR = "/cloudsql/";
/** Domena zarezerwowana (RFC 2606): nie przyjmuje poczty, więc link resetu hasła nie trafi do nikogo. */
export const RESERVED_EMAIL_DOMAIN = "example.com";
/**
 * Domeny firmy dozwolone dla konta demo obok domeny `EMAIL_FROM` (na produkcji to poddomena
 * wysyłkowa, a skrzynka konta demo jest w domenie głównej). Lista jawna, porównanie dokładne:
 * domeny nadrzędnej nie wyliczamy z `EMAIL_FROM` (granica public suffix), a poddomeny
 * i domeny o podobnej nazwie nie przechodzą. Zmiana listy wymaga lektury CRCO, jak zmiana `EMAIL_FROM`.
 */
export const COMPANY_EMAIL_DOMAINS: readonly string[] = Object.freeze(["nordsignal.cc"]);
/**
 * Minimalna długość hasła konta demo na produkcji. Testowe hasło domyślne
 * (`demoOwnerPassword()` bez `DEMO_PASSWORD`) jest krótsze, więc też odpada.
 */
export const MIN_DEMO_PASSWORD_LENGTH = 16;

export type GuardCheck = { ok: true } | { ok: false; reason: string };

export type ProdSeedConfig = {
  connection: { url: string; path: string };
  ownerEmail: string;
  ownerPassword: string;
};

export type ProdSeedConfigResult = { ok: true; config: ProdSeedConfig } | { ok: false; reason: string };

/** Zmienne, które czyta ścieżka produkcyjna (`process.env` albo obiekt w teście). */
export type ProdSeedEnv = Readonly<Record<string, string | undefined>>;

const EMAIL_SHAPE = /^[a-z0-9._+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;

/** Domena adresu nadawcy (`EMAIL_FROM` bywa w postaci „Nazwa <adres@domena>”), małymi literami. */
export function emailFromDomain(emailFrom: string | undefined): string | undefined {
  const match = emailFrom?.trim().match(/@([A-Za-z0-9.-]+)>?$/);
  return match ? match[1]!.toLowerCase() : undefined;
}

/**
 * Adres konta właścicielki demo: tylko `example.com`, domena firmy z `COMPANY_EMAIL_DOMAINS`
 * albo domena `EMAIL_FROM`. Domena adresu musi być równa dokładnie jednej z nich.
 * Reset hasła idzie na ten adres, więc domena obca dałaby jej właścicielowi panel demo
 * (recenzja CRCO, LOW-R9).
 */
export function checkDemoOwnerEmail(email: string | undefined, emailFrom: string | undefined): GuardCheck {
  if (!email) return { ok: false, reason: "SEED_DEMO_OWNER_EMAIL jest wymagany (adres konta demo z vars środowiska)" };
  const match = EMAIL_SHAPE.exec(email);
  if (!match) {
    return { ok: false, reason: "SEED_DEMO_OWNER_EMAIL nie jest adresem e-mail zapisanym małymi literami" };
  }
  const allowed = new Set<string>([RESERVED_EMAIL_DOMAIN, ...COMPANY_EMAIL_DOMAINS]);
  const companyDomain = emailFromDomain(emailFrom);
  if (companyDomain) allowed.add(companyDomain);
  if (!allowed.has(match[1]!)) {
    return {
      ok: false,
      reason: "domena SEED_DEMO_OWNER_EMAIL spoza listy: dozwolone example.com, domeny firmy (COMPANY_EMAIL_DOMAINS) i domena EMAIL_FROM",
    };
  }
  return { ok: true };
}

export function checkDemoOwnerPassword(password: string | undefined): GuardCheck {
  if (!password) return { ok: false, reason: "DEMO_OWNER_PASSWORD jest wymagany (sekret demo-owner-password)" };
  if (password.length < MIN_DEMO_PASSWORD_LENGTH) {
    return { ok: false, reason: `DEMO_OWNER_PASSWORD jest krótszy niż ${MIN_DEMO_PASSWORD_LENGTH} znaków` };
  }
  return { ok: true };
}

/** Cel zapisu: jawna zgoda na produkcję i Cloud SQL przez gniazdo. Bez wypisywania adresu. */
export function checkProdTarget(env: ProdSeedEnv): { ok: true; connection: ProdSeedConfig["connection"] } | { ok: false; reason: string } {
  if (env.SEED_DEMO_TARGET !== SEED_DEMO_TARGET_PRODUCTION) {
    return { ok: false, reason: `SEED_DEMO_TARGET musi być dokładnie "${SEED_DEMO_TARGET_PRODUCTION}"` };
  }
  const url = env.POSTGRES_URL;
  if (!url) return { ok: false, reason: "POSTGRES_URL jest wymagany (sekret postgres-url w Cloud Run Job)" };
  let connection: { url: string; path: string | undefined };
  try {
    connection = socketAwareConnection(url);
  } catch {
    // Komunikat helpera nie zawiera adresu, ale i tak go nie przenosimy.
    return { ok: false, reason: "POSTGRES_URL nie jest poprawnym adresem" };
  }
  const path = connection.path;
  if (!path || !path.startsWith(CLOUD_SQL_SOCKET_DIR)) {
    return { ok: false, reason: `POSTGRES_URL musi łączyć przez gniazdo ${CLOUD_SQL_SOCKET_DIR}… (Cloud SQL w Cloud Run)` };
  }
  return { ok: true, connection: { url: connection.url, path } };
}

/** Pełna konfiguracja ścieżki produkcyjnej albo pierwszy powód odmowy. */
export function resolveProdSeedConfig(env: ProdSeedEnv): ProdSeedConfigResult {
  const target = checkProdTarget(env);
  if (!target.ok) return target;
  const email = checkDemoOwnerEmail(env.SEED_DEMO_OWNER_EMAIL, env.EMAIL_FROM);
  if (!email.ok) return email;
  const password = checkDemoOwnerPassword(env.DEMO_OWNER_PASSWORD);
  if (!password.ok) return password;
  return {
    ok: true,
    config: {
      connection: target.connection,
      ownerEmail: env.SEED_DEMO_OWNER_EMAIL!,
      ownerPassword: env.DEMO_OWNER_PASSWORD!,
    },
  };
}

// --- stan bazy przed zapisem ---------------------------------------------------

export type DemoRowsState = {
  /** Wiersz `salons.id = DEMO_SALON_ID`: `null`, gdy go nie ma. */
  salon: { ownerId: string | null } | null;
  /** Salony inne niż demo z `owner_id = DEMO_OWNER_USER_ID`. */
  ownerOtherSalons: number;
  /** Miejsca w personelu innych salonów z `user_id = DEMO_OWNER_USER_ID`. */
  ownerOtherStaff: number;
};

/** Warunek z recenzji #655 pkt 4: brak wiersza demo albo wiersz konta demo; inaczej odmowa. */
export function checkDemoRowsState(state: DemoRowsState): GuardCheck {
  if (state.salon && state.salon.ownerId !== DEMO_OWNER_USER_ID) {
    return { ok: false, reason: "salon o id salonu demo istnieje i nie należy do konta demo" };
  }
  if (state.ownerOtherSalons > 0 || state.ownerOtherStaff > 0) {
    return { ok: false, reason: "konto o id konta demo ma inny salon albo miejsce w personelu innego salonu" };
  }
  return { ok: true };
}

export async function readDemoRowsState<TSchema extends Record<string, unknown>>(db: DemoDb<TSchema>): Promise<DemoRowsState> {
  const [row] = await db.execute<{ salon_exists: boolean; owner_id: string | null; other_salons: number; other_staff: number }>(sql`
    SELECT
      EXISTS (SELECT 1 FROM salons WHERE id = ${DEMO_SALON_ID}::uuid) AS salon_exists,
      (SELECT owner_id FROM salons WHERE id = ${DEMO_SALON_ID}::uuid) AS owner_id,
      (SELECT count(*)::int FROM salons WHERE owner_id = ${DEMO_OWNER_USER_ID} AND id <> ${DEMO_SALON_ID}::uuid) AS other_salons,
      (SELECT count(*)::int FROM employees WHERE user_id = ${DEMO_OWNER_USER_ID} AND salon_id <> ${DEMO_SALON_ID}::uuid) AS other_staff`);
  return {
    salon: row!.salon_exists ? { ownerId: row!.owner_id } : null,
    ownerOtherSalons: Number(row!.other_salons),
    ownerOtherStaff: Number(row!.other_staff),
  };
}

/**
 * Rola połączenia = właściciel tabel. Rola aplikacji (`MYHELPER_APP_DB_ROLE`) widzi tylko
 * swój salon przez RLS, więc odcisk „innych salonów” byłby pusty przed i po — kontrola
 * przeszłaby niczego nie sprawdzając.
 */
export function checkSchemaOwner(roles: { currentUser: string; tableOwner: string | null }): GuardCheck {
  if (roles.tableOwner === null || roles.currentUser !== roles.tableOwner) {
    return { ok: false, reason: "rola połączenia nie jest właścicielem tabel (wymagana rola z sekretu postgres-url, jak przy migracji)" };
  }
  return { ok: true };
}

async function readSchemaOwner<TSchema extends Record<string, unknown>>(db: DemoDb<TSchema>) {
  const [row] = await db.execute<{ current_user: string; table_owner: string | null }>(sql`
    SELECT current_user::text AS current_user,
           (SELECT pg_get_userbyid(relowner)::text FROM pg_class WHERE oid = to_regclass('public.salons')) AS table_owner`);
  return { currentUser: row!.current_user, tableOwner: row!.table_owner };
}

// --- odcisk wierszy spoza demo -------------------------------------------------

const demoSalon = sql`${DEMO_SALON_ID}::uuid`;
const demoUser = sql`${DEMO_OWNER_USER_ID}::text`;
const notDemoSalonRow = sql`t.salon_id IS DISTINCT FROM ${demoSalon}`;
const notDemoUserRow = sql`t.user_id IS DISTINCT FROM ${demoUser}`;

/**
 * Wiersz bez `salon_id` należy do demo tylko wtedy, gdy ma co najmniej jednego rodzica,
 * a KAŻDY niepusty rodzic jest w salonie demo (pusta kolumna opcjonalna, np. zużycie
 * produktu bez wizyty, nie łączy z nikim). Wiersz łączący demo z innym salonem liczy się
 * więc jako cudzy: kaskada albo SET NULL po usunięciu wizyt czy produktów demo zmieni
 * odcisk i wycofa zapis.
 */
function notAllParentsDemo(...parents: Array<[column: string, parentTable: string]>): SQL {
  const column = (name: string) => sql`t.${sql.identifier(name)}`;
  const anyParent = parents.map(([name]) => sql`${column(name)} IS NOT NULL`);
  const eachParentDemo = parents.map(
    ([name, parent]) =>
      sql`(${column(name)} IS NULL OR EXISTS (SELECT 1 FROM ${sql.identifier(parent)} p WHERE p.id = ${column(name)} AND p.salon_id = ${demoSalon}))`,
  );
  return sql`NOT ((${sql.join(anyParent, sql` OR `)}) AND ${sql.join(eachParentDemo, sql` AND `)})`;
}

/** Tabele z `salon_id`: cudzy = każdy salon poza demo (także NULL). */
const SALON_SCOPED_TABLES = [
  "salon_slug_history",
  "clients",
  "client_imports",
  "employees",
  "service_categories",
  "services",
  "appointments",
  "appointment_access_tokens",
  "deposit_status_events",
  "legal_acceptances",
  "gallery_photos",
  "visit_photos",
  // Ślad zdjęć (0041): seed demo go nie zapisuje, wiersze spoza demo bez zmian.
  "visit_photo_audit_events",
  "albums",
  "reviews",
  "notifications",
  "waiting_list",
  "product_categories",
  "products",
  "promotions",
  "promo_codes",
  "loyalty_points",
  "invoices",
  "ai_conversations",
  "ai_generated_media",
  "newsletters",
  "marketing_consents",
  "client_consents",
  "slot_offer_sends",
  "salon_signup_sources",
  "owner_marketing_consents",
  "onboarding_events",
  // Kolejka usunięć u dostawcy SMS: seed demo jej nie zapisuje, wiersze spoza demo bez zmian.
  "sms_provider_deletions",
  "voucher_definitions",
  "vouchers",
  "voucher_redemptions",
  "voucher_events",
  "favorite_salons",
  "salon_subscriptions",
  "subscription_payments",
  "deposit_payments",
  "fiscal_receipts",
  "scheduled_posts",
] as const;

/**
 * Każda tabela schematu z warunkiem „wiersz NIE należy do demo” (alias `t`).
 * Lista jest pełna: test jednostkowy porównuje ją z tabelami `src/lib/schema.ts`,
 * więc nowa tabela bez decyzji tutaj = czerwony test.
 */
export const DEMO_ISOLATION_SCOPES: Readonly<Record<string, SQL>> = {
  salons: sql`t.id IS DISTINCT FROM ${demoSalon}`,
  ...Object.fromEntries(SALON_SCOPED_TABLES.map((table) => [table, notDemoSalonRow])),
  // Konto właścicielki demo i jego wiersze logowania.
  user: sql`t.id IS DISTINCT FROM ${demoUser}`,
  session: notDemoUserRow,
  account: notDemoUserRow,
  temporary_access: notDemoUserRow,
  push_subscriptions: notDemoUserRow,
  verification: sql`t.id IS DISTINCT FROM ${DEMO_OWNER_VERIFICATION_ID}::text`,
  // Wiersze bez salon_id: należą do demo tylko przez rodziców z salonu demo.
  time_blocks: notAllParentsDemo(["employee_id", "employees"]),
  work_schedules: notAllParentsDemo(["employee_id", "employees"]),
  employee_services: notAllParentsDemo(["employee_id", "employees"], ["service_id", "services"]),
  employee_service_prices: notAllParentsDemo(["employee_id", "employees"], ["service_id", "services"]),
  employee_commissions: notAllParentsDemo(["employee_id", "employees"], ["appointment_id", "appointments"]),
  service_variants: notAllParentsDemo(["service_id", "services"]),
  service_products: notAllParentsDemo(["service_id", "services"], ["product_id", "products"]),
  appointment_materials: notAllParentsDemo(["appointment_id", "appointments"], ["product_id", "products"]),
  treatment_history: notAllParentsDemo(["appointment_id", "appointments"]),
  product_usage: notAllParentsDemo(["product_id", "products"], ["appointment_id", "appointments"]),
  photo_albums: notAllParentsDemo(["photo_id", "gallery_photos"], ["album_id", "albums"]),
  loyalty_transactions: notAllParentsDemo(["loyalty_id", "loyalty_points"], ["appointment_id", "appointments"]),
  // Tabele wspólne: seed ich nie zapisuje, więc cała zawartość ma zostać bez zmian.
  subscription_plans: sql`true`,
  auth_rate_limit: sql`true`,
};

export type IsolationFingerprint = Record<string, { n: number; h: string }>;

/** Liczba wierszy i skrót treści wierszy spoza demo, tabela po tabeli. */
export async function fingerprintOtherRows<TSchema extends Record<string, unknown>>(
  db: DemoDb<TSchema>,
): Promise<IsolationFingerprint> {
  const out: IsolationFingerprint = {};
  for (const [table, notDemo] of Object.entries(DEMO_ISOLATION_SCOPES)) {
    const [row] = await db.execute<{ n: number; h: string }>(sql`
      SELECT count(*)::int AS n,
             coalesce(md5(string_agg(md5(t::text), ',' ORDER BY md5(t::text))), '') AS h
        FROM ${sql.identifier(table)} t
       WHERE ${notDemo}`);
    out[table] = { n: Number(row!.n), h: String(row!.h) };
  }
  return out;
}

/** Tabele, których odcisk się zmienił (albo zniknął z jednej strony), posortowane. */
export function diffFingerprints(before: IsolationFingerprint, after: IsolationFingerprint): string[] {
  const tables = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...tables]
    .filter((table) => before[table]?.n !== after[table]?.n || before[table]?.h !== after[table]?.h)
    .sort();
}

// --- inwentarz tabel i wyzwalaczy w bazie --------------------------------------

/** Tabela migracji drizzle-kit: jedyna dozwolona tabela spoza odcisku. Seed jej nie zapisuje. */
export const DRIZZLE_MIGRATIONS_TABLE = "drizzle.__drizzle_migrations";

export type TableInventory = {
  /** Tabele zwykłe i partycjonowane w schematach niesystemowych, jako `schemat.tabela`. */
  tables: string[];
  /** Wyzwalacze użytkownika (`NOT tgisinternal`), jako `schemat.tabela.wyzwalacz`. */
  userTriggers: string[];
};

/**
 * Baza ma dokładnie tabele z odcisku (w `public`) i ewentualnie tabelę migracji, bez
 * wyzwalaczy użytkownika. Tabela spoza listy mogłaby się zmienić przez kaskadę FK poza
 * odciskiem, a wyzwalacz — pisać gdziekolwiek. Na prod był już dryf względem `schema.ts`
 * (ADR-001), więc listę sprawdzamy w bazie. Brak tabeli z listy też jest odmową z nazwą
 * (zamiast gołego 42P01 w środku odcisku). Nazwy tabel i wyzwalaczy to nie dane, więc
 * trafiają do komunikatu.
 */
export function checkTableInventory(
  inventory: TableInventory,
  scopes: readonly string[] = Object.keys(DEMO_ISOLATION_SCOPES),
): GuardCheck {
  const expected = new Set(scopes.map((table) => `public.${table}`));
  const present = new Set(inventory.tables);
  const extra = inventory.tables.filter((table) => !expected.has(table) && table !== DRIZZLE_MIGRATIONS_TABLE).sort();
  const missing = [...expected].filter((table) => !present.has(table)).sort();
  // Strażniki z `db-guard-triggers.ts` tylko odrzucają zmianę (RAISE), niczego nie zapisują.
  const triggers = inventory.userTriggers.filter((t) => !ALLOWED_GUARD_TRIGGERS.includes(t)).sort();

  const problems: string[] = [];
  if (extra.length > 0) problems.push(`tabele spoza kontroli odcisku: ${extra.join(", ")}`);
  if (missing.length > 0) problems.push(`brak tabel z listy kontroli: ${missing.join(", ")}`);
  if (triggers.length > 0) problems.push(`wyzwalacze użytkownika (mogłyby pisać obok odcisku): ${triggers.join(", ")}`);
  return problems.length === 0 ? { ok: true } : { ok: false, reason: problems.join("; ") };
}

/**
 * Inwentarz z katalogu systemowego. Tymczasowe tabele innych sesji (`pg_temp_*`) też się
 * liczą: wynik to odmowa (STOP, ponowić później), czyli kierunek bezpieczny.
 */
export async function readTableInventory<TSchema extends Record<string, unknown>>(db: DemoDb<TSchema>): Promise<TableInventory> {
  const tables = await db.execute<{ name: string }>(sql`
    SELECT n.nspname || '.' || c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'`);
  const triggers = await db.execute<{ name: string }>(sql`
    SELECT n.nspname || '.' || c.relname || '.' || t.tgname AS name
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal`);
  return {
    tables: Array.from(tables, (row) => String(row.name)),
    userTriggers: Array.from(triggers, (row) => String(row.name)),
  };
}

// --- transakcja z kontrolą -----------------------------------------------------

/**
 * Wykonuje `write` w jednej transakcji REPEATABLE READ z kontrolą przed i po zapisie
 * (opis modułu). Każda odmowa i każda różnica odcisku to wyjątek, więc COMMIT nastąpi
 * tylko wtedy, gdy wiersze spoza demo są identyczne przed i po.
 */
export async function runIsolatedDemoWrite<TSchema extends Record<string, unknown>, T>(
  db: PostgresJsDatabase<TSchema>,
  write: (tx: DemoDb<TSchema>) => Promise<T>,
): Promise<{ result: T; checkedTables: number; fingerprintMs: number }> {
  return db.transaction(
    async (tx) => {
      // Rola podlegająca RLS dostanie błąd zamiast po cichu okrojonego wyniku.
      await tx.execute(sql`SET LOCAL row_security = off`);

      const inventory = await readTableInventory(tx);
      const tables = checkTableInventory(inventory);
      if (!tables.ok) throw new Error(`${LOG} Odmowa: ${tables.reason}`);
      const owner = checkSchemaOwner(await readSchemaOwner(tx));
      if (!owner.ok) throw new Error(`${LOG} Odmowa: ${owner.reason}`);
      const state = checkDemoRowsState(await readDemoRowsState(tx));
      if (!state.ok) throw new Error(`${LOG} Odmowa: ${state.reason}`);

      // Czas obu odcisków trafia do linii COMMIT: rośnie z liczbą wierszy, więc go mierzymy.
      const startBefore = Date.now();
      const before = await fingerprintOtherRows(tx);
      const beforeMs = Date.now() - startBefore;
      const result = await write(tx);
      const startAfter = Date.now();
      const after = await fingerprintOtherRows(tx);
      const fingerprintMs = beforeMs + (Date.now() - startAfter);
      const changed = diffFingerprints(before, after);
      if (changed.length > 0) {
        throw new Error(`${LOG} Zapis zmienił wiersze spoza salonu demo (${changed.join(", ")}) — ROLLBACK`);
      }
      // Liczba tabel z inwentarza bazy (po kontroli równa zakresom odcisku), nie z mapy w kodzie.
      const checkedTables = inventory.tables.filter((table) => table.startsWith("public.")).length;
      return { result, checkedTables, fingerprintMs };
    },
    { isolationLevel: "repeatable read" },
  );
}

/**
 * Opis błędu do logu joba: własne komunikaty seeda w całości, cudze tylko nazwa i kod.
 * Błąd zapytania z Drizzle niesie treść zapytania i parametry (skrót hasła, adres konta).
 */
export function describeSeedError(error: unknown): string {
  if (error instanceof Error && error.message.startsWith("[seed-demo")) return error.message;
  const name = error instanceof Error ? error.name : typeof error;
  for (let e: unknown = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{2,32}$/.test(code)) return `${name} (code: ${code})`;
  }
  return name;
}
