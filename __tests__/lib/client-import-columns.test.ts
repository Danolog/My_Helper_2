import { describe, expect, it } from "vitest";
import {
  KNOWN_HEADER_ALIASES,
  applyColumnMapping,
  detectColumns,
  normalizeHeader,
} from "@/lib/client-import/columns";
import { containsHealthTerm } from "@/lib/client-import/normalize";

const fields = (headers: string[], sample: string[][] = []) =>
  detectColumns(headers, sample).map((m) => m.field);

describe("normalizeHeader", () => {
  it("bez wielkości liter, polskich znaków, spacji, kropek i myślników", () => {
    expect(normalizeHeader(" Nr. telefonu ")).toBe("nrtelefonu");
    expect(normalizeHeader("Imię i Nazwisko")).toBe("imieinazwisko");
    expect(normalizeHeader("E-mail 1 - Value")).toBe("email1value");
    expect(normalizeHeader("\u{feff}Imię")).toBe("imie");
    expect(normalizeHeader("")).toBe("");
  });
});

describe("detectColumns", () => {
  it("kryterium 4: Imię, Nazwisko, Telefon, E-mail", () => {
    expect(fields(["Imię", "Nazwisko", "Telefon", "E-mail"])).toEqual([
      "firstName",
      "lastName",
      "phone",
      "email",
    ]);
  });

  it("kryterium 4: Klient, Nr telefonu, Mail", () => {
    expect(fields(["Klient", "Nr telefonu", "Mail"])).toEqual(["fullName", "phone", "email"]);
  });

  it("warianty angielskie, Google i Outlook", () => {
    expect(fields(["First Name", "Last Name", "Phone 1 - Value", "E-mail 1 - Value"])).toEqual([
      "firstName",
      "lastName",
      "phone",
      "email",
    ]);
    expect(fields(["Given Name", "Family Name", "Mobile Phone", "E-mail Address"])).toEqual([
      "firstName",
      "lastName",
      "phone",
      "email",
    ]);
    expect(fields(["Full name", "phone", "email"])).toEqual(["fullName", "phone", "email"]);
  });

  it("nagłówek z BOM, spacjami i wielkimi literami", () => {
    expect(fields(["\u{feff}IMIĘ ", "  KOMÓRKA", "ADRES E-MAIL"])).toEqual(["firstName", "phone", "email"]);
  });

  it("kolumny zdrowotne zawsze Pomiń i zablokowane", () => {
    const m = detectColumns(["Alergie", "Uczulenie", "Zdrowie", "Przeciwwskazania", "Choroby", "Leki", "Uwagi zdrowotne"]);
    for (const c of m) {
      expect(c).toMatchObject({ field: null, reason: "health", locked: true });
    }
  });

  it("notatka domyślnie Pomiń z podpowiedzią", () => {
    const [m] = detectColumns(["Notatki"]);
    expect(m).toMatchObject({ field: null, suggestedField: "notes", reason: "notesOptIn", locked: false });
  });

  it("pola pomijane domyślnie i nieznane", () => {
    const m = detectColumns(["Data urodzenia", "Zgoda marketingowa", "Ostatnia wizyta", "Kolor ulubiony", ""]);
    expect(m.map((c) => [c.field, c.reason])).toEqual([
      [null, "defaultSkip"],
      [null, "defaultSkip"],
      [null, "defaultSkip"],
      [null, "unknown"],
      [null, "unknown"],
    ]);
  });

  it("druga kolumna na to samo pole dostaje Pomiń", () => {
    const m = detectColumns(["Telefon", "Tel", "Email", "Mail"]);
    expect(m.map((c) => [c.field, c.reason])).toEqual([
      ["phone", "recognized"],
      [null, "duplicateField"],
      ["email", "recognized"],
      [null, "duplicateField"],
    ]);
  });

  it("„Imię i nazwisko” wyklucza się z Imię/Nazwisko (pierwsze wygrywa)", () => {
    expect(fields(["Name", "Given Name", "Family Name"])).toEqual(["fullName", null, null]);
    expect(fields(["Imię", "Imię i nazwisko", "Nazwisko"])).toEqual(["firstName", null, "lastName"]);
  });

  it("kryterium 4: „Numer” z numerami klientek Booksy → Pomiń", () => {
    const m = detectColumns(["Numer", "Imię"], [["1", "Ania"], ["2", "Ola"], ["12345", "Ewa"]]);
    expect(m[0]).toMatchObject({ field: null, reason: "numberNotPhone" });
  });

  it("„Numer” z telefonami → Telefon", () => {
    const m = detectColumns(["Numer", "Imię"], [["600 700 800", "Ania"], ["", "Ola"], ["+49 151 1234567", "Ewa"]]);
    expect(m[0]).toMatchObject({ field: "phone", reason: "recognized" });
  });

  it("„Numer” bez próbek albo z jedną złą wartością → Pomiń", () => {
    expect(detectColumns(["Numer"])[0]?.field).toBeNull();
    expect(detectColumns(["Nr"], [[""], ["  "]])[0]?.field).toBeNull();
    expect(detectColumns(["Numer"], [["600700800"], ["abc"]])[0]?.field).toBeNull();
  });

  it("brak nagłówka (null/undefined) → unknown", () => {
    const m = detectColumns([null, undefined]);
    expect(m.map((c) => c.reason)).toEqual(["unknown", "unknown"]);
  });

  it("żaden alias nie wpada w filtr słów o zdrowiu", () => {
    for (const alias of KNOWN_HEADER_ALIASES) expect(containsHealthTerm(alias)).toBe(false);
  });
});

describe("applyColumnMapping", () => {
  it("czyta przypisane kolumny, przycina, pomija puste wiersze, zachowuje numerację", () => {
    const mapping = detectColumns(["Imię", "Nazwisko", "Telefon", "Kolor"]);
    const rows = applyColumnMapping(
      [
        ["  Ania ", "Nowak", "600 700 800", "rudy"],
        ["", "  ", "", "rudy"],
        ["Ola", "", "", ""],
      ],
      mapping
    );
    expect(rows).toEqual([
      { rowNumber: 2, firstName: "Ania", lastName: "Nowak", phone: "600 700 800" },
      { rowNumber: 4, firstName: "Ola" },
    ]);
  });

  it("nie czyta kolumny zdrowotnej nawet po ręcznej zmianie mapowania", () => {
    const mapping = detectColumns(["Imię", "Alergie"]).map((m) =>
      m.reason === "health" ? { ...m, field: "notes" as const } : m
    );
    const rows = applyColumnMapping([["Ania", "lateks"]], mapping);
    expect(rows).toEqual([{ rowNumber: 2, firstName: "Ania" }]);
  });

  it("notatka tylko po włączeniu kolumny", () => {
    const off = detectColumns(["Imię", "Notatki"]);
    expect(applyColumnMapping([["Ania", "lubi kawę"]], off)).toEqual([{ rowNumber: 2, firstName: "Ania" }]);
    const on = off.map((m) => (m.suggestedField === "notes" ? { ...m, field: m.suggestedField } : m));
    expect(applyColumnMapping([["Ania", "lubi kawę"]], on)).toEqual([
      { rowNumber: 2, firstName: "Ania", notes: "lubi kawę" },
    ]);
  });

  it("dwie kolumny na to samo pole po ręcznej zmianie — wygrywa pierwsza", () => {
    const mapping = detectColumns(["Telefon", "Tel"]).map((m) => ({ ...m, field: "phone" as const }));
    expect(applyColumnMapping([["600700800", "500600700"]], mapping)).toEqual([
      { rowNumber: 2, phone: "600700800" },
    ]);
  });

  it("krótszy wiersz i komórki null; numeracja od 1 przy wklejce bez nagłówków", () => {
    const mapping = detectColumns(["Imię", "Telefon"]);
    expect(applyColumnMapping([["Ania"], [null, "600700800"]], mapping, 1)).toEqual([
      { rowNumber: 1, firstName: "Ania" },
      { rowNumber: 2, phone: "600700800" },
    ]);
  });

  it("pusta lista wierszy", () => {
    expect(applyColumnMapping([], detectColumns(["Imię"]))).toEqual([]);
  });
});
