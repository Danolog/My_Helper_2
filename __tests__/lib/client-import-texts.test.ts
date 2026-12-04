import { describe, expect, it } from "vitest";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { ImportReadError, type ImportReadErrorCode } from "@/lib/client-import/readers";
import {
  DPA_REQUIRED_TEXT,
  FIELD_LABELS,
  HEALTH_COLUMN_TEXT,
  readErrorCode,
  readErrorText,
} from "@/lib/client-import/texts";

const CODES: ImportReadErrorCode[] = [
  "FILE_TOO_LARGE",
  "EMPTY_FILE",
  "TOO_MANY_ROWS",
  "TOO_MANY_COLUMNS",
  "XLSX_TOO_LARGE_UNPACKED",
  "XLS_NOT_SUPPORTED",
  "UNSUPPORTED_FORMAT",
  "CSV_MALFORMED",
  "UNREADABLE_FILE",
];

describe("teksty błędów czytników", () => {
  it("każdy kod ma własny tekst dla pliku i dla „Wklej”, bez kodu w treści", () => {
    const fileTexts = CODES.map((c) => readErrorText(new ImportReadError(c), "file"));
    expect(new Set(fileTexts).size).toBe(CODES.length);
    for (const [i, text] of fileTexts.entries()) {
      expect(text).not.toContain(CODES[i]!);
      expect(readErrorText(new ImportReadError(CODES[i]!), "paste")).not.toContain(CODES[i]!);
    }
  });

  it("XLS_NOT_SUPPORTED obejmuje też plik chroniony hasłem (uwaga Leo N-5)", () => {
    expect(readErrorText(new ImportReadError("XLS_NOT_SUPPORTED"))).toMatch(/hasłem/);
  });

  it("CSV_MALFORMED mówi o cudzysłowie, przy pliku i przy „Wklej”", () => {
    expect(readErrorText(new ImportReadError("CSV_MALFORMED"), "file")).toMatch(/cudzysłow/);
    expect(readErrorText(new ImportReadError("CSV_MALFORMED"), "paste")).toMatch(/cudzysłow/);
  });

  it("„Wklej” ma własne brzmienie dla tekstu, a dla kodów plikowych wraca do tekstu pliku", () => {
    expect(readErrorText(new ImportReadError("EMPTY_FILE"), "paste")).toMatch(/Pole jest puste/);
    expect(readErrorText(new ImportReadError("TOO_MANY_ROWS"), "paste")).toBe(
      readErrorText(new ImportReadError("TOO_MANY_ROWS"), "file")
    );
  });

  it("obcy wyjątek i nieznany kod → UNREADABLE_FILE, bez treści wyjątku", () => {
    const foreign = new Error("Anna Kowalska 600700800");
    expect(readErrorCode(foreign)).toBe("UNREADABLE_FILE");
    expect(readErrorText(foreign)).not.toContain("Kowalska");
    expect(readErrorCode({ code: "NOPE" })).toBe("UNREADABLE_FILE");
    expect(readErrorCode(null)).toBe("UNREADABLE_FILE");
    expect(readErrorCode({ code: "CSV_MALFORMED" })).toBe("CSV_MALFORMED");
  });
});

describe("brzmienia ze spec", () => {
  it("umowa powierzenia, kolumna zdrowotna i nazwy pól — dosłownie", () => {
    expect(DPA_REQUIRED_TEXT).toBe(
      `Zanim przeniesiesz klientki, potrzebujemy Twojej akceptacji umowy powierzenia danych. Napisz do nas na ${SUPPORT_CONTACT} — odpiszemy z treścią umowy.`
    );
    expect(HEALTH_COLUMN_TEXT).toBe(
      "Alergii nie przenosimy. Zapytaj klientkę przy najbliższej wizycie i wpisz je w jej karcie po jej zgodzie."
    );
    expect(Object.values(FIELD_LABELS)).toEqual(["Imię", "Nazwisko", "Imię i nazwisko", "Telefon", "E-mail", "Notatka"]);
  });
});
