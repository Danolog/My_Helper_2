/**
 * Import klientek — XLSX przez exceljs (spec sekcja 4, decyzja Ethana E-1).
 *
 * `exceljs` ładujemy dynamicznym `import()`, więc trafia do osobnego chunka
 * i nie obciąża głównej paczki. Biblioteki `xlsx` z npm nie używamy
 * (CVE-2023-30533, CVE-2024-22363).
 *
 * Ochrona przed spreparowanym plikiem, zanim exceljs cokolwiek rozpakuje:
 * limit rozmiaru pliku, odczyt katalogu ZIP (liczba plików i suma rozmiarów
 * po rozpakowaniu, bez ZIP64). Po wczytaniu: limit wierszy i kolumn. Formuł
 * nie wykonujemy i nie zwracamy — bierzemy zapisany wynik.
 */
import type { Cell, CellValue, Workbook } from "exceljs";
import { ImportReadError, READER_LIMITS, finalizeTable, type ImportTable } from "./decode";

export interface XlsxTable extends ImportTable {
  /** Nazwy arkuszy w kolejności — UI pokazuje wybór, gdy jest ich kilka. */
  sheetNames: string[];
  /** Indeks arkusza, z którego pochodzą dane. */
  sheetIndex: number;
}

export interface ReadXlsxOptions {
  /** Arkusz do wczytania (domyślnie pierwszy). */
  sheetIndex?: number;
}

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];

function byteAt(b: Uint8Array, o: number): number {
  return b[o] ?? 0;
}
function u16(b: Uint8Array, o: number): number {
  return byteAt(b, o) | (byteAt(b, o + 1) << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (byteAt(b, o) | (byteAt(b, o + 1) << 8) | (byteAt(b, o + 2) << 16) | (byteAt(b, o + 3) << 24)) >>> 0;
}

/**
 * Sprawdza katalog centralny ZIP przed rozpakowaniem. Rzuca:
 * - XLS_NOT_SUPPORTED — stary .xls albo XLSX z hasłem (kontener OLE);
 * - UNREADABLE_FILE — to nie jest ZIP albo katalog jest uszkodzony;
 * - XLSX_TOO_LARGE_UNPACKED — za dużo plików, za duża suma po rozpakowaniu
 *   albo ZIP64 (pliku, który go potrzebuje, i tak nie przyjmiemy).
 */
export function checkXlsxContainer(bytes: Uint8Array): void {
  if (OLE_MAGIC.every((v, i) => bytes[i] === v)) throw new ImportReadError("XLS_NOT_SUPPORTED");
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new ImportReadError("UNREADABLE_FILE");

  // Koniec katalogu centralnego (EOCD): 22 bajty + komentarz do 65535.
  let eocd = -1;
  const stop = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= stop; i -= 1) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ImportReadError("UNREADABLE_FILE");

  const entries = u16(bytes, eocd + 10);
  const cdOffset = u32(bytes, eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) throw new ImportReadError("XLSX_TOO_LARGE_UNPACKED");
  if (entries > READER_LIMITS.maxXlsxEntries) throw new ImportReadError("XLSX_TOO_LARGE_UNPACKED");

  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < entries; n += 1) {
    if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) throw new ImportReadError("UNREADABLE_FILE");
    const compressed = u32(bytes, p + 20);
    const size = u32(bytes, p + 24);
    if (size === 0xffffffff || compressed === 0xffffffff) throw new ImportReadError("XLSX_TOO_LARGE_UNPACKED");
    total += size;
    if (total > READER_LIMITS.maxXlsxUnpackedBytes) throw new ImportReadError("XLSX_TOO_LARGE_UNPACKED");
    p += 46 + u16(bytes, p + 28) + u16(bytes, p + 30) + u16(bytes, p + 32);
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function dateToText(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  const day = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  if (d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) return day;
  return `${day} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function numberToText(n: number, numFmt: string | undefined): string {
  if (!Number.isFinite(n)) return "";
  if (Number.isInteger(n)) {
    // Format „000000000” w Excelu przechowuje telefon jako liczbę, a zera
    // wiodące są tylko w formacie — odtwarzamy je.
    if (numFmt && /^0+$/.test(numFmt) && n >= 0) return String(n).padStart(numFmt.length, "0");
    return Math.abs(n) < 1e21 ? String(n) : BigInt(n).toString();
  }
  // Excel trzyma 15 cyfr znaczących; bez tego 0.1+0.2 dałoby ogon „…0004”.
  return String(Number(n.toPrecision(15)));
}

/** Wartość komórki jako tekst; formuła → zapisany wynik, nigdy jej treść. */
export function cellValueToText(value: CellValue | undefined, numFmt?: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return numberToText(value, numFmt);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return dateToText(value);
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((r) => (typeof r?.text === "string" ? r.text : "")).join("");
    }
    if ("formula" in value || "sharedFormula" in value) {
      return "result" in value ? cellValueToText(value.result as CellValue | undefined, numFmt) : "";
    }
    if ("hyperlink" in value && "text" in value) {
      return cellValueToText(value.text as CellValue, numFmt);
    }
    // { error: "#N/A" } i nieznane kształty → pusto.
  }
  return "";
}

function cellToText(cell: Cell): string {
  return cellValueToText(cell.value, cell.numFmt);
}

async function loadWorkbook(bytes: Uint8Array): Promise<Workbook> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  try {
    // Typ `Buffer` w exceljs to rozszerzenie ArrayBuffer; JSZip przyjmuje ArrayBuffer.
    await wb.xlsx.load(bytes.slice().buffer);
  } catch {
    // Komunikat biblioteki może zawierać fragment pliku — oddajemy tylko kod.
    throw new ImportReadError("UNREADABLE_FILE");
  }
  return wb;
}

/** Wczytuje arkusz XLSX (domyślnie pierwszy) jako tabelę tekstów. */
export async function readXlsxBytes(bytes: Uint8Array, options: ReadXlsxOptions = {}): Promise<XlsxTable> {
  if (bytes.length > READER_LIMITS.maxTabularBytes) throw new ImportReadError("FILE_TOO_LARGE");
  if (bytes.length === 0) throw new ImportReadError("EMPTY_FILE");
  checkXlsxContainer(bytes);

  const wb = await loadWorkbook(bytes);
  const sheets = wb.worksheets;
  if (sheets.length === 0) throw new ImportReadError("EMPTY_FILE");
  const sheetIndex = options.sheetIndex ?? 0;
  const ws = sheets[sheetIndex];
  if (!ws) throw new ImportReadError("UNREADABLE_FILE");

  // Nagłówek + limit danych; puste wiersze exceljs i tak pomija w liczniku.
  if (ws.actualRowCount > READER_LIMITS.maxRows + 1) throw new ImportReadError("TOO_MANY_ROWS");

  const lines: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      if (col > READER_LIMITS.maxColumns) throw new ImportReadError("TOO_MANY_COLUMNS");
      cells[col - 1] = cellToText(cell);
    });
    const filled = Array.from(cells, (c) => c ?? "");
    if (filled.some((c) => c.trim() !== "")) lines.push(filled);
  });
  if (lines.length === 0) throw new ImportReadError("EMPTY_FILE");

  const [header = [], ...data] = lines;
  return {
    ...finalizeTable(header, data),
    sheetNames: sheets.map((s) => s.name),
    sheetIndex,
  };
}
