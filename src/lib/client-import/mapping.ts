/**
 * Import klientek — logika kroku „Dopasuj kolumny” (spec „Przeprowadzka”,
 * sekcja 3 krok 3 i sekcja 4).
 *
 * Czyste funkcje bez I/O, wołane przez ekran importu. Zasady:
 * - kolumna zdrowotna (`locked`) zostaje „Pomiń” bez względu na wybór;
 * - jedno pole = jedna kolumna, a „Imię i nazwisko” wyklucza Imię i Nazwisko
 *   (te same pary co w `detectColumns`). `applyColumnMapping` przy ręcznej
 *   zmianie zostawia tylko pierwsze trafienie, więc ekran tych par nie
 *   przepuszcza, zamiast po cichu gubić kolumnę (uwaga Leo do PR-6);
 * - „Zamień imię z nazwiskiem” działa na wierszach po mapowaniu.
 */
import {
  applyColumnMapping,
  conflictingFields,
  detectColumns,
  type ColumnMapping,
  type ImportField,
  type RawImportRow,
} from "./columns";

/**
 * Ile pierwszych wierszy dostaje `detectColumns` jako próbkę. Reguła
 * „Numer” (telefon tylko, gdy każda niepusta wartość jest telefonem) jest
 * tak mocna, jak próbka — dwie wartości z karty to za mało (uwaga Leo do PR-6).
 */
export const MAPPING_SAMPLE_ROWS = 50;

/** Ile przykładowych wartości pokazuje karta kolumny. */
export const COLUMN_SAMPLE_VALUES = 2;

/** Ile klientek pokazuje podgląd pod kartami kolumn. */
export const MAPPING_PREVIEW_ROWS = 3;

/** Kolejność wyboru na karcie kolumny (spec sekcja 3, krok 3). */
export const FIELD_OPTIONS: readonly ImportField[] = [
  "firstName",
  "lastName",
  "fullName",
  "phone",
  "email",
  "notes",
];

/** Rozpoznanie kolumn z próbką pierwszych wierszy. */
export function detectColumnsWithSample(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>
): ColumnMapping[] {
  return detectColumns(headers, rows.slice(0, MAPPING_SAMPLE_ROWS));
}

/**
 * Kolumna, która już zajmuje pole kolidujące z `field` (to samo pole albo
 * para „Imię i nazwisko” ↔ Imię/Nazwisko). null = pole wolne dla kolumny
 * `index`.
 */
export function blockingColumn(
  mapping: ReadonlyArray<ColumnMapping>,
  index: number,
  field: ImportField
): ColumnMapping | null {
  const conflicts = conflictingFields(field);
  return (
    mapping.find(
      (m) => m.index !== index && !m.locked && m.field !== null && conflicts.includes(m.field)
    ) ?? null
  );
}

/**
 * Ustawia pole kolumny. Kolumna zablokowana (zdrowie) i pole zajęte przez
 * inną kolumnę zostawiają mapowanie bez zmian — interfejs i tak nie daje
 * takiego wyboru, a funkcja nie ufa interfejsowi.
 */
export function setColumnField(
  mapping: ReadonlyArray<ColumnMapping>,
  index: number,
  field: ImportField | null
): ColumnMapping[] {
  const target = mapping.find((m) => m.index === index);
  if (!target || target.locked) return [...mapping];
  if (field !== null && blockingColumn(mapping, index, field)) return [...mapping];
  return mapping.map((m) => (m.index === index ? { ...m, field } : m));
}

/** Czy któraś kolumna daje imię (Imię albo Imię i nazwisko). */
export function hasNameColumn(mapping: ReadonlyArray<ColumnMapping>): boolean {
  return mapping.some(
    (m) => !m.locked && (m.field === "firstName" || m.field === "fullName")
  );
}

/**
 * Czy „Zamień imię z nazwiskiem” ma sens: są obie kolumny Imię i Nazwisko
 * albo kolumna „Imię i nazwisko”. Przy samym Imieniu zamiana zostawiłaby
 * wszystkie wiersze bez imienia.
 */
export function canSwapNames(mapping: ReadonlyArray<ColumnMapping>): boolean {
  const fields = new Set(mapping.filter((m) => !m.locked).map((m) => m.field));
  return fields.has("fullName") || (fields.has("firstName") && fields.has("lastName"));
}

/** Czy właścicielka włączyła kolumnę Notatka (krok 5 wymaga wtedy oświadczenia). */
export function hasNotesColumn(mapping: ReadonlyArray<ColumnMapping>): boolean {
  return mapping.some((m) => !m.locked && m.field === "notes");
}

/** Pierwsze niepuste wartości kolumny (przykłady na karcie). */
export function columnSamples(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  index: number,
  count = COLUMN_SAMPLE_VALUES
): string[] {
  const out: string[] = [];
  for (const row of rows) {
    const value = (row[index] ?? "").trim();
    if (value === "") continue;
    out.push(value);
    if (out.length >= count) break;
  }
  return out;
}

/**
 * „Zamień imię z nazwiskiem”: przy osobnych kolumnach zamienia wartości,
 * przy „Imię i nazwisko” bierze pierwszy wyraz jako nazwisko, a resztę jako
 * imię („Kowalska Anna Maria” → imię „Anna Maria”, nazwisko „Kowalska”).
 * Jeden wyraz zostaje imieniem — wiersz nie traci imienia.
 */
export function swapRowNames(row: RawImportRow): RawImportRow {
  const { firstName, lastName, fullName, ...rest } = row;
  if (firstName !== undefined || lastName !== undefined) {
    const out: RawImportRow = { ...rest };
    if (lastName !== undefined) out.firstName = lastName;
    if (firstName !== undefined) out.lastName = firstName;
    return out;
  }
  if (fullName === undefined) return { ...rest };
  const [first = "", ...others] = fullName.trim().split(/\s+/);
  if (others.length === 0) return { ...rest, fullName };
  return { ...rest, firstName: others.join(" "), lastName: first };
}

/** Wynik kroków 1–3: dane gotowe do podglądu (krok 4, PR-7). */
export interface ImportDraft {
  source: "csv" | "xlsx" | "vcf" | "paste";
  /** Wiersze po mapowaniu (i ewentualnej zamianie imienia z nazwiskiem). */
  rows: RawImportRow[];
  /** Zmapowano Notatkę — krok 5 pokaże oświadczenie o notatkach. */
  notesMapped: boolean;
}

/** Wiersze po mapowaniu kolumn, z opcjonalną zamianą imienia z nazwiskiem. */
export function mapRows(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  mapping: ReadonlyArray<ColumnMapping>,
  options: { firstRowNumber: number; swapNames: boolean }
): RawImportRow[] {
  const mapped = applyColumnMapping(rows, mapping, options.firstRowNumber);
  return options.swapNames ? mapped.map(swapRowNames) : mapped;
}
