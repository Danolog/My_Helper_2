import { describe, expect, it } from "vitest";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { ImportReadError, type ImportReadErrorCode } from "@/lib/client-import/readers";
import {
  COLUMN_REASON_HINTS,
  DPA_CHANGED_TEXT,
  DPA_REQUIRED_TEXT,
  FIELD_LABELS,
  HEALTH_COLUMN_TEXT,
  SOURCE_TEXTS,
  readErrorCode,
  readErrorText,
  stepCounterText,
  takenFieldOptionLabel,
} from "@/lib/client-import/texts";
import { importStepPosition } from "@/app/dashboard/clients/import/_components/ImportStepCounter";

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

  it("CSV_MALFORMED przy pliku nie straszy „uszkodzonym” plikiem (recenzja #690, Mila 3.5)", () => {
    expect(readErrorText(new ImportReadError("CSV_MALFORMED"), "file")).toBe(
      "Nie możemy odczytać tego pliku CSV: w którymś wierszu brakuje cudzysłowu zamykającego. Otwórz plik w arkuszu, zapisz ponownie jako CSV i wczytaj jeszcze raz."
    );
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
    // #840/#841: akceptacja na ekranie importu — bez zdania o pisaniu do pomocy.
    expect(DPA_REQUIRED_TEXT).toBe(
      "Zanim przeniesiesz klientki, przeczytaj umowę powierzenia danych i zaakceptuj ją."
    );
    expect(DPA_CHANGED_TEXT).toBe(
      "Umowa powierzenia danych się zmieniła, a Twoja akceptacja dotyczy starszej wersji. Zanim przeniesiesz klientki, przeczytaj aktualną umowę i zaakceptuj ją ponownie."
    );
    for (const text of [DPA_REQUIRED_TEXT, DPA_CHANGED_TEXT]) {
      expect(text).not.toContain(SUPPORT_CONTACT);
      expect(text).not.toMatch(/napisz do nas/i);
    }
    expect(HEALTH_COLUMN_TEXT).toBe(
      "Alergii nie przenosimy. Zapytaj klientkę przy najbliższej wizycie i wpisz je w jej karcie po jej zgodzie."
    );
    expect(Object.values(FIELD_LABELS)).toEqual(["Imię", "Nazwisko", "Imię i nazwisko", "Telefon", "E-mail", "Notatka"]);
  });
});

describe("kroki 1–3 — brzmienia z recenzji #690 (Mila)", () => {
  it("przyciski kafelków i nagłówki kroku 2", () => {
    expect(Object.fromEntries(Object.entries(SOURCE_TEXTS).map(([k, t]) => [k, [t.action, t.inputHeading]]))).toEqual({
      booksy: ["Przenieś z Booksy", "Wybierz plik z Booksy"],
      sheet: ["Przenieś z arkusza", "Wybierz plik z arkuszem"],
      contacts: ["Przenieś z kontaktów", "Wybierz plik z kontaktami"],
      paste: ["Wklej listę", "Wklej listę"],
    });
  });

  it("instrukcja Booksy: „poszukaj”, nie „pobierz”; plik się wybiera, nie otwiera", () => {
    expect(SOURCE_TEXTS.booksy.howTo).toBe(
      "W panelu Booksy Biz poszukaj eksportu listy klientów do pliku CSV albo Excel. Najprościej wyślij plik sobie mailem, zapisz go na telefonie i wybierz tutaj. Kolumny dopasujesz w następnym kroku."
    );
  });

  it("podpowiedzi przy pominiętych kolumnach mówią, co można zrobić", () => {
    expect(COLUMN_REASON_HINTS.duplicateField).toBe(
      "Te same dane są już w kolumnie wyżej, więc tę pomijamy. Możesz to zmienić."
    );
    expect(COLUMN_REASON_HINTS.numberNotPhone).toBe(
      "To nie wygląda na numery telefonów, więc tę kolumnę pomijamy. Jeśli to telefony, wybierz „Telefon”."
    );
    // defaultSkip (urodziny, adres): kolumna rozpoznana, tylko nie przenoszona (recenzja #698, Mila pyt. 1).
    expect(COLUMN_REASON_HINTS.defaultSkip).toBe("Tych danych nie przenosimy, więc kolumnę pomijamy.");
    expect(COLUMN_REASON_HINTS.unknown).toBe(
      "Nie rozpoznaliśmy tej kolumny, więc ją pomijamy. Jeśli to imię, nazwisko, telefon albo e-mail, wybierz pole z listy."
    );
  });

  it("opcja zajętego pola mówi, w której kolumnie już jest", () => {
    expect(takenFieldOptionLabel("firstName", "Klientka")).toBe("Imię (już w kolumnie „Klientka”)");
  });

  it("wskaźnik kroku: 6 kroków, przy kontaktach 5 (bez dopasowania kolumn)", () => {
    expect(stepCounterText(2, 6)).toBe("Krok 2 z 6");
    const steps = ["source", "input", "mapping", "preview", "confirm", "result"] as const;
    expect(steps.map((s) => importStepPosition(s, "sheet")?.current)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(importStepPosition("result", "paste")).toEqual({ current: 6, total: 6 });
    expect(importStepPosition("source", null)).toEqual({ current: 1, total: 6 });
    expect(importStepPosition("input", "contacts")).toEqual({ current: 2, total: 5 });
    expect(importStepPosition("preview", "contacts")).toEqual({ current: 3, total: 5 });
    expect(importStepPosition("result", "contacts")).toEqual({ current: 5, total: 5 });
  });

  it("wskaźnik od kroku 3 liczy z wczytanego pliku, nie ze źródła (recenzja #698, B-1)", () => {
    // Kontakty + plik z kolumnami (CSV): krok 3 istnieje, „z 6”.
    expect(importStepPosition("mapping", "contacts", true)).toEqual({ current: 3, total: 6 });
    expect(importStepPosition("preview", "contacts", true)).toEqual({ current: 4, total: 6 });
    // Arkusz + vCard: bez kroku 3, „z 5”, bez skoku 2 → 4.
    expect(importStepPosition("preview", "sheet", false)).toEqual({ current: 3, total: 5 });
    expect(importStepPosition("confirm", "booksy", false)).toEqual({ current: 4, total: 5 });
    expect(importStepPosition("result", "paste", false)).toEqual({ current: 5, total: 5 });
  });

  it("wskaźnik nigdy nie daje numeru poniżej 1: krok spoza drogi to undefined", () => {
    const steps = ["source", "input", "mapping", "preview", "confirm", "result"] as const;
    const sources = [null, "booksy", "sheet", "contacts", "paste"] as const;
    for (const source of sources) {
      for (const hasMapping of [undefined, true, false] as const) {
        for (const step of steps) {
          const position = importStepPosition(step, source, hasMapping);
          // undefined tylko dla kroku dopasowania w drodze bez dopasowania.
          const outOfRoute = step === "mapping" && (hasMapping ?? source !== "contacts") === false;
          if (outOfRoute) {
            expect(position).toBeUndefined();
          } else {
            expect(position?.current).toBeGreaterThanOrEqual(1);
          }
        }
      }
    }
    expect(importStepPosition("mapping", "contacts")).toBeUndefined();
  });
});
