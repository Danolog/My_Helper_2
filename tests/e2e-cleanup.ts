/**
 * Sprzątanie danych E2E (#175, #199): znacznik testu i twarde usunięcie oznaczonych
 * wizyt oraz pracowników (`purgeE2eEmployees` niżej).
 *
 * Dlaczego twardo: `DELETE /api/appointments/[id]` w aplikacji tylko anuluje
 * (`status = cancelled`), wiersz zostaje. `afterEach` w specach nadal anuluje,
 * bo zwalnia termin dla kolejnych testów w tym samym przebiegu. Usunięcie
 * wierszy robi dopiero `globalTeardown` (`tests/global-teardown.ts`).
 *
 * Znacznik: wizyta jest „z E2E”, gdy `notes` albo `guest_name` zaczyna się od
 * `[E2E]`. `notes` ustawia panel (API i formularz „Nowa wizyta”), `guest_name`
 * portal gościa, bo formularz rezerwacji nie ma pola uwag. Seed
 * (`scripts/seed-test.ts`) nie tworzy wizyt, a ręcznie umówiona wizyta nie ma
 * tego prefiksu, więc teardown jej nie dotknie.
 *
 * Moduł bez importów aplikacji ("@/…"): ładuje go Playwright i Vitest.
 */
import * as fs from "fs";
import { parseEnv } from "util";
import postgres, { type Sql } from "postgres";
import {
  checkSeedClientOptions,
  checkSeedTarget,
  type SeedGuardContext,
  verifySeedServerIdentities,
} from "../scripts/seed-host-guard";

export const E2E_MARKER = "[E2E]";

export const CLEANUP_GUARD_CONTEXT: SeedGuardContext = { subject: "teardown E2E", varName: "POSTGRES_URL" };

/**
 * Adres bazy serwera testów: `POSTGRES_URL` z procesu, a bez niego z `.env.local`.
 * Z pliku brany jest WYŁĄCZNIE `POSTGRES_URL`; reszta nie trafia do `process.env`
 * (np. `STRIPE_SECRET_KEY` zmieniłby zachowanie specu zadatku).
 */
/** Zmienne, które czyta teardown (zgodne z `process.env`). */
export type CleanupEnv = { readonly [key: string]: string | undefined };

export function resolveCleanupUrl(env: CleanupEnv, envLocalPath: string): string | undefined {
  const fromEnv = env.POSTGRES_URL?.trim();
  if (fromEnv) return fromEnv;
  if (!fs.existsSync(envLocalPath)) return undefined;
  return parseEnv(fs.readFileSync(envLocalPath, "utf8")).POSTGRES_URL?.trim() || undefined;
}

/** Hosty, na których teardown kasuje dane E2E: lokalny Docker i service container CI. */
export const CLEANUP_ALLOWED_HOSTS: readonly string[] = ["localhost", "127.0.0.1"];

/**
 * Bazy, na których teardown kasuje dane E2E. Jawna lista, bez wzorców:
 * `pos_dev` to baza z `docker-compose.yml` i z obu jobów E2E w
 * `.github/workflows/quality-gate.yml` (`POSTGRES_DB: pos_dev`).
 */
export const CLEANUP_ALLOWED_DATABASES: readonly string[] = ["pos_dev"];

export type CleanupDecision = { run: true } | { run: false; reason: string };

/**
 * Czy teardown ma w ogóle sprzątać (decyzja przed połączeniem, bez sieci).
 * Poza listą hostów albo baz: pominięcie z powodem, bez DELETE i bez błędu.
 * Powód nie zawiera adresu, hosta, nazwy bazy ani danych logowania — tylko listy dozwolone.
 * Cel z listy przechodzi dalej przez pełny strażnik (`guardedCleanupClient`), który
 * przy czymkolwiek podejrzanym (np. niejednoznaczny host, Neon, inna baza po stronie
 * serwera) rzuca błąd, więc przebieg jest czerwony.
 */
export function decideCleanupTarget(url: string | undefined): CleanupDecision {
  const skip = (why: string): CleanupDecision => ({ run: false, reason: `sprzątanie E2E pominięte: ${why}` });
  if (!url?.trim()) return skip("brak POSTGRES_URL");
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return skip("POSTGRES_URL nieczytelny");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    return skip("POSTGRES_URL nie jest adresem postgres(ql)://");
  }
  if (!CLEANUP_ALLOWED_HOSTS.includes(parsed.hostname.toLowerCase())) {
    return skip(`host spoza listy (${CLEANUP_ALLOWED_HOSTS.join(", ")})`);
  }
  let database: string;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    return skip("nieczytelna nazwa bazy");
  }
  if (!CLEANUP_ALLOWED_DATABASES.includes(database)) {
    return skip(`baza spoza listy (${CLEANUP_ALLOWED_DATABASES.join(", ")})`);
  }
  return { run: true };
}

/**
 * Klient postgres.js po trzech etapach strażnika seeda (napis URL → hosty
 * wyliczone przez postgres.js → tożsamość serwera), zanim padnie pierwszy zapis.
 * Odmowa = wyjątek z powodem; komunikat bez URL i poświadczeń.
 */
export async function guardedCleanupClient(url: string | undefined, env: CleanupEnv): Promise<Sql> {
  const target = checkSeedTarget(url, { VERCEL_ENV: env.VERCEL_ENV }, CLEANUP_GUARD_CONTEXT);
  if (!target.ok) throw new Error(`[e2e-cleanup] Odmowa: ${target.reason}`);
  const sql = postgres(url!, { prepare: false, max: 1, connect_timeout: 5, onnotice: () => {} });
  const client = checkSeedClientOptions(sql.options, CLEANUP_GUARD_CONTEXT);
  if (!client.ok) {
    await sql.end({ timeout: 0 });
    throw new Error(`[e2e-cleanup] Odmowa: ${client.reason}`);
  }
  const server = await verifySeedServerIdentities([sql], CLEANUP_GUARD_CONTEXT);
  if (!server.ok) throw new Error(`[e2e-cleanup] Odmowa: ${server.reason}`);
  return sql;
}

/** Uwagi wizyty z panelu: `[E2E] <opis>`. */
export function e2eNotes(label: string): string {
  return `${E2E_MARKER} ${label}`;
}

/** Imię gościa z portalu: `[E2E] <imię>`. */
export function e2eGuestName(name: string): string {
  return `${E2E_MARKER} ${name}`;
}

/** Imię pracownika zakładanego przez E2E: `[E2E] <imię>` (samo `[E2E]`, gdy `name` puste). */
export function e2eEmployeeFirstName(name = ""): string {
  return name ? `${E2E_MARKER} ${name}` : E2E_MARKER;
}

/** Salon seeda (`scripts/seed-test.ts`) — jedyny, w którym E2E zakładają wizyty i pracowników. */
export const E2E_SALON_ID = "00000000-0000-4000-8000-000000000001";

/** Nazwa obiektu prywatnego magazynu (`<uuid salonu>/<uuid>.<jpg|png|webp>`), jak CHECK w 0036. */
const PRIVATE_OBJECT_NAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

/**
 * Usuwa pliki zdjęć wizyt E2E z lokalnego magazynu prywatnego (`.data/private`,
 * `src/lib/storage-private.ts`). E2E nie zapisują do zasobnika GCS: przy
 * `STORAGE_DRIVER=gcs` sprzątanie odmawia (transakcja wycofana, nic nie znika),
 * zamiast usunąć wiersz i zostawić obiekt w chmurze.
 */
export function removeLocalPrivateObjects(objectNames: readonly string[], cwd: string = process.cwd()): void {
  if (process.env.STORAGE_DRIVER === "gcs") {
    throw new Error("[e2e-cleanup] Odmowa: zdjęcia wizyt E2E przy STORAGE_DRIVER=gcs — usuń je przez repozytorium zdjęć");
  }
  // Bez modułu `path` (zamknięta lista importów teardownu); nazwa sprawdzona wzorcem powyżej,
  // więc nie zawiera `..` ani innych znaków ścieżki poza jednym ukośnikiem salonu.
  const dir = `${cwd}/.data/private`;
  for (const name of objectNames) {
    if (!PRIVATE_OBJECT_NAME_RE.test(name)) throw new Error("[e2e-cleanup] nieprawidłowa nazwa obiektu zdjęcia");
    fs.rmSync(`${dir}/${name}`, { force: true });
  }
}

export type PurgeResult = { deleted: number; untouchedBefore: number; untouchedAfter: number };

/**
 * Usuwa wizyty ze znacznikiem w podanych salonach, w jednej transakcji.
 * Zależne wiersze znikają kaskadą FK (`deposit_payments`, `appointment_materials`,
 * `treatment_history`, `product_usage`, `employee_commissions`, `fiscal_receipts`).
 * Cztery FK mają `on delete set null` — te wiersze zostają z pustym odnośnikiem:
 * opinie (`reviews.appointment_id`), lista oczekujących
 * (`waiting_list.existing_appointment_id`), transakcje lojalnościowe
 * (`loyalty_transactions.appointment_id`), faktury (`invoices.appointment_id`).
 *
 * Bezpiecznik niezależny od filtra DELETE: przed i po usunięciu liczy wizyty
 * BEZ znacznika w całej tabeli. Jeśli liczba się zmieni (np. ktoś zgubi filtr
 * znacznika), transakcja jest wycofywana i funkcja rzuca błąd.
 * Granica: bezpiecznik pilnuje tylko filtra znacznika. Utraty zakresu salonu
 * (usunięcie oznaczonych wizyt innego salonu) nie wykrywa — pilnuje go
 * wyłącznie asercja testu `__tests__/pg/e2e-cleanup.pg.test.ts`.
 *
 * Zdjęcia wizyt ze znacznikiem (`visit_photos`, klucz NO ACTION) znikają w tej samej
 * transakcji przed wizytami: plik w `.data/private`, potem wiersz.
 *
 * Znacznik dotyczy treści, nie pochodzenia: ręcznie umówiona wizyta w lokalnej
 * bazie z notatką albo imieniem gościa zaczynającym się od `[E2E]` też zniknie.
 */
export async function purgeE2eAppointments(sql: Sql, salonIds: readonly string[]): Promise<PurgeResult> {
  if (salonIds.length === 0) throw new Error("[e2e-cleanup] brak salonów do sprzątania");
  // REPEATABLE READ: oba liczenia widzą ten sam stan, więc wizyta zapisana w tym
  // czasie przez kogoś innego nie wywoła fałszywego alarmu.
  return sql.begin("isolation level repeatable read", async (txSql) => {
    // TransactionSql w typach postgres.js gubi sygnaturę wywołania (Omit) — w runtime jest wywoływalna
    // (ten sam zabieg co w __tests__/pg/deposit-confirmation.pg.test.ts).
    const tx = txSql as unknown as Sql;
    const unmarked = async () => {
      const [row] = await tx<{ n: number }[]>`
        select count(*)::int as n from appointments
        where not (starts_with(coalesce(notes, ''), ${E2E_MARKER})
                or starts_with(coalesce(guest_name, ''), ${E2E_MARKER}))`;
      return row!.n;
    };
    const untouchedBefore = await unmarked();
    // Zdjęcia wizyt (0036, NO ACTION): bez tego DELETE wizyty ze zdjęciem kończy się 23503.
    // Obiekt (plik lokalnego magazynu prywatnego), potem wiersz — jak repozytorium zdjęć.
    const photos = await tx<{ id: string; object_name: string }[]>`
      select vp.id, vp.object_name from visit_photos vp
      join appointments a on a.id = vp.appointment_id and a.salon_id = vp.salon_id
      where a.salon_id = any(${salonIds as string[]}::uuid[])
        and (starts_with(coalesce(a.notes, ''), ${E2E_MARKER})
          or starts_with(coalesce(a.guest_name, ''), ${E2E_MARKER}))`;
    if (photos.length > 0) {
      removeLocalPrivateObjects(photos.map((p) => p.object_name));
      await tx`delete from visit_photos where id = any(${photos.map((p) => p.id)}::uuid[])`;
    }
    const deleted = await tx`
      delete from appointments
      where salon_id = any(${salonIds as string[]}::uuid[])
        and (starts_with(coalesce(notes, ''), ${E2E_MARKER})
          or starts_with(coalesce(guest_name, ''), ${E2E_MARKER}))
      returning id`;
    const untouchedAfter = await unmarked();
    if (untouchedAfter !== untouchedBefore) {
      throw new Error(
        `[e2e-cleanup] wycofano: usunięcie dotknęło wizyt bez znacznika ${E2E_MARKER} ` +
          `(przed ${untouchedBefore}, po ${untouchedAfter})`
      );
    }
    return { deleted: deleted.length, untouchedBefore, untouchedAfter };
  });
}

export type EmployeePurgeResult = PurgeResult & { appointmentsBefore: number; appointmentsAfter: number };

/**
 * Usuwa pracowników ze znacznikiem (`first_name` albo `last_name` zaczyna się od
 * `[E2E]`) w podanych salonach, w jednej transakcji (#199). API nie ma `DELETE`
 * pracownika, więc sprzątanie zostaje po stronie testów.
 *
 * FK do `employees`: kaskadą znikają wizyty (`appointments`), blokady czasu,
 * przypisania i ceny usług, grafiki, prowizje; `set null` mają zdjęcia galerii,
 * opinie i lista oczekujących. Kaskada na wizyty jest groźna, dlatego bezpiecznik
 * liczy dwie rzeczy w całych tabelach, przed i po usunięciu:
 *  - pracowników bez znacznika (zgubiony filtr znacznika),
 *  - wizyty bez znacznika (oznaczony pracownik z prawdziwą wizytą — kaskada
 *    zabrałaby wizytę razem z nim).
 * Zmiana którejkolwiek liczby = ROLLBACK i błąd. Wizyty ze znacznikiem usuwa
 * wcześniej `purgeE2eAppointments`; teardown woła je w tej kolejności.
 * Granica jak przy wizytach: utraty zakresu salonu bezpiecznik nie wykrywa.
 */
export async function purgeE2eEmployees(sql: Sql, salonIds: readonly string[]): Promise<EmployeePurgeResult> {
  if (salonIds.length === 0) throw new Error("[e2e-cleanup] brak salonów do sprzątania");
  return sql.begin("isolation level repeatable read", async (txSql) => {
    const tx = txSql as unknown as Sql;
    const unmarkedEmployees = async () => {
      const [row] = await tx<{ n: number }[]>`
        select count(*)::int as n from employees
        where not (starts_with(first_name, ${E2E_MARKER}) or starts_with(last_name, ${E2E_MARKER}))`;
      return row!.n;
    };
    const unmarkedAppointments = async () => {
      const [row] = await tx<{ n: number }[]>`
        select count(*)::int as n from appointments
        where not (starts_with(coalesce(notes, ''), ${E2E_MARKER})
                or starts_with(coalesce(guest_name, ''), ${E2E_MARKER}))`;
      return row!.n;
    };
    const untouchedBefore = await unmarkedEmployees();
    const appointmentsBefore = await unmarkedAppointments();
    const deleted = await tx`
      delete from employees
      where salon_id = any(${salonIds as string[]}::uuid[])
        and (starts_with(first_name, ${E2E_MARKER}) or starts_with(last_name, ${E2E_MARKER}))
      returning id`;
    const untouchedAfter = await unmarkedEmployees();
    const appointmentsAfter = await unmarkedAppointments();
    if (untouchedAfter !== untouchedBefore || appointmentsAfter !== appointmentsBefore) {
      throw new Error(
        `[e2e-cleanup] wycofano: usunięcie pracowników ${E2E_MARKER} dotknęło danych bez znacznika ` +
          `(pracownicy ${untouchedBefore} → ${untouchedAfter}, wizyty ${appointmentsBefore} → ${appointmentsAfter})`
      );
    }
    return { deleted: deleted.length, untouchedBefore, untouchedAfter, appointmentsBefore, appointmentsAfter };
  });
}