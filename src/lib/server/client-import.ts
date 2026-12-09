/**
 * Import listy klientek po stronie serwera (spec „Przeprowadzka”, sekcja 10;
 * decyzje Ethana E-2…E-7 i „Duplikaty bez kontaktu”).
 *
 * Trasy `POST /api/clients/import` i `GET /api/clients/import/keys` tylko
 * wołają ten moduł. Dane salonu wyłącznie przez `forSalon(salonId).raw`
 * z jawnym `eq(salonId)`; `salonId` zawsze z sesji.
 *
 * Prywatność: błędy walidacji niosą tylko numer wiersza, nazwę pola z zamkniętej
 * listy i kod — nigdy wartości ani issues Zod (mogą zawierać wejście). Klucze
 * kartoteki i imiona nie wychodzą do logów.
 */
import { and, count, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  IMPORT_LIMITS,
  buildExistingClientKeys,
  contactlessNameKey,
  emailDedupKey,
  phoneDedupKey,
} from "@/lib/client-import/normalize";
import type { RawImportRow } from "@/lib/client-import/columns";
import { requiredLegalVersions } from "@/lib/legal/acceptance";
import { IMPORT_STATEMENT_VERSION } from "@/lib/client-import/review-texts";
import { classifyImportRows, type ImportClient, type ImportRowError } from "@/lib/client-import/rows";
import { CLIENT_IMPORT_SOURCES, clientImports, clients, legalAcceptances } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";

/** Treść żądania importu: najwyżej 4 MB (sekcja 6; 2000 × ok. 1,7 kB). */
export const IMPORT_BODY_MAX_BYTES = 4 * 1024 * 1024;
/** Importy na salon w ostatnich 24 h (liczone z `client_imports`); ta sama liczba w tekście ekranu. */
export const IMPORT_DAILY_LIMIT = IMPORT_LIMITS.dailyImports;
/** Najwięcej kart w salonie po imporcie (do czasu stronicowania kartoteki); ta sama liczba w tekście ekranu. */
export const SALON_CLIENT_LIMIT = IMPORT_LIMITS.salonMaxClients;
/** Wiersze w jednym INSERT do `clients` (limit parametrów Postgresa). */
export const IMPORT_INSERT_BATCH = 500;
/** Najdłuższy napis telefonu przyjmowany przed normalizacją. */
export const IMPORT_PHONE_MAX_LENGTH = 64;
/** Ile pozycji błędów walidacji zwraca odpowiedź 400. */
export const IMPORT_MAX_ISSUES = 50;

export const DPA_REQUIRED_CODE = "DPA_REQUIRED";
export const CLIENT_LIMIT_CODE = "CLIENT_LIMIT";
export const IMPORT_DAILY_LIMIT_CODE = "IMPORT_DAILY_LIMIT";
export const IMPORT_INVALID_CODE = "INVALID_IMPORT";
export const IMPORT_TOO_LARGE_CODE = "PAYLOAD_TOO_LARGE";
/** Blokada salonu zajęta dłużej niż `IMPORT_LOCK_TIMEOUT` (55P03) — import albo cofnięcie trwa. */
export const IMPORT_BUSY_CODE = "IMPORT_BUSY";
/** Najdłuższe czekanie na blokadę salonu, potem 409 `IMPORT_BUSY` (nie trzymamy połączenia z puli). */
export const IMPORT_LOCK_TIMEOUT = "5s";
/** `Retry-After` przy `IMPORT_BUSY` (sekundy). */
export const IMPORT_BUSY_RETRY_AFTER_SECONDS = 5;

/**
 * Bajt NUL (kod 0): Postgres nie przyjmie go w kolumnie `text`, więc bez tej
 * reguły jeden zepsuty wiersz (np. z eksportu UTF-16 czytanego jako UTF-8)
 * dawał 500 dla całego importu. Teraz 400 `INVALID` z numerem wiersza
 * i nazwą pola (recenzja #691, Leo N1).
 */
const NUL_CHAR = String.fromCharCode(0);
const text = (max: number) => z.string().trim().max(max).refine((s) => !s.includes(NUL_CHAR));
const optionalText = (max: number) => text(max).nullable().optional();

/** Jedna klientka: wyłącznie pięć pól (`allergies`, zgody, `salonId` itd. → 400). */
export const importClientSchema = z.strictObject({
  firstName: text(IMPORT_LIMITS.nameMaxLength),
  lastName: optionalText(IMPORT_LIMITS.nameMaxLength),
  phone: optionalText(IMPORT_PHONE_MAX_LENGTH),
  email: optionalText(IMPORT_LIMITS.emailMaxLength),
  notes: optionalText(IMPORT_LIMITS.notesMaxLength),
});

/** Treść `POST /api/clients/import` (`.strict()` na każdym poziomie). */
export const clientImportRequestSchema = z.strictObject({
  clientRequestId: z.uuid(),
  source: z.enum(CLIENT_IMPORT_SOURCES),
  rowsTotal: z.int().min(0).max(IMPORT_LIMITS.maxRows),
  /**
   * Tylko bieżąca wersja brzmienia oświadczeń z kroku 5 — ta sama stała, którą
   * pokazuje ekran. Inna wartość → 400: ślad w `client_imports` ma dowodzić,
   * które brzmienie właścicielka zaznaczyła (recenzja #691, Ryan, warunek 3).
   */
  statementVersion: z.literal(IMPORT_STATEMENT_VERSION),
  notesStatement: z.boolean(),
  clients: z.array(importClientSchema).min(1).max(IMPORT_LIMITS.maxRows),
});

export type ClientImportRequest = z.output<typeof clientImportRequestSchema>;

export type ImportIssueCode =
  | "UNKNOWN_FIELD"
  | "TOO_LONG"
  | "TOO_MANY_ROWS"
  | "MISSING"
  | "INVALID"
  | "ROWS_TOTAL_TOO_SMALL"
  | "NOTES_WITHOUT_STATEMENT";

/** Błąd walidacji bez wartości: numer wiersza (od 1, kolejność w żądaniu), pole z listy, kod. */
export interface ImportIssue {
  row: number | null;
  field: string | null;
  code: ImportIssueCode;
}

const CLIENT_FIELDS: ReadonlySet<string> = new Set(Object.keys(importClientSchema.shape));
const META_FIELDS: ReadonlySet<string> = new Set(Object.keys(clientImportRequestSchema.shape));

function issueCode(issue: z.core.$ZodIssue): ImportIssueCode {
  switch (issue.code) {
    case "unrecognized_keys":
      return "UNKNOWN_FIELD";
    case "too_big":
      return issue.path.length === 1 && issue.path[0] === "clients" ? "TOO_MANY_ROWS" : "TOO_LONG";
    case "too_small":
      return "MISSING";
    default:
      return "INVALID";
  }
}

/** Issue Zod → pozycja bez wartości (nazwy nieznanych kluczy też nie wracają). */
function toImportIssue(issue: z.core.$ZodIssue): ImportIssue {
  const [head, index, field] = issue.path;
  const code = issueCode(issue);
  if (head === "clients" && typeof index === "number") {
    return {
      row: index + 1,
      field: code !== "UNKNOWN_FIELD" && typeof field === "string" && CLIENT_FIELDS.has(field) ? field : null,
      code,
    };
  }
  return {
    row: null,
    field: code !== "UNKNOWN_FIELD" && typeof head === "string" && META_FIELDS.has(head) ? head : null,
    code,
  };
}

export type ParsedImportRequest =
  | { ok: true; data: ClientImportRequest }
  | { ok: false; issues: ImportIssue[]; issueCount: number };

function fail(issues: ImportIssue[]): ParsedImportRequest {
  return { ok: false, issues: issues.slice(0, IMPORT_MAX_ISSUES), issueCount: issues.length };
}

/**
 * Walidacja treści importu. Ponad 2000 wierszy → od razu `TOO_MANY_ROWS`
 * (bez parsowania każdego wiersza). Po schemacie: `rowsTotal` nie mniejszy niż
 * liczba wierszy, notatki tylko przy `notesStatement: true`.
 */
export function parseClientImportRequest(body: unknown): ParsedImportRequest {
  if (
    typeof body === "object" &&
    body !== null &&
    Array.isArray((body as { clients?: unknown }).clients) &&
    (body as { clients: unknown[] }).clients.length > IMPORT_LIMITS.maxRows
  ) {
    return fail([{ row: null, field: "clients", code: "TOO_MANY_ROWS" }]);
  }

  const result = clientImportRequestSchema.safeParse(body);
  if (!result.success) return fail(result.error.issues.map(toImportIssue));

  const data = result.data;
  const issues: ImportIssue[] = [];
  if (data.rowsTotal < data.clients.length) {
    issues.push({ row: null, field: "rowsTotal", code: "ROWS_TOTAL_TOO_SMALL" });
  }
  if (!data.notesStatement) {
    data.clients.forEach((c, i) => {
      if (c.notes) issues.push({ row: i + 1, field: "notes", code: "NOTES_WITHOUT_STATEMENT" });
    });
  }
  return issues.length > 0 ? fail(issues) : { ok: true, data };
}

export type ImportBodyRead =
  | { ok: true; body: unknown }
  | { ok: false; reason: "tooLarge" | "invalidJson" };

/**
 * Czyta treść żądania najwyżej do `maxBytes`: zadeklarowany `Content-Length`
 * ponad limit → od razu `tooLarge`; bez nagłówka (albo z fałszywym) czytanie
 * przerywa się po przekroczeniu limitu. Błąd JSON → `invalidJson` (bez treści).
 */
export async function readImportBody(
  request: Request,
  maxBytes: number = IMPORT_BODY_MAX_BYTES
): Promise<ImportBodyRead> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "tooLarge" };
  if (!request.body) return { ok: false, reason: "invalidJson" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, reason: "tooLarge" };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return { ok: false, reason: "invalidJson" };
  }
}

/** Stan akceptacji umowy powierzenia salonu względem bieżącej wersji. */
export type DpaAcceptanceState = "current" | "outdated" | "missing";

/**
 * Stan akceptacji umowy powierzenia (`legal_acceptances`, `document = 'dpa'`, E-7).
 * Akceptacji w imporcie nie zbieramy (MVP; ścieżka: kontakt z pomocą).
 *
 * `current` tylko gdy jest wpis z bieżącą wersją DPA z rejestru dokumentów
 * (`requiredLegalVersions()`, ta sama wersja co przy zakupie planu). Wpisy
 * starszych wersji dają `outdated`, brak wpisów `missing`. Gdy rejestr nie
 * podaje bieżącej wersji (dokumenty nieopublikowane), nic nie jest `current`.
 */
export async function getDpaAcceptanceState(salonId: string): Promise<DpaAcceptanceState> {
  const rows = await forSalon(salonId).raw((tx) =>
    tx
      .select({ version: legalAcceptances.version })
      .from(legalAcceptances)
      .where(and(eq(legalAcceptances.salonId, salonId), eq(legalAcceptances.document, "dpa")))
  );
  if (rows.length === 0) return "missing";
  const required = requiredLegalVersions();
  if (required && rows.some((row) => row.version === required.dpa)) return "current";
  return "outdated";
}

/** Czy salon ma akceptację bieżącej wersji umowy powierzenia. */
export async function hasDpaAcceptance(salonId: string): Promise<boolean> {
  return (await getDpaAcceptanceState(salonId)) === "current";
}

/**
 * Znormalizowane klucze telefonów i e-maili kartoteki salonu do podglądu
 * (sekcja 5). Bez imion, bez id kart; posortowane, żeby kolejność nie zdradzała
 * kolejności zakładania kart.
 */
export async function readImportKeys(salonId: string): Promise<{ phones: string[]; emails: string[] }> {
  const rows = await forSalon(salonId).raw((tx) =>
    tx.select({ phone: clients.phone, email: clients.email }).from(clients).where(eq(clients.salonId, salonId))
  );
  const keys = buildExistingClientKeys(rows);
  return { phones: [...keys.phones].sort(), emails: [...keys.emails].sort() };
}

/**
 * Blokada doradcza importu salonu (sekcja 10, krok 6a): dwa importy jednego
 * salonu i cofnięcie idą po kolei. Zwalnia ją koniec transakcji.
 *
 * `lock_timeout` (LOCAL, do końca tej transakcji) obejmuje też czekanie na
 * blokadę doradczą: seria równoległych żądań jednego salonu nie zajmie puli
 * połączeń instancji (max 5) na dłużej niż 5 s. Przekroczenie → 55P03, transakcja
 * się wycofuje, trasa odpowiada 409 `IMPORT_BUSY` z `Retry-After` (recenzja #691, pkt 2).
 */
export async function lockSalonImports(tx: DbTx, salonId: string): Promise<void> {
  await tx.execute(sql.raw(`set local lock_timeout = '${IMPORT_LOCK_TIMEOUT}'`));
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('client-import:' || ${salonId}::text))`);
}

export interface ClientImportResult {
  importId: string;
  added: number;
  /** Duplikaty w pliku, w kartotece (telefon, e-mail) i po imieniu bez kontaktu. */
  duplicates: number;
  /** Podzbiór `duplicates`: wiersze bez kontaktu z kartą bez kontaktu o tym samym imieniu. Powtórka: null. */
  duplicateByName: number | null;
  rejected: number;
  /** Dodane karty, którym serwer zdjął notatkę (słowa o zdrowiu). Powtórka: null. */
  notesSkipped: number | null;
  /** Numery odrzuconych wierszy z kodem (bez wartości). Powtórka: pusta lista. */
  rejectedRows: { row: number; code: ImportRowError }[];
  /** true: ten sam `clientRequestId` był już zapisany — wynik pierwszego, nic nie dodano. */
  replayed: boolean;
  /** Powtórka paczki już cofniętej: czas cofnięcia (ekran nie pokaże wtedy „dodano N”). Inaczej null. */
  revertedAt: Date | null;
}

export type ClientImportOutcome =
  | { kind: "imported"; result: ClientImportResult }
  | { kind: "dailyLimit"; retryAfterSeconds: number }
  | { kind: "clientLimit"; existing: number; toAdd: number };

/** Karta kartoteki potrzebna do deduplikacji (dane nie opuszczają transakcji). */
interface ExistingCard {
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
}

/** Imiona kart bez klucza telefonu i e-maila (ta sama definicja „bez kontaktu” co dla wiersza). */
function contactlessNames(cards: readonly ExistingCard[]): Set<string> {
  const names = new Set<string>();
  for (const card of cards) {
    if (phoneDedupKey(card.phone) !== null || emailDedupKey(card.email) !== null) continue;
    const key = contactlessNameKey(card.firstName, card.lastName);
    if (key !== null) names.add(key);
  }
  return names;
}

/** Podział wierszy żądania na karty do zapisu i liczby (czysta funkcja). */
export function planClientImport(
  request: Pick<ClientImportRequest, "clients" | "notesStatement">,
  existingCards: readonly ExistingCard[]
): Omit<ClientImportResult, "importId" | "replayed" | "revertedAt"> & { toInsert: ImportClient[] } {
  const classified = classifyImportRows(
    request.clients.map((c, i) => {
      const row: RawImportRow = { rowNumber: i + 1, firstName: c.firstName };
      if (c.lastName) row.lastName = c.lastName;
      if (c.phone) row.phone = c.phone;
      if (c.email) row.email = c.email;
      if (c.notes) row.notes = c.notes;
      return row;
    }),
    {
      existing: buildExistingClientKeys(existingCards),
      includeNotes: request.notesStatement,
      notesOverflow: "invalid",
    }
  );
  const names = contactlessNames(existingCards);

  const toInsert: ImportClient[] = [];
  const rejectedRows: ClientImportResult["rejectedRows"] = [];
  let duplicates = 0;
  let duplicateByName = 0;
  let notesSkipped = 0;
  for (const row of classified.rows) {
    if (row.status === "invalid" || !row.client) {
      rejectedRows.push({ row: row.rowNumber, code: row.errors[0] ?? "missingFirstName" });
      continue;
    }
    if (row.status !== "ready") {
      duplicates += 1;
      continue;
    }
    if (row.keys.phone === null && row.keys.email === null) {
      const key = contactlessNameKey(row.client.firstName, row.client.lastName);
      if (key !== null && names.has(key)) {
        duplicates += 1;
        duplicateByName += 1;
        continue;
      }
    }
    if (row.warnings.includes("notesHealthSkipped")) notesSkipped += 1;
    toInsert.push(row.client);
  }
  return {
    toInsert,
    added: toInsert.length,
    duplicates,
    duplicateByName,
    rejected: rejectedRows.length,
    notesSkipped,
    rejectedRows,
  };
}

/**
 * Import w JEDNEJ transakcji `forSalon(salonId).raw` (sekcja 10, krok 6):
 * a. blokada doradcza salonu;
 * b. idempotencja po `(salon_id, client_request_id)` — powtórka zwraca wynik pierwszego;
 * c. limit dobowy (`dailyLimit`);
 * d. ponowna deduplikacja (telefon, e-mail, imię bez kontaktu) i filtr notatek;
 *    potem limit kart po imporcie (`clientLimit`) liczony z kart faktycznie dodawanych;
 * e. wiersz `client_imports`, potem karty partiami po 500 z `import_id` tej paczki.
 * Odmowa (c, d) nic nie zapisuje. Błąd w trakcie cofa całą transakcję.
 */
export async function runClientImport(input: {
  salonId: string;
  userId: string;
  request: ClientImportRequest;
}): Promise<ClientImportOutcome> {
  const { salonId, userId, request } = input;
  return forSalon(salonId).raw(async (tx): Promise<ClientImportOutcome> => {
    await lockSalonImports(tx, salonId);

    const [previous] = await tx
      .select({
        id: clientImports.id,
        addedCount: clientImports.addedCount,
        duplicateCount: clientImports.duplicateCount,
        rejectedCount: clientImports.rejectedCount,
        revertedAt: clientImports.revertedAt,
      })
      .from(clientImports)
      .where(and(eq(clientImports.salonId, salonId), eq(clientImports.clientRequestId, request.clientRequestId)))
      .limit(1);
    if (previous) {
      return {
        kind: "imported",
        result: {
          importId: previous.id,
          added: previous.addedCount,
          duplicates: previous.duplicateCount,
          duplicateByName: null,
          rejected: previous.rejectedCount,
          notesSkipped: null,
          rejectedRows: [],
          replayed: true,
          revertedAt: previous.revertedAt ?? null,
        },
      };
    }

    // Czas bazy (now()), nie zegar procesu.
    const [recent] = await tx
      .select({
        n: count(),
        retryAfter: sql<string | null>`ceil(extract(epoch from (min(${clientImports.createdAt}) + interval '24 hours' - now())))`,
      })
      .from(clientImports)
      .where(and(eq(clientImports.salonId, salonId), gt(clientImports.createdAt, sql`now() - interval '24 hours'`)));
    if (Number(recent?.n ?? 0) >= IMPORT_DAILY_LIMIT) {
      const seconds = Number(recent?.retryAfter);
      return { kind: "dailyLimit", retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 60 };
    }

    const existingCards: ExistingCard[] = await tx
      .select({ firstName: clients.firstName, lastName: clients.lastName, phone: clients.phone, email: clients.email })
      .from(clients)
      .where(eq(clients.salonId, salonId));
    const plan = planClientImport(request, existingCards);
    if (existingCards.length + plan.added > SALON_CLIENT_LIMIT) {
      return { kind: "clientLimit", existing: existingCards.length, toAdd: plan.added };
    }

    const [created] = await tx
      .insert(clientImports)
      .values({
        salonId,
        clientRequestId: request.clientRequestId,
        createdBy: userId,
        source: request.source,
        statementVersion: request.statementVersion,
        notesStatement: request.notesStatement,
        rowsTotal: request.rowsTotal,
        addedCount: plan.added,
        duplicateCount: plan.duplicates,
        rejectedCount: plan.rejected,
      })
      .returning({ id: clientImports.id });
    if (!created) throw new Error("client_imports: INSERT bez wiersza");

    for (let i = 0; i < plan.toInsert.length; i += IMPORT_INSERT_BATCH) {
      // Tylko pięć pól i paczka z tej transakcji; alergie, zgody i preferencje zostają puste.
      await tx.insert(clients).values(
        plan.toInsert.slice(i, i + IMPORT_INSERT_BATCH).map((c) => ({
          salonId,
          firstName: c.firstName,
          lastName: c.lastName,
          phone: c.phone,
          email: c.email,
          notes: c.notes,
          importId: created.id,
        }))
      );
    }

    return {
      kind: "imported",
      result: {
        importId: created.id,
        added: plan.added,
        duplicates: plan.duplicates,
        duplicateByName: plan.duplicateByName,
        rejected: plan.rejected,
        notesSkipped: plan.notesSkipped,
        rejectedRows: plan.rejectedRows,
        replayed: false,
        revertedAt: null,
      },
    };
  });
}
