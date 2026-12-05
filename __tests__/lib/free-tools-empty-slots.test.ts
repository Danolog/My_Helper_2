/**
 * Kalkulator pustych terminów: walidacja pól i rachunek strat
 * (src/lib/free-tools/empty-slots.ts). Liczone w przeglądarce, bez serwera.
 */
import { describe, expect, it } from "vitest";
import {
  NBSP,
  calculateEmptySlotsLoss,
  evaluateEmptySlots,
  formatOneDecimal,
  formatPln,
  parseDecimalInput,
  type EmptySlotsFormValues,
} from "@/lib/free-tools/empty-slots";

/** 2 stanowiska × 40 h, wizyta 60 min, 120 zł, 15% pustych, 5% nieprzyjść. */
const TYPICAL: EmptySlotsFormValues = {
  stations: "2",
  hoursPerWeek: "40",
  visitMinutes: "60",
  averagePrice: "120",
  emptyPercent: "15",
  noShowPercent: "5",
};

describe("parseDecimalInput — polski zapis liczby", () => {
  it.each([
    ["120", 120],
    ["99,5", 99.5],
    ["99.5", 99.5],
    ["1 200", 1200],
    [`1${NBSP}200,50`, 1200.5],
    [" 7 ", 7],
    ["0", 0],
  ])("%j → %d", (raw, expected) => {
    expect(parseDecimalInput(raw)).toBe(expected);
  });

  it.each(["", "  ", "abc", "-5", "1,2,3", "1.2.3", "12zł", "1e3", ",5"])("%j → null", (raw) => {
    expect(parseDecimalInput(raw)).toBeNull();
  });
});

describe("evaluateEmptySlots — rachunek", () => {
  it("typowy salon: 80 terminów, 12 pustych, 3,4 nieprzyjścia, 8008 zł miesięcznie, 96 096 zł rocznie", () => {
    const evaluation = evaluateEmptySlots(TYPICAL);
    expect(evaluation.ok).toBe(true);
    if (!evaluation.ok) return;
    expect(evaluation.result.slotsPerWeek).toBe(80);
    expect(evaluation.result.emptySlotsPerWeek).toBe(12);
    expect(evaluation.result.noShowsPerWeek).toBeCloseTo(3.4, 10);
    expect(evaluation.result.lostVisitsPerWeek).toBeCloseTo(15.4, 10);
    // 15,4 wizyty × 120 zł × 52 tygodnie = 96 096 zł; miesiąc = rok / 12.
    expect(evaluation.result.lostPerYear).toBe(96_096);
    expect(evaluation.result.lostPerMonth).toBe(8_008);
  });

  it("nieprzyjścia liczone od zarezerwowanych: 100% pustych daje zero nieprzyjść", () => {
    const evaluation = evaluateEmptySlots({ ...TYPICAL, emptyPercent: "100", noShowPercent: "100" });
    expect(evaluation.ok && evaluation.result.noShowsPerWeek).toBe(0);
    expect(evaluation.ok && evaluation.result.lostVisitsPerWeek).toBe(80);
  });

  it("50% pustych i 100% nieprzyjść: przepadają wszystkie terminy, nie więcej", () => {
    const evaluation = evaluateEmptySlots({ ...TYPICAL, emptyPercent: "50", noShowPercent: "100" });
    expect(evaluation.ok).toBe(true);
    if (!evaluation.ok) return;
    expect(evaluation.result.lostVisitsPerWeek).toBe(evaluation.result.slotsPerWeek);
  });

  it("0% pustych i 0% nieprzyjść: zero strat", () => {
    const evaluation = evaluateEmptySlots({ ...TYPICAL, emptyPercent: "0", noShowPercent: "0" });
    expect(evaluation.ok && evaluation.result.lostPerYear).toBe(0);
    expect(evaluation.ok && evaluation.result.lostPerMonth).toBe(0);
  });

  it("ułamki z przecinkiem: 37,5 h, wizyta 45 min, cena 89,90 zł", () => {
    const evaluation = evaluateEmptySlots({
      ...TYPICAL,
      stations: "1",
      hoursPerWeek: "37,5",
      visitMinutes: "45",
      averagePrice: "89,90",
      emptyPercent: "10",
      noShowPercent: "0",
    });
    expect(evaluation.ok).toBe(true);
    if (!evaluation.ok) return;
    expect(evaluation.result.slotsPerWeek).toBe(50);
    // 5 wizyt × 89,90 zł × 52 = 23 374 zł
    expect(evaluation.result.lostPerYear).toBe(23_374);
    expect(evaluation.result.lostPerMonth).toBe(Math.round(23_374 / 12));
  });

  it("wartości skrajne dozwolone: 50 stanowisk × 100 h, wizyta 5 min, 10 000 zł", () => {
    const evaluation = evaluateEmptySlots({
      stations: "50",
      hoursPerWeek: "100",
      visitMinutes: "5",
      averagePrice: "10000",
      emptyPercent: "100",
      noShowPercent: "0",
    });
    expect(evaluation.ok).toBe(true);
    if (!evaluation.ok) return;
    expect(evaluation.result.slotsPerWeek).toBe(60_000);
    expect(Number.isFinite(evaluation.result.lostPerYear)).toBe(true);
    expect(evaluation.result.lostPerYear).toBe(60_000 * 10_000 * 52);
  });

  it("calculateEmptySlotsLoss działa na liczbach po walidacji", () => {
    const result = calculateEmptySlotsLoss({
      stations: 1,
      hoursPerWeek: 10,
      visitMinutes: 60,
      averagePrice: 100,
      emptyPercent: 10,
      noShowPercent: 0,
    });
    expect(result.lostPerYear).toBe(5_200);
  });
});

describe("evaluateEmptySlots — błędne dane", () => {
  it("puste pola: błąd przy każdym polu", () => {
    const evaluation = evaluateEmptySlots({
      stations: "",
      hoursPerWeek: "",
      visitMinutes: "",
      averagePrice: "",
      emptyPercent: "",
      noShowPercent: "",
    });
    expect(evaluation.ok).toBe(false);
    if (evaluation.ok) return;
    expect(Object.keys(evaluation.errors).sort()).toEqual(
      ["averagePrice", "emptyPercent", "hoursPerWeek", "noShowPercent", "stations", "visitMinutes"].sort()
    );
    expect(evaluation.errors.stations).toBe("Liczba stanowisk: wpisz liczbę.");
  });

  it.each([
    ["stations", "0", "Liczba stanowisk: od 1 do 50."],
    ["stations", "51", "Liczba stanowisk: od 1 do 50."],
    ["stations", "2,5", "Liczba stanowisk: wpisz liczbę całkowitą."],
    ["hoursPerWeek", "101", "Godziny pracy w tygodniu: od 1 do 100."],
    ["visitMinutes", "4", "Średni czas wizyty: od 5 do 600."],
    ["averagePrice", "0", "Średnia cena wizyty: od 1 do 10000."],
    ["emptyPercent", "101", "Odsetek pustych terminów: od 0 do 100."],
    ["noShowPercent", "-1", "Odsetek nieprzyjść: wpisz liczbę."],
    ["averagePrice", "sto", "Średnia cena wizyty: wpisz liczbę."],
  ] as const)("%s = %j → %s", (field, raw, message) => {
    const evaluation = evaluateEmptySlots({ ...TYPICAL, [field]: raw });
    expect(evaluation.ok).toBe(false);
    if (evaluation.ok) return;
    expect(evaluation.errors).toEqual({ [field]: message });
  });
});

describe("formatowanie", () => {
  it("formatPln: pełne złote, spacje niełamliwe w tysiącach i przed „zł”", () => {
    expect(formatPln(0)).toBe(`0${NBSP}zł`);
    expect(formatPln(999)).toBe(`999${NBSP}zł`);
    expect(formatPln(8008)).toBe(`8${NBSP}008${NBSP}zł`);
    expect(formatPln(1_234_567.6)).toBe(`1${NBSP}234${NBSP}568${NBSP}zł`);
  });

  it("formatOneDecimal: przecinek, bez „,0”", () => {
    expect(formatOneDecimal(80)).toBe("80");
    expect(formatOneDecimal(3.4)).toBe("3,4");
    expect(formatOneDecimal(3.04)).toBe("3");
    expect(formatOneDecimal(15.46)).toBe("15,5");
  });
});
