/**
 * formatPLN: kwoty w raportach jako "32 640,00 zł" — dwa miejsca po przecinku,
 * separator tysięcy od czterech cyfr, "—" dla brakującej kwoty.
 *
 * Intl wstawia twardą spację (U+00A0) albo — zależnie od wersji ICU — wąską
 * twardą spację (U+202F). Porównujemy po zamianie obu na zwykłą spację,
 * a osobny test pilnuje, że w wyniku nie ma zwykłej (łamliwej) spacji.
 */
import { describe, expect, it } from "vitest";
import { formatPLN, MISSING_AMOUNT } from "@/lib/format-pln";

const normalize = (text: string): string => text.replace(/[\u00a0\u202f]/g, " ");
const fmt = (amount: Parameters<typeof formatPLN>[0]): string => normalize(formatPLN(amount));

describe("formatPLN — liczby", () => {
  it("zero", () => {
    expect(fmt(0)).toBe("0,00 zł");
  });

  it("kwota poniżej tysiąca", () => {
    expect(fmt(80)).toBe("80,00 zł");
  });

  it("kwota czterocyfrowa ma separator tysięcy", () => {
    expect(fmt(1234.5)).toBe("1 234,50 zł");
  });

  it("kwota z raportu demo", () => {
    expect(fmt(32640)).toBe("32 640,00 zł");
  });

  it("duża kwota grupuje każde trzy cyfry", () => {
    expect(fmt(1234567.891)).toBe("1 234 567,89 zł");
  });

  it("zaokrągla do groszy", () => {
    expect(fmt(19.994)).toBe("19,99 zł");
    expect(fmt(19.996)).toBe("20,00 zł");
  });

  it("kwota ujemna (zwrot, strata) z minusem", () => {
    expect(fmt(-1234.5)).toBe("-1 234,50 zł");
  });

  it("minus zero i ujemna kwota zaokrąglona do zera bez minusa", () => {
    expect(fmt(-0)).toBe("0,00 zł");
    expect(fmt(-0.001)).toBe("0,00 zł");
    expect(fmt(-0.004)).toBe("0,00 zł");
    expect(fmt(-0.005)).toBe("-0,01 zł");
  });
});

describe("formatPLN — napisy z bazy (numeric)", () => {
  it("napis z kropką dziesiętną", () => {
    expect(fmt("80.00")).toBe("80,00 zł");
    expect(fmt("32640.00")).toBe("32 640,00 zł");
  });

  it("napis ujemny i ze spacjami na brzegach", () => {
    expect(fmt("-15.5")).toBe("-15,50 zł");
    expect(fmt(" 1234.5 ")).toBe("1 234,50 zł");
  });

  it("napis „0.00” to zero, nie brak danych", () => {
    expect(fmt("0.00")).toBe("0,00 zł");
  });
});

describe("formatPLN — brak danych", () => {
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["nieskończoność", Number.POSITIVE_INFINITY],
    ["minus nieskończoność", Number.NEGATIVE_INFINITY],
    ["pusty napis", ""],
    ["same spacje", "   "],
    ["napis nie-liczba", "abc"],
    ["napis z przecinkiem dziesiętnym", "12,50"],
    ["napis z liczbą i tekstem", "12abc"],
  ])("%s → kreska", (_label, amount) => {
    expect(formatPLN(amount)).toBe(MISSING_AMOUNT);
  });

  it("kreska to pauza, nie zero", () => {
    expect(MISSING_AMOUNT).toBe("—");
  });
});

describe("formatPLN — spacje", () => {
  it("separator tysięcy i odstęp przed „zł” są niełamliwe", () => {
    const text = formatPLN(32640);
    expect(text).not.toMatch(/ /);
    expect(text).toMatch(/^32[\u00a0\u202f]640,00[\u00a0\u202f]zł$/);
  });
});
