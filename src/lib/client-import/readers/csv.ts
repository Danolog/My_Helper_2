/**
 * Import klientek — CSV i „Wklej” przez papaparse (spec sekcja 4, E-1).
 *
 * Separator wykrywany spośród: przecinek, średnik, tabulator. Cudzysłowy,
 * przecinki i nowe linie w polach obsługuje papaparse — własnego parsera CSV
 * nie piszemy.
 */
import Papa from "papaparse";
import {
  ImportReadError,
  READER_LIMITS,
  decodeText,
  finalizeTable,
  type ImportTable,
} from "./decode";

export interface ReadTextOptions {
  /** true (domyślnie): pierwsza linia to nagłówki. Przy „Wklej” pyta UI. */
  hasHeader?: boolean;
}

/** Nagłówki zastępcze, gdy pierwsza linia nie jest nagłówkiem. */
export function placeholderHeader(index: number): string {
  return `Kolumna ${index + 1}`;
}

/** Tekst rozdzielany separatorem (CSV z pliku albo wklejony z arkusza). */
export function readDelimitedText(text: string, options: ReadTextOptions = {}): ImportTable {
  const hasHeader = options.hasHeader ?? true;
  // Limit na wklejony tekst: ten sam co na plik, liczony w znakach.
  if (text.length > READER_LIMITS.maxTabularBytes) throw new ImportReadError("FILE_TOO_LARGE");

  const parsed = Papa.parse<string[]>(text, {
    delimiter: "",
    delimitersToGuess: [",", ";", "\t"],
    skipEmptyLines: "greedy",
  });

  // Niezamknięty cudzysłów połyka resztę pliku do jednej komórki — odrzucamy
  // plik z samym kodem (bez treści błędu papaparse, która może cytować dane).
  if (parsed.errors.some((e) => e.code === "MissingQuotes")) throw new ImportReadError("CSV_MALFORMED");

  const lines = parsed.data.filter(Array.isArray).map((r) => r.map((c) => (typeof c === "string" ? c : "")));
  if (lines.length === 0) throw new ImportReadError("EMPTY_FILE");

  if (!hasHeader) {
    const width = lines.reduce((w, r) => Math.max(w, r.length), 0);
    if (width > READER_LIMITS.maxColumns) throw new ImportReadError("TOO_MANY_COLUMNS");
    return finalizeTable(Array.from({ length: width }, (_, i) => placeholderHeader(i)), lines);
  }
  const [header = [], ...data] = lines;
  return finalizeTable(header, data);
}

/** Plik CSV jako bajty: limit rozmiaru, dekodowanie, parsowanie. */
export function readCsvBytes(bytes: Uint8Array, options: ReadTextOptions = {}): ImportTable {
  if (bytes.length > READER_LIMITS.maxTabularBytes) throw new ImportReadError("FILE_TOO_LARGE");
  if (bytes.length === 0) throw new ImportReadError("EMPTY_FILE");
  return readDelimitedText(decodeText(bytes), options);
}
