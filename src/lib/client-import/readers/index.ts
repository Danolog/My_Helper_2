/**
 * Import klientek — wejście do czytników plików (przeglądarka, bez UI i API).
 *
 * `readImportFile` rozpoznaje format po rozszerzeniu, sprawdza limit rozmiaru
 * ZANIM przeczyta plik do pamięci i zwraca `{ headers, rows }` do
 * `detectColumns` / `applyColumnMapping` (PR-1). XLSX ładuje exceljs
 * dynamicznym importem (osobny chunk). „Wklej” idzie przez
 * `readPastedText`.
 */
import { readCsvBytes, readDelimitedText, type ReadTextOptions } from "./csv";
import { ImportReadError, READER_LIMITS, type ImportTable } from "./decode";
import { readVCardBytes } from "./vcard";

export { ImportReadError, READER_LIMITS, decodeText, type ImportReadErrorCode, type ImportTable } from "./decode";
export { VCARD_HEADERS, parseVCardText } from "./vcard";
export { placeholderHeader } from "./csv";

export type ImportFileSource = "csv" | "xlsx" | "vcf";

/** To, czego potrzebujemy z `File` przeglądarki (łatwe do podstawienia w testach). */
export interface ImportFileLike {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ImportFileTable extends ImportTable {
  source: ImportFileSource;
  /** Tylko XLSX: nazwy arkuszy (wybór w UI, gdy jest ich kilka). */
  sheetNames?: string[];
  sheetIndex?: number;
}

export interface ReadImportFileOptions extends ReadTextOptions {
  /** Tylko XLSX: indeks arkusza (domyślnie 0). */
  sheetIndex?: number;
}

/** Format po rozszerzeniu; .xls (stary Excel) ma osobny kod błędu. */
export function detectImportFormat(fileName: string): ImportFileSource {
  const lower = fileName.trim().toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  if (ext === "csv" || ext === "txt" || ext === "tsv") return "csv";
  if (ext === "xlsx") return "xlsx";
  if (ext === "vcf" || ext === "vcard") return "vcf";
  if (ext === "xls") throw new ImportReadError("XLS_NOT_SUPPORTED");
  throw new ImportReadError("UNSUPPORTED_FORMAT");
}

/** Limit rozmiaru dla formatu (CSV/XLSX 5 MB, vCard 25 MB). */
export function maxBytesFor(source: ImportFileSource): number {
  return source === "vcf" ? READER_LIMITS.maxVCardBytes : READER_LIMITS.maxTabularBytes;
}

/** Czyta plik wybrany przez właścicielkę. Błędy: `ImportReadError` z kodem. */
export async function readImportFile(file: ImportFileLike, options: ReadImportFileOptions = {}): Promise<ImportFileTable> {
  const source = detectImportFormat(file.name);
  if (file.size > maxBytesFor(source)) throw new ImportReadError("FILE_TOO_LARGE");
  if (file.size === 0) throw new ImportReadError("EMPTY_FILE");

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (source === "csv") return { source, ...readCsvBytes(bytes, options) };
  if (source === "vcf") return { source, ...readVCardBytes(bytes) };

  const { readXlsxBytes } = await import("./xlsx");
  const xlsxOptions = options.sheetIndex === undefined ? {} : { sheetIndex: options.sheetIndex };
  return { source, ...(await readXlsxBytes(bytes, xlsxOptions)) };
}

/** Tekst wklejony z arkusza albo notatek („Wklej”). */
export function readPastedText(text: string, options: ReadTextOptions = {}): ImportTable {
  return readDelimitedText(text, options);
}
