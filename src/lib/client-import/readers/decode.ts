/**
 * Import klientek — wspólne elementy czytników plików (przeglądarka).
 *
 * Spec „Przeprowadzka”, sekcje 4 i 6; decyzja Ethana E-1. Plik czyta wyłącznie
 * przeglądarka; tu są limity, kody błędów i dekodowanie tekstu natywnym
 * `TextDecoder` (UTF-8 z BOM, przy błędzie Windows-1250, UTF-16 po BOM).
 *
 * Błędy niosą tylko kod — nigdy wartości z pliku (imię, telefon, e-mail), żeby
 * nic z danych klientek nie trafiło do komunikatu ani do logów.
 */
import { IMPORT_LIMITS } from "../normalize";

const MB = 1024 * 1024;

/** Limity czytników (sekcja 6 spec). */
export const READER_LIMITS = {
  /** CSV, „Wklej” i XLSX. */
  maxTabularBytes: 5 * MB,
  /** .vcf — eksport kontaktów ze zdjęciami łatwo przekracza 5 MB. */
  maxVCardBytes: 25 * MB,
  /** Wiersze danych (bez nagłówka) albo kontakty vCard. */
  maxRows: IMPORT_LIMITS.maxRows,
  /** Kolumny w arkuszu / CSV — ochrona przed spreparowanym plikiem. */
  maxColumns: 100,
  /** XLSX: suma rozmiarów po rozpakowaniu (ochrona przed „bombą zip”). */
  maxXlsxUnpackedBytes: 50 * MB,
  /** XLSX: liczba plików w archiwum. */
  maxXlsxEntries: 1000,
} as const;

export type ImportReadErrorCode =
  | "FILE_TOO_LARGE"
  | "EMPTY_FILE"
  | "TOO_MANY_ROWS"
  | "TOO_MANY_COLUMNS"
  | "XLSX_TOO_LARGE_UNPACKED"
  | "XLS_NOT_SUPPORTED"
  | "UNSUPPORTED_FORMAT"
  | "CSV_MALFORMED"
  | "UNREADABLE_FILE";

/** Błąd czytnika: tylko kod, bez wartości z pliku. */
export class ImportReadError extends Error {
  readonly code: ImportReadErrorCode;

  constructor(code: ImportReadErrorCode) {
    super(code);
    this.name = "ImportReadError";
    this.code = code;
  }
}

/**
 * Wynik każdego czytnika — wejście do `detectColumns` / `applyColumnMapping`.
 * Każdy wiersz ma tyle komórek, ile nagłówków; puste wiersze są pominięte.
 */
export interface ImportTable {
  headers: string[];
  rows: string[][];
}

/**
 * Wyrównuje tabelę: nagłówki przycięte, wszystkie wiersze tej samej długości,
 * wiersze z samymi pustymi komórkami pominięte. Rzuca przy przekroczeniu
 * limitu kolumn albo wierszy.
 */
export function finalizeTable(headerCells: readonly string[], dataRows: readonly (readonly string[])[]): ImportTable {
  const rows = dataRows.filter((r) => r.some((c) => c.trim() !== ""));
  if (rows.length > READER_LIMITS.maxRows) throw new ImportReadError("TOO_MANY_ROWS");

  let width = headerCells.length;
  for (const r of rows) width = Math.max(width, r.length);
  if (width > READER_LIMITS.maxColumns) throw new ImportReadError("TOO_MANY_COLUMNS");

  const headers = Array.from({ length: width }, (_, i) => stripBom(headerCells[i] ?? "").trim());
  return {
    headers,
    rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? "")),
  };
}

export function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/**
 * Bez BOM: plik UTF-16LE (Excel „Tekst Unicode” bez znacznika) ma zero na co
 * drugim bajcie przy tekście łacińskim. Sprawdzamy początek pliku.
 */
function looksLikeUtf16le(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length - (bytes.length % 2), 512);
  if (n < 4) return false;
  let oddZeros = 0;
  let evenZeros = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) evenZeros += 1;
    if (bytes[i + 1] === 0) oddZeros += 1;
  }
  const pairs = n / 2;
  return oddZeros / pairs > 0.4 && evenZeros / pairs < 0.1;
}

/**
 * Dekoduje plik tekstowy:
 * 1. BOM UTF-16LE (FF FE) / UTF-16BE (FE FF) → UTF-16;
 * 2. bez BOM, ale z zerami na co drugim bajcie → UTF-16LE;
 * 3. UTF-8 z `fatal: true` (BOM UTF-8 zdejmowany);
 * 4. przy błędzie UTF-8 → Windows-1250 (polski Excel „CSV”).
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  if (looksLikeUtf16le(bytes)) {
    return stripBom(new TextDecoder("utf-16le").decode(bytes));
  }
  try {
    return stripBom(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return stripBom(new TextDecoder("windows-1250").decode(bytes));
  }
}
