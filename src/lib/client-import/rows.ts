/**
 * Import klientek — klasyfikacja wierszy i duplikaty.
 *
 * Czysta funkcja bez I/O, wspólna dla podglądu i serwera (spec
 * „Przeprowadzka”, sekcje 5–7 i 10). Wynik nie zawiera wartości w kodach
 * błędów i uwag — tylko numer wiersza i kod, żeby nic z danych klientki nie
 * trafiło do odpowiedzi błędu ani do logów.
 */
import type { RawImportRow } from "./columns";
import {
  IMPORT_LIMITS,
  containsHealthTerm,
  contactlessNameKey,
  normalizeImportEmail,
  normalizeImportPhone,
  type ExistingClientKeys,
} from "./normalize";

/**
 * Grupa wiersza:
 * - ready — do zapisu (z uwagami albo bez: „Gotowe” / „Z uwagą”);
 * - duplicateInFile — ten sam telefon albo e-mail co wcześniejszy wiersz pliku;
 * - duplicateExisting — telefon albo e-mail jest już w kartotece;
 * - invalid — „Do poprawy”, nie wchodzi do importu.
 */
export type ImportRowStatus = "ready" | "duplicateInFile" | "duplicateExisting" | "invalid";

export type ImportRowError =
  | "missingFirstName"
  | "firstNameTooLong"
  | "lastNameTooLong"
  | "unreadablePhone"
  | "notesTooLong";

export type ImportRowWarning =
  | "foreignPhone"
  | "noLastName"
  | "phoneSkipped"
  | "emailSkipped"
  | "noContact"
  | "notesHealthSkipped"
  | "notesTruncated"
  | "possibleDuplicate";

/** Pięć pól, które przyjmuje serwer (Zod `.strict()` w PR-4). */
export interface ImportClient {
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
}

/** Znormalizowane klucze duplikatów wiersza. */
export interface ImportRowKeys {
  phone: string | null;
  email: string | null;
}

export interface ImportRowResult {
  rowNumber: number;
  status: ImportRowStatus;
  /** Dane do zapisu; null tylko dla `invalid`. */
  client: ImportClient | null;
  keys: ImportRowKeys;
  errors: ImportRowError[];
  warnings: ImportRowWarning[];
  /** Dla `duplicateInFile`: numer wiersza, który zostaje. */
  duplicateOfRow: number | null;
}

export interface ClassifyOptions {
  /** Klucze kartoteki salonu (`buildExistingClientKeys`); brak = pusta kartoteka. */
  existing?: ExistingClientKeys;
  /** Właścicielka włączyła notatki i złożyła oświadczenie o notatkach. */
  includeNotes?: boolean;
  /**
   * Zbyt długa notatka: `truncate` (podgląd, z uwagą) albo `invalid`
   * (serwer odrzuca takie żądanie wcześniej, Zod → 400). Domyślnie `truncate`.
   */
  notesOverflow?: "truncate" | "invalid";
}

export interface ClassifiedImport {
  rows: ImportRowResult[];
  counts: Record<ImportRowStatus, number> & {
    /** Wiersze `ready` z co najmniej jedną uwagą („Z uwagą”). */
    readyWithWarnings: number;
    notesSkipped: number;
  };
}

const EMPTY_KEYS: ExistingClientKeys = { phones: new Set(), emails: new Set() };

function collapseSpaces(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function splitName(row: RawImportRow): { firstName: string; lastName: string } {
  const first = collapseSpaces(row.firstName);
  const last = collapseSpaces(row.lastName);
  if (first !== "" || last !== "") return { firstName: first, lastName: last };
  const full = collapseSpaces(row.fullName);
  const space = full.indexOf(" ");
  if (space === -1) return { firstName: full, lastName: "" };
  return { firstName: full.slice(0, space), lastName: full.slice(space + 1) };
}

/** Klasyfikuje jeden wiersz bez kontekstu duplikatów. */
function normalizeRow(
  row: RawImportRow,
  options: ClassifyOptions
): Omit<ImportRowResult, "status" | "duplicateOfRow"> & { invalid: boolean } {
  const errors: ImportRowError[] = [];
  const warnings: ImportRowWarning[] = [];
  const { firstName, lastName } = splitName(row);

  if (firstName === "") errors.push("missingFirstName");
  if (firstName.length > IMPORT_LIMITS.nameMaxLength) errors.push("firstNameTooLong");
  if (lastName.length > IMPORT_LIMITS.nameMaxLength) errors.push("lastNameTooLong");
  if (firstName !== "" && lastName === "") warnings.push("noLastName");

  const rawPhone = collapseSpaces(row.phone);
  const rawEmail = collapseSpaces(row.email);
  const phone = normalizeImportPhone(rawPhone);
  const email = normalizeImportEmail(rawEmail);

  if (rawPhone !== "" && !phone) {
    if (email) warnings.push("phoneSkipped");
    else errors.push("unreadablePhone");
  }
  if (phone?.foreign) warnings.push("foreignPhone");
  if (rawEmail !== "" && !email) warnings.push("emailSkipped");
  if (rawPhone === "" && !email) warnings.push("noContact");

  let notes: string | null = null;
  if (options.includeNotes) {
    const rawNotes = (row.notes ?? "").trim();
    if (rawNotes !== "") {
      // Filtr na całym tekście, przed obcięciem.
      if (containsHealthTerm(rawNotes)) {
        warnings.push("notesHealthSkipped");
      } else if (rawNotes.length > IMPORT_LIMITS.notesMaxLength) {
        if (options.notesOverflow === "invalid") {
          errors.push("notesTooLong");
        } else {
          notes = rawNotes.slice(0, IMPORT_LIMITS.notesMaxLength);
          warnings.push("notesTruncated");
        }
      } else {
        notes = rawNotes;
      }
    }
  }

  const invalid = errors.length > 0;
  return {
    rowNumber: row.rowNumber,
    client: invalid
      ? null
      : { firstName, lastName, phone: phone?.e164 ?? null, email, notes },
    keys: { phone: phone?.e164 ?? null, email },
    errors,
    warnings,
    invalid,
  };
}

/**
 * Dzieli wiersze na grupy: do zapisu, duplikat w pliku, już w kartotece,
 * do poprawy.
 *
 * Kolejność dla wiersza: błąd → kartoteka → wcześniejszy wiersz pliku.
 * Duplikat to ten sam znormalizowany telefon ALBO ten sam e-mail. Klucze
 * rejestrują tylko wiersze do zapisu, więc zostaje pierwszy poprawny wiersz.
 * Wiersz bez kontaktu z tym samym imieniem i nazwiskiem co wcześniejszy
 * dostaje tylko uwagę „possibleDuplicate” (MVP nie scala danych).
 */
export function classifyImportRows(
  rows: ReadonlyArray<RawImportRow>,
  options: ClassifyOptions = {}
): ClassifiedImport {
  const existing = options.existing ?? EMPTY_KEYS;
  const filePhones = new Map<string, number>();
  const fileEmails = new Map<string, number>();
  const fileNames = new Set<string>();

  const results: ImportRowResult[] = rows.map((row) => {
    const n = normalizeRow(row, options);
    const { invalid, ...rest } = n;
    const base = { ...rest, duplicateOfRow: null as number | null };

    if (invalid) return { ...base, status: "invalid" as const };

    const { phone, email } = n.keys;
    if ((phone && existing.phones.has(phone)) || (email && existing.emails.has(email))) {
      return { ...base, status: "duplicateExisting" as const };
    }

    const earlier =
      (phone ? filePhones.get(phone) : undefined) ?? (email ? fileEmails.get(email) : undefined);
    if (earlier !== undefined) {
      return { ...base, status: "duplicateInFile" as const, duplicateOfRow: earlier };
    }

    if (phone) filePhones.set(phone, row.rowNumber);
    if (email) fileEmails.set(email, row.rowNumber);

    const client = n.client as ImportClient;
    // Ten sam klucz co duplikat po imieniu na serwerze (`contactlessNameKey`).
    const nameKey = contactlessNameKey(client.firstName, client.lastName);
    if (nameKey !== null) {
      if (!phone && !email && fileNames.has(nameKey)) {
        base.warnings = [...base.warnings, "possibleDuplicate"];
      }
      fileNames.add(nameKey);
    }

    return { ...base, status: "ready" as const };
  });

  const counts: ClassifiedImport["counts"] = {
    ready: 0,
    duplicateInFile: 0,
    duplicateExisting: 0,
    invalid: 0,
    readyWithWarnings: 0,
    notesSkipped: 0,
  };
  for (const r of results) {
    counts[r.status] += 1;
    if (r.status === "ready" && r.warnings.length > 0) counts.readyWithWarnings += 1;
    if (r.status === "ready" && r.warnings.includes("notesHealthSkipped")) counts.notesSkipped += 1;
  }
  return { rows: results, counts };
}
