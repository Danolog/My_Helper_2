/**
 * Import klientek — rozpoznanie nagłówków kolumn i odczyt wierszy.
 *
 * Czyste funkcje bez I/O (spec „Przeprowadzka”, sekcja 4). Nagłówek
 * porównujemy bez wielkości liter, polskich znaków, spacji, kropek i innych
 * znaków poza literami i cyframi. Pierwsze trafienie wygrywa; druga kolumna na
 * to samo pole dostaje „Pomiń”.
 */
import {
  containsHealthTerm,
  foldForMatch,
  normalizeImportPhone,
} from "./normalize";

export type ImportField = "firstName" | "lastName" | "fullName" | "phone" | "email" | "notes";

/**
 * Dlaczego kolumna ma (albo nie ma) pole:
 * - recognized — rozpoznana, pole przypisane;
 * - health — dane o zdrowiu: zawsze Pomiń, bez wyboru (`locked`);
 * - notesOptIn — notatka: domyślnie Pomiń, włącza ją właścicielka po oświadczeniu;
 * - duplicateField — pole zajęte przez wcześniejszą kolumnę;
 * - numberNotPhone — nagłówek „numer”, ale wartości nie są telefonami;
 * - defaultSkip — znane pole, którego MVP nie importuje (urodziny, adres…);
 * - unknown — nierozpoznany nagłówek.
 */
export type ColumnReason =
  | "recognized"
  | "health"
  | "notesOptIn"
  | "duplicateField"
  | "numberNotPhone"
  | "defaultSkip"
  | "unknown";

export interface ColumnMapping {
  index: number;
  header: string;
  /** Pole, do którego trafią wartości; null = Pomiń. */
  field: ImportField | null;
  /** Pole rozpoznane z nagłówka, gdy kolumna jest domyślnie pominięta. */
  suggestedField: ImportField | null;
  reason: ColumnReason;
  /** true = właścicielka nie może zmienić (kolumny zdrowotne). */
  locked: boolean;
}

/** Nagłówek do porównań: tylko małe litery a–z i cyfry. */
export function normalizeHeader(header: string): string {
  return foldForMatch(header).replace(/[^a-z0-9]/g, "");
}

// Aliasy zapisane po ludzku, porównywane po normalizeHeader. Warianty:
// polskie, angielskie, eksport kontaktów Google („Phone 1 - Value”), Outlook
// („E-mail Address”, „Mobile Phone”).
const HEADER_ALIASES: Record<ImportField, readonly string[]> = {
  firstName: ["imię", "first name", "given name", "imię klienta", "imię klientki"],
  lastName: ["nazwisko", "last name", "surname", "family name", "nazwisko klienta", "nazwisko klientki"],
  fullName: [
    "imię i nazwisko", "imię nazwisko", "klient", "klientka", "name", "full name",
    "nazwa", "nazwa klienta", "display name",
  ],
  phone: [
    "telefon", "tel", "nr telefonu", "nr tel", "numer telefonu", "telefon komórkowy",
    "tel kom", "komórka", "nr komórki", "mobile", "mobile phone", "phone",
    "phone number", "phone 1 - value", "cell phone", "telefon 1",
  ],
  email: [
    "e-mail", "email", "mail", "adres e-mail", "adres mail", "e-mail address",
    "e-mail 1 - value", "e-mail adres",
  ],
  notes: ["notatka", "notatki", "uwagi", "opis", "komentarz", "komentarze", "notes", "note"],
};

/** Nagłówki „numer” / „nr” — telefon tylko, gdy wartości są telefonami. */
const CONDITIONAL_PHONE_HEADERS: readonly string[] = ["numer", "nr"];

/** Znane pola, których MVP nie importuje (dopasowanie po początku nagłówka). */
const DEFAULT_SKIP_PREFIXES: readonly string[] = [
  "data urodzenia", "urodziny", "birthday", "adres", "address", "płeć", "gender",
  "zgoda", "marketing", "saldo", "wizyty", "ostatnia wizyta", "źródło", "tagi",
].map(normalizeHeader);

const ALIAS_TO_FIELD: ReadonlyMap<string, ImportField> = new Map(
  (Object.keys(HEADER_ALIASES) as ImportField[]).flatMap((field) =>
    HEADER_ALIASES[field].map((alias) => [normalizeHeader(alias), field] as const)
  )
);

/** Wszystkie aliasy (do testu, że żaden nie wpada w filtr zdrowia). */
export const KNOWN_HEADER_ALIASES: readonly string[] = [...ALIAS_TO_FIELD.keys()];

/** Pola, które wykluczają się z „Imię i nazwisko” (i odwrotnie). */
export function conflictingFields(field: ImportField): ImportField[] {
  if (field === "fullName") return ["fullName", "firstName", "lastName"];
  if (field === "firstName" || field === "lastName") return [field, "fullName"];
  return [field];
}

function looksLikePhoneColumn(index: number, sampleRows: ReadonlyArray<ReadonlyArray<string | null | undefined>>): boolean {
  let seen = 0;
  for (const row of sampleRows) {
    const value = row[index];
    if (typeof value !== "string" || value.trim() === "") continue;
    if (!normalizeImportPhone(value)) return false;
    seen += 1;
  }
  return seen > 0;
}

/**
 * Rozpoznaje kolumny po nagłówkach. `sampleRows` (wiersze podglądu) służą
 * tylko do reguły „numer”: kolumna „Numer” jest telefonem, gdy każda niepusta
 * wartość przechodzi `normalizeImportPhone` (i jest co najmniej jedna).
 */
export function detectColumns(
  headers: ReadonlyArray<string | null | undefined>,
  sampleRows: ReadonlyArray<ReadonlyArray<string | null | undefined>> = []
): ColumnMapping[] {
  const taken = new Set<ImportField>();

  return headers.map((rawHeader, index) => {
    const header = typeof rawHeader === "string" ? rawHeader : "";
    const key = normalizeHeader(header);
    const base = { index, header, field: null, suggestedField: null, locked: false };

    // Zdrowie przed wszystkim innym: „Uwagi zdrowotne” to nie notatka.
    if (containsHealthTerm(header)) {
      return { ...base, reason: "health", locked: true };
    }

    let candidate = ALIAS_TO_FIELD.get(key) ?? null;
    if (!candidate && CONDITIONAL_PHONE_HEADERS.includes(key)) {
      if (!looksLikePhoneColumn(index, sampleRows)) {
        return { ...base, reason: "numberNotPhone" };
      }
      candidate = "phone";
    }

    if (!candidate) {
      const skip = key !== "" && DEFAULT_SKIP_PREFIXES.some((p) => key.startsWith(p));
      return { ...base, reason: skip ? "defaultSkip" : "unknown" };
    }

    if (conflictingFields(candidate).some((f) => taken.has(f))) {
      return { ...base, suggestedField: candidate, reason: "duplicateField" };
    }
    taken.add(candidate);

    if (candidate === "notes") {
      return { ...base, suggestedField: "notes", reason: "notesOptIn" };
    }
    return { ...base, field: candidate, suggestedField: candidate, reason: "recognized" };
  });
}

/** Wiersz po zmapowaniu kolumn, przed normalizacją (wartości przycięte). */
export interface RawImportRow {
  /** Numer wiersza w pliku (do komunikatów; bez wartości). */
  rowNumber: number;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  phone?: string;
  email?: string;
  notes?: string;
}

/**
 * Zamienia komórki na wiersze według mapowania. Puste wiersze są pomijane
 * (numeracja zostaje zgodna z plikiem). Kolumny zdrowotne nie są czytane,
 * nawet jeśli mapowanie zostało zmienione ręcznie. Przy dwóch kolumnach na
 * jedno pole wygrywa pierwsza.
 *
 * @param firstRowNumber numer pierwszego wiersza danych w pliku (2, gdy
 *   pierwsza linia to nagłówki; 1 przy „Wklej” bez nagłówków).
 */
export function applyColumnMapping(
  rows: ReadonlyArray<ReadonlyArray<string | null | undefined>>,
  mapping: ReadonlyArray<ColumnMapping>,
  firstRowNumber = 2
): RawImportRow[] {
  const active: { index: number; field: ImportField }[] = [];
  const used = new Set<ImportField>();
  for (const m of mapping) {
    if (!m.field || m.locked || m.reason === "health") continue;
    if (containsHealthTerm(m.header)) continue;
    if (used.has(m.field)) continue;
    used.add(m.field);
    active.push({ index: m.index, field: m.field });
  }

  const out: RawImportRow[] = [];
  rows.forEach((cells, i) => {
    const row: RawImportRow = { rowNumber: firstRowNumber + i };
    let hasValue = false;
    for (const { index, field } of active) {
      const value = cells[index];
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (trimmed === "") continue;
      row[field] = trimmed;
      hasValue = true;
    }
    if (hasValue) out.push(row);
  });
  return out;
}
