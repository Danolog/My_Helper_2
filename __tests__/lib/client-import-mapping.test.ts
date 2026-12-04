import { describe, expect, it } from "vitest";
import { detectColumns, type ColumnMapping } from "@/lib/client-import/columns";
import {
  MAPPING_SAMPLE_ROWS,
  blockingColumn,
  canSwapNames,
  columnSamples,
  detectColumnsWithSample,
  hasNameColumn,
  hasNotesColumn,
  mapRows,
  setColumnField,
  swapRowNames,
} from "@/lib/client-import/mapping";

const fieldOf = (mapping: ColumnMapping[], index: number) =>
  mapping.find((m) => m.index === index)?.field ?? null;

describe("detectColumnsWithSample — próbka do reguły „Numer”", () => {
  it("bierze 50 pierwszych wierszy, nie tylko dwa z karty", () => {
    // Dwa pierwsze wyglądają na telefony, trzeci to numer klientki Booksy.
    const rows = [["600700800"], ["601700800"], ["17"], ...Array.from({ length: 10 }, () => ["602700800"])];
    expect(detectColumnsWithSample(["Numer"], rows)[0]!.field).toBeNull();
    expect(detectColumnsWithSample(["Numer"], rows)[0]!.reason).toBe("numberNotPhone");
  });

  it("wartość poza próbką nie zmienia decyzji (próbka ma stały rozmiar)", () => {
    const rows = [...Array.from({ length: MAPPING_SAMPLE_ROWS }, () => ["600700800"]), ["17"]];
    expect(detectColumnsWithSample(["Numer"], rows)[0]!.field).toBe("phone");
  });
});

describe("setColumnField i blockingColumn — wykluczenia", () => {
  const base = detectColumns(["Imię i nazwisko", "Imię", "Telefon", "Alergie", "Uwagi"], []);

  it("detectColumns: Imię po „Imię i nazwisko” jest Pomiń, Alergie zablokowane, Uwagi domyślnie Pomiń", () => {
    expect(base.map((m) => m.field)).toEqual(["fullName", null, "phone", null, null]);
    expect(base[3]!.locked).toBe(true);
    expect(base[4]!.reason).toBe("notesOptIn");
  });

  it("nie da się ustawić Imienia, gdy inna kolumna ma „Imię i nazwisko” (i odwrotnie)", () => {
    expect(blockingColumn(base, 1, "firstName")?.index).toBe(0);
    expect(blockingColumn(base, 1, "lastName")?.index).toBe(0);
    expect(fieldOf(setColumnField(base, 1, "firstName"), 1)).toBeNull();

    const split = setColumnField(setColumnField(base, 0, null), 1, "firstName");
    expect(fieldOf(split, 1)).toBe("firstName");
    expect(blockingColumn(split, 0, "fullName")?.index).toBe(1);
    expect(fieldOf(setColumnField(split, 0, "fullName"), 0)).toBeNull();
  });

  it("to samo pole w dwóch kolumnach jest zablokowane", () => {
    expect(blockingColumn(base, 4, "phone")?.index).toBe(2);
    expect(fieldOf(setColumnField(base, 4, "phone"), 4)).toBeNull();
  });

  it("kolumna zdrowotna zostaje Pomiń przy każdej próbie zmiany", () => {
    for (const field of ["notes", "firstName", "email"] as const) {
      const next = setColumnField(base, 3, field);
      expect(fieldOf(next, 3)).toBeNull();
      expect(next[3]!.locked).toBe(true);
    }
  });

  it("zablokowana kolumna nie blokuje innym pól", () => {
    const locked: ColumnMapping[] = [{ ...base[3]!, field: "email" }];
    expect(blockingColumn(locked, 9, "email")).toBeNull();
  });

  it("nieznany indeks nic nie zmienia; własne pole kolumny nie blokuje jej samej", () => {
    expect(setColumnField(base, 99, "email")).toEqual(base);
    expect(blockingColumn(base, 2, "phone")).toBeNull();
  });

  it("Notatka włączona ręcznie liczy się do oświadczenia z kroku 5", () => {
    expect(hasNotesColumn(base)).toBe(false);
    expect(hasNotesColumn(setColumnField(base, 4, "notes"))).toBe(true);
  });
});

describe("hasNameColumn i canSwapNames", () => {
  it("wymaga kolumny Imię albo „Imię i nazwisko”", () => {
    expect(hasNameColumn(detectColumns(["Telefon", "Nazwisko"]))).toBe(false);
    expect(hasNameColumn(detectColumns(["Imię"]))).toBe(true);
    expect(hasNameColumn(detectColumns(["Klientka"]))).toBe(true);
  });

  it("zamiana ma sens przy obu kolumnach albo „Imię i nazwisko”, nie przy samym Imieniu", () => {
    expect(canSwapNames(detectColumns(["Imię"]))).toBe(false);
    expect(canSwapNames(detectColumns(["Imię", "Nazwisko"]))).toBe(true);
    expect(canSwapNames(detectColumns(["Imię i nazwisko"]))).toBe(true);
  });
});

describe("columnSamples", () => {
  it("pierwsze dwie niepuste wartości, przycięte", () => {
    expect(columnSamples([[" "], [" Ala "], [""], ["Ola"], ["Ewa"]], 0)).toEqual(["Ala", "Ola"]);
    expect(columnSamples([["a"]], 3)).toEqual([]);
  });
});

describe("swapRowNames i mapRows", () => {
  it("osobne kolumny: zamienia wartości", () => {
    expect(swapRowNames({ rowNumber: 2, firstName: "Kowalska", lastName: "Anna" })).toEqual({
      rowNumber: 2,
      firstName: "Anna",
      lastName: "Kowalska",
    });
    expect(swapRowNames({ rowNumber: 2, lastName: "Anna" })).toEqual({ rowNumber: 2, firstName: "Anna" });
  });

  it("„Imię i nazwisko”: pierwszy wyraz to nazwisko, reszta to imię; jeden wyraz zostaje imieniem", () => {
    expect(swapRowNames({ rowNumber: 3, fullName: "Kowalska Anna Maria", phone: "600" })).toEqual({
      rowNumber: 3,
      firstName: "Anna Maria",
      lastName: "Kowalska",
      phone: "600",
    });
    expect(swapRowNames({ rowNumber: 4, fullName: "Ania" })).toEqual({ rowNumber: 4, fullName: "Ania" });
    expect(swapRowNames({ rowNumber: 5, phone: "600" })).toEqual({ rowNumber: 5, phone: "600" });
  });

  it("mapRows: mapowanie, numeracja i zamiana; kolumna zdrowotna nie trafia do wierszy", () => {
    const mapping = detectColumns(["Nazwisko", "Imię", "Alergie"]);
    const rows = [["Anna", "Kowalska", "lateks"]];
    expect(mapRows(rows, mapping, { firstRowNumber: 2, swapNames: false })).toEqual([
      { rowNumber: 2, lastName: "Anna", firstName: "Kowalska" },
    ]);
    const swapped = mapRows(rows, mapping, { firstRowNumber: 1, swapNames: true });
    expect(swapped).toEqual([{ rowNumber: 1, firstName: "Anna", lastName: "Kowalska" }]);
    expect(JSON.stringify(swapped)).not.toContain("lateks");
  });
});
