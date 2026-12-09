/**
 * Import klientek — wywołania tras z przeglądarki (kroki 4–6, historia
 * i akceptacja umowy powierzenia w kroku 1).
 *
 * Odpowiedzi rozpoznajemy po polu `code` (a dopiero potem po statusie), bo
 * jeden status niesie różne przypadki: 403 `DPA_REQUIRED` ≠ 403
 * `SALON_READ_ONLY`, 409 `CLIENT_LIMIT` ≠ 409 `IMPORT_BUSY`. Teksty dla salonu
 * są stałe (`review-texts.ts`); z odpowiedzi bierzemy liczby, kody, nazwy pól
 * i numery wierszy, nigdy wartości z pliku. Jedyny tekst z serwera to `error`
 * przy 403 `SALON_READ_ONLY`: stały komunikat o stanie subskrypcji (np. koniec
 * okresu próbnego), bez danych klientek. Nic tu nie loguje.
 *
 * Zapis i cofnięcie idą przez `mutationFetch` (token CSRF).
 */
import { mutationFetch } from "@/lib/api-client";
import { DPA_ACCEPTANCE_URL, DPA_NOT_PUBLISHED_CODE, DPA_VERSION_MISMATCH_CODE } from "@/lib/legal/dpa-acceptance";
import { buildExistingClientKeys, type ExistingClientKeys } from "./normalize";
import type { SubmitErrorKind, RevertErrorKind } from "./review-texts";
import type { ImportClient } from "./rows";

export const IMPORT_URL = "/api/clients/import";
export const IMPORT_KEYS_URL = "/api/clients/import/keys";
export const IMPORT_HISTORY_URL = "/api/clients/imports";

type Json = Record<string, unknown>;

async function readJson(res: Response): Promise<Json | null> {
  const body: unknown = await res.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Json) : null;
}

function codeOf(body: Json | null): string | null {
  return typeof body?.code === "string" ? body.code : null;
}

function retryAfterSeconds(res: Response): number | null {
  const n = Number(res.headers.get("retry-after"));
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isIntOrNull = (v: unknown): v is number | null => v === null || isInt(v);

// ── Klucze kartoteki (GET /api/clients/import/keys) ─────────────────────────

export type ImportKeysOutcome =
  | { kind: "ok"; keys: ExistingClientKeys }
  | { kind: "dpaRequired"; /** Akceptacja dotyczy starszej wersji umowy (`dpaState: "outdated"`). */ outdated: boolean }
  | { kind: "readOnly" }
  | { kind: "error" };

/** Klucze do podglądu i stan bramek (200 / 403 po `code` / reszta = błąd). */
export async function fetchImportKeys(signal?: AbortSignal): Promise<ImportKeysOutcome> {
  const res = await fetch(IMPORT_KEYS_URL, { signal: signal ?? null, cache: "no-store" });
  const body = await readJson(res);
  if (res.ok) {
    const data = body?.data as { phones?: unknown; emails?: unknown } | undefined;
    const phones = Array.isArray(data?.phones) ? data.phones.filter((p): p is string => typeof p === "string") : null;
    const emails = Array.isArray(data?.emails) ? data.emails.filter((e): e is string => typeof e === "string") : null;
    if (!phones || !emails) return { kind: "error" };
    // Klucze są już znormalizowane przez serwer; zbiory budujemy wprost.
    return { kind: "ok", keys: { phones: new Set(phones), emails: new Set(emails) } };
  }
  if (res.status === 403) {
    const code = codeOf(body);
    // Tekst dla salonu wybiera ekran ze stałych; z serwera bierzemy tylko stan.
    if (code === "DPA_REQUIRED") return { kind: "dpaRequired", outdated: body?.dpaState === "outdated" };
    if (code === "SALON_READ_ONLY") return { kind: "readOnly" };
  }
  return { kind: "error" };
}

// ── Akceptacja umowy powierzenia (POST /api/legal/dpa-acceptance) ───────────

export type DpaAcceptOutcome =
  | { kind: "ok" }
  /** 409: umowa zmieniła się od otwarcia ekranu — bieżąca wersja i odnośnik z serwera. */
  | { kind: "versionChanged"; version: string; href: string }
  /** 403 `SALON_READ_ONLY` albo 409 `DPA_NOT_PUBLISHED`: stan bramek do odświeżenia. */
  | { kind: "refused" }
  | { kind: "error" };

/** Zapis akceptacji wersji pokazanej na ekranie (serwer zapisuje swoją bieżącą). */
export async function acceptDpa(version: string): Promise<DpaAcceptOutcome> {
  const res = await mutationFetch(DPA_ACCEPTANCE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version }),
  });
  const body = await readJson(res);
  if (res.ok) return body?.success === true ? { kind: "ok" } : { kind: "error" };
  const code = codeOf(body);
  if (res.status === 409 && code === DPA_VERSION_MISMATCH_CODE) {
    const next = body?.dpaVersion;
    const href = body?.dpaHref;
    if (typeof next === "string" && next.length > 0 && typeof href === "string" && href.startsWith("/") && !href.startsWith("//")) {
      return { kind: "versionChanged", version: next, href };
    }
    return { kind: "error" };
  }
  if ((res.status === 403 && code === "SALON_READ_ONLY") || (res.status === 409 && code === DPA_NOT_PUBLISHED_CODE)) {
    return { kind: "refused" };
  }
  return { kind: "error" };
}

/** Pusta kartoteka (np. w testach bez kluczy). */
export const NO_EXISTING_KEYS: ExistingClientKeys = buildExistingClientKeys([]);

// ── Zapis (POST /api/clients/import) ────────────────────────────────────────

export interface ImportPayload {
  clientRequestId: string;
  source: "csv" | "xlsx" | "vcf" | "paste";
  rowsTotal: number;
  statementVersion: string;
  notesStatement: boolean;
  clients: ImportClient[];
}

/** Wynik 200. Numery w `rejectedRows` to pozycje w żądaniu (od 1), nie wiersze pliku. */
export interface ImportResult {
  importId: string;
  added: number;
  duplicates: number;
  duplicateByName: number | null;
  rejected: number;
  notesSkipped: number | null;
  rejectedRows: { row: number; code: string }[];
  replayed: boolean;
  revertedAt: string | null;
}

export interface ImportIssue {
  row: number | null;
  field: string | null;
  code: string;
}

export type ImportSubmitOutcome =
  | { kind: "ok"; result: ImportResult }
  | {
      kind: "error";
      error: SubmitErrorKind;
      /** Tylko przy `SALON_READ_ONLY`: komunikat serwera dla stanu subskrypcji. */
      serverMessage: string | null;
      retryAfterSeconds: number | null;
      issues: ImportIssue[];
      /** Ponowienie z tym samym `clientRequestId` ma sens (serwer nic nie zapisał albo nie wiemy). */
      retryable: boolean;
    };

function parseResult(data: unknown): ImportResult | null {
  if (typeof data !== "object" || data === null) return null;
  const d = data as Json;
  if (
    typeof d.importId !== "string" ||
    !isInt(d.added) ||
    !isInt(d.duplicates) ||
    !isIntOrNull(d.duplicateByName) ||
    !isInt(d.rejected) ||
    !isIntOrNull(d.notesSkipped) ||
    typeof d.replayed !== "boolean"
  ) {
    return null;
  }
  const rejectedRows = Array.isArray(d.rejectedRows)
    ? d.rejectedRows.flatMap((r: unknown) => {
        const row = (r as Json | null)?.row;
        const code = (r as Json | null)?.code;
        return isInt(row) && typeof code === "string" ? [{ row, code }] : [];
      })
    : [];
  return {
    importId: d.importId,
    added: d.added,
    duplicates: d.duplicates,
    duplicateByName: d.duplicateByName,
    rejected: d.rejected,
    notesSkipped: d.notesSkipped,
    rejectedRows,
    replayed: d.replayed,
    revertedAt: typeof d.revertedAt === "string" ? d.revertedAt : null,
  };
}

function parseIssues(body: Json | null): ImportIssue[] {
  if (!Array.isArray(body?.issues)) return [];
  return body.issues.flatMap((i: unknown) => {
    const o = i as Json | null;
    if (typeof o?.code !== "string") return [];
    return [
      {
        row: isInt(o.row) ? o.row : null,
        field: typeof o.field === "string" ? o.field : null,
        code: o.code,
      },
    ];
  });
}

const SUBMIT_CODES: Record<string, SubmitErrorKind> = {
  DPA_REQUIRED: "DPA_REQUIRED",
  SALON_READ_ONLY: "SALON_READ_ONLY",
  CLIENT_LIMIT: "CLIENT_LIMIT",
  IMPORT_BUSY: "IMPORT_BUSY",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  IMPORT_DAILY_LIMIT: "IMPORT_DAILY_LIMIT",
  INVALID_IMPORT: "INVALID_IMPORT",
};

/**
 * Kod błędu: najpierw `code` z treści, potem status (413/429 mogą przyjść bez
 * treści, np. z proxy). 429 bez `code` to nie musi być limit dobowy, więc
 * dostaje ogólny tekst bez liczby (recenzja #693, Mila U-2).
 */
function submitErrorKind(status: number, code: string | null): SubmitErrorKind {
  const byCode = code ? SUBMIT_CODES[code] : undefined;
  if (byCode) return byCode;
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status === 429) return "TOO_MANY_REQUESTS";
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  return "SERVER";
}

const RETRYABLE: ReadonlySet<SubmitErrorKind> = new Set(["IMPORT_BUSY", "TOO_MANY_REQUESTS", "NETWORK", "SERVER"]);

export async function postClientImport(payload: ImportPayload): Promise<ImportSubmitOutcome> {
  let res: Response;
  try {
    res = await mutationFetch(IMPORT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { kind: "error", error: "NETWORK", serverMessage: null, retryAfterSeconds: null, issues: [], retryable: true };
  }
  const body = await readJson(res);
  if (res.ok) {
    const result = parseResult(body?.data);
    if (result) return { kind: "ok", result };
    return { kind: "error", error: "SERVER", serverMessage: null, retryAfterSeconds: null, issues: [], retryable: true };
  }
  const error = submitErrorKind(res.status, codeOf(body));
  return {
    kind: "error",
    error,
    serverMessage: error === "SALON_READ_ONLY" && typeof body?.error === "string" ? body.error : null,
    retryAfterSeconds: retryAfterSeconds(res),
    issues: error === "INVALID_IMPORT" ? parseIssues(body) : [],
    retryable: RETRYABLE.has(error),
  };
}

// ── Historia i cofnięcie (GET /api/clients/imports, DELETE …/[id]) ──────────

export interface ImportHistoryItem {
  id: string;
  createdAt: string;
  source: string;
  rowsTotal: number;
  added: number;
  duplicates: number;
  rejected: number;
  revertedAt: string | null;
  reverted: number | null;
  revertableUntil: string;
  canRevert: boolean;
}

function parseHistoryItem(v: unknown): ImportHistoryItem | null {
  const d = v as Json | null;
  if (
    typeof d?.id !== "string" ||
    typeof d.createdAt !== "string" ||
    typeof d.source !== "string" ||
    !isInt(d.rowsTotal) ||
    !isInt(d.added) ||
    !isInt(d.duplicates) ||
    !isInt(d.rejected) ||
    !isIntOrNull(d.reverted) ||
    typeof d.revertableUntil !== "string" ||
    typeof d.canRevert !== "boolean"
  ) {
    return null;
  }
  return {
    id: d.id,
    createdAt: d.createdAt,
    source: d.source,
    rowsTotal: d.rowsTotal,
    added: d.added,
    duplicates: d.duplicates,
    rejected: d.rejected,
    revertedAt: typeof d.revertedAt === "string" ? d.revertedAt : null,
    reverted: d.reverted,
    revertableUntil: d.revertableUntil,
    canRevert: d.canRevert,
  };
}

/** Historia paczek albo null przy błędzie (sieć, status, kształt odpowiedzi). */
export async function fetchImportHistory(signal?: AbortSignal): Promise<ImportHistoryItem[] | null> {
  try {
    const res = await fetch(IMPORT_HISTORY_URL, { signal: signal ?? null, cache: "no-store" });
    if (!res.ok) return null;
    const body = await readJson(res);
    if (!Array.isArray(body?.data)) return null;
    const items = body.data.map(parseHistoryItem);
    return items.every((i): i is ImportHistoryItem => i !== null) ? items : null;
  } catch {
    return null;
  }
}

export type RevertOutcome =
  | { kind: "ok"; reverted: number; kept: number }
  | { kind: "error"; error: RevertErrorKind; retryAfterSeconds: number | null };

const REVERT_CODES: Record<string, RevertErrorKind> = {
  ALREADY_REVERTED: "ALREADY_REVERTED",
  REVERT_EXPIRED: "REVERT_EXPIRED",
  IMPORT_BUSY: "IMPORT_BUSY",
  IMPORT_NOT_FOUND: "IMPORT_NOT_FOUND",
};

export async function revertClientImport(importId: string): Promise<RevertOutcome> {
  let res: Response;
  try {
    res = await mutationFetch(`${IMPORT_HISTORY_URL}/${encodeURIComponent(importId)}`, { method: "DELETE" });
  } catch {
    return { kind: "error", error: "NETWORK", retryAfterSeconds: null };
  }
  const body = await readJson(res);
  if (res.ok) {
    const data = body?.data as Json | undefined;
    if (isInt(data?.reverted) && isInt(data?.kept)) return { kind: "ok", reverted: data.reverted, kept: data.kept };
    return { kind: "error", error: "SERVER", retryAfterSeconds: null };
  }
  const code = codeOf(body);
  const byCode = code ? REVERT_CODES[code] : undefined;
  const error: RevertErrorKind =
    byCode ??
    (res.status === 401
      ? "UNAUTHORIZED"
      : res.status === 403
        ? "FORBIDDEN"
        : res.status === 404
          ? "IMPORT_NOT_FOUND"
          : "SERVER");
  return { kind: "error", error, retryAfterSeconds: retryAfterSeconds(res) };
}
