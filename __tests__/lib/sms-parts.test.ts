/**
 * Licznik części SMS (`countSmsParts`): GSM-7 160/153, znaki rozszerzenia GSM
 * liczą się jako 2, jeden znak spoza GSM-7 przełącza całą wiadomość na UCS-2
 * (70/67), emoji spoza podstawowej płaszczyzny = 2 jednostki. Limity
 * dostawcy: GSM-7 maks. 7 części, UCS-2 maks. 16, łącznie maks. 1071 jednostek.
 */
import { describe, it, expect } from "vitest";
import { countSmsParts, SMS_MAX_UNITS, SMS_PART_LIMITS } from "@/lib/sms-parts";
import { toGsm7Basic, toPolishSmsText } from "@/lib/sms-text";

const a = (n: number) => "a".repeat(n);

describe("countSmsParts: GSM-7", () => {
  it.each([
    ["pusta treść", "", 0, 0],
    ["1 znak", "a", 1, 1],
    ["160 znaków", a(160), 160, 1],
    ["161 znaków", a(161), 161, 2],
    ["306 znaków (2 × 153)", a(306), 306, 2],
    ["307 znaków", a(307), 307, 3],
    ["459 znaków (3 × 153)", a(459), 459, 3],
    ["460 znaków", a(460), 460, 4],
    ["1071 znaków (7 × 153)", a(1071), 1071, 7],
    [
      "podstawowa tabela bez liter i cyfr",
      "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!#¤%&'()*+,-./:;<=>?¡ÄÖÑÜ§¿äöñüà",
      61,
      1,
    ],
    ["nowa linia i powrót karetki to znaki podstawowe", "a\nb\r\nc", 6, 1],
    ["cudzysłów prosty", '"Salon"', 7, 1],
  ] as const)("%s → %i jednostek, %i części", (_n, text, units, parts) => {
    expect(countSmsParts(text)).toEqual({ encoding: "gsm7", units, parts, tooLong: false });
  });
});

describe("countSmsParts: tabela rozszerzenia GSM liczy się jako 2", () => {
  it.each(["^", "{", "}", "\\", "[", "~", "]", "|", "€", "\f"])("%j → 2 jednostki, GSM-7", (char) => {
    expect(countSmsParts(char)).toEqual({ encoding: "gsm7", units: 2, parts: 1, tooLong: false });
  });

  it.each([
    ["159 + € = 161 jednostek → 2 części", a(159) + "€", 161, 2],
    ["158 + € = 160 jednostek → 1 część", a(158) + "€", 160, 1],
    ["80 × [ = 160 jednostek → 1 część", "[".repeat(80), 160, 1],
    ["81 × [ = 162 jednostki → 2 części", "[".repeat(81), 162, 2],
  ] as const)("%s", (_n, text, units, parts) => {
    expect(countSmsParts(text)).toMatchObject({ encoding: "gsm7", units, parts });
  });

  it("znak rozszerzenia na granicy części nie jest dzielony (przechodzi do następnej)", () => {
    // 152 + € (2) = 154 > 153: € zaczyna drugą część; 152 + 2 + 152 = 306 jednostek, ale 3 części.
    expect(countSmsParts(a(152) + "€" + a(152))).toMatchObject({ encoding: "gsm7", units: 306, parts: 3 });
    // Ten sam rozmiar bez znaku na granicy: 2 części.
    expect(countSmsParts(a(151) + "€" + a(153))).toMatchObject({ units: 306, parts: 2 });
  });
});

describe("countSmsParts: UCS-2", () => {
  it.each([
    ["jedna polska litera przełącza całą wiadomość", "ą", 1, 1],
    ["70 znaków z „ą”", "ą" + a(69), 70, 1],
    ["71 znaków z „ą”", "ą" + a(70), 71, 2],
    ["134 znaki (2 × 67)", "ą" + a(133), 134, 2],
    ["135 znaków", "ą" + a(134), 135, 3],
    ["polski cudzysłów „”", "„Salon”", 7, 1],
    ["półpauza", "a – b", 5, 1],
    ["emoji spoza BMP = 2 jednostki", "💅", 2, 1],
    ["emoji złożone (ZWJ) — każda jednostka UTF-16", "💇‍♀️", 5, 1],
    ["68 znaków + emoji + „ą” = 71 → 2 części", a(68) + "💅" + "ą", 71, 2],
    ["znak spoza GSM-7 z alfabetu łacińskiego (ô)", "ô", 1, 1],
    ["twarda spacja", "a\xa0b", 3, 1],
  ] as const)("%s → %i jednostek, %i części", (_n, text, units, parts) => {
    expect(countSmsParts(text)).toEqual({ encoding: "ucs2", units, parts, tooLong: false });
  });

  it("emoji na granicy części nie jest dzielone (para zastępcza w całości w następnej części)", () => {
    // 66 + 💅 (2) = 68 > 67: emoji zaczyna drugą część.
    expect(countSmsParts("ą" + a(65) + "💅" + a(66))).toMatchObject({ encoding: "ucs2", units: 134, parts: 3 });
    expect(countSmsParts("ą" + a(64) + "💅" + a(67))).toMatchObject({ encoding: "ucs2", units: 134, parts: 2 });
  });
});

describe("countSmsParts: limity dostawcy", () => {
  it.each([
    ["GSM-7 1071 jednostek (7 części)", a(1071), 7, false],
    ["GSM-7 1072 jednostek (8 części)", a(1072), 8, true],
    ["GSM-7 1070 + € = 1072 jednostki", a(1070) + "€", 8, true],
    ["UCS-2 1071 jednostek (16 części)", "ą" + a(1070), 16, false],
    ["UCS-2 1072 jednostek (16 części, ponad 1071)", "ą" + a(1071), 16, true],
    ["UCS-2 1073 jednostek (17 części)", "ą" + a(1072), 17, true],
  ] as const)("%s → %i części, za długa: %s", (_n, text, parts, tooLong) => {
    expect(countSmsParts(text)).toMatchObject({ parts, tooLong });
  });

  it("stałe zgodne z dokumentacją dostawcy", () => {
    expect(SMS_PART_LIMITS).toEqual({
      gsm7: { single: 160, multi: 153, maxParts: 7 },
      ucs2: { single: 70, multi: 67, maxParts: 16 },
    });
    expect(SMS_MAX_UNITS).toBe(7 * 153);
  });
});

describe("countSmsParts na tekście końcowym (po transliteracji)", () => {
  const RAW = "Przypomnienie: Twoja wizyta w salonie „Łąka” jutro o 14:00. Do zobaczenia! 💅";

  it("po toGsm7Basic zawsze GSM-7 (bez ogonków i emoji)", () => {
    const text = toGsm7Basic(RAW);
    expect(countSmsParts(text)).toEqual({ encoding: "gsm7", units: text.length, parts: 1, tooLong: false });
  });

  it("po toPolishSmsText z ogonkami → UCS-2 i więcej części niż GSM-7", () => {
    const gsm = countSmsParts(toGsm7Basic(RAW));
    const pl = countSmsParts(toPolishSmsText(RAW));
    expect(pl.encoding).toBe("ucs2");
    expect(pl.parts).toBeGreaterThan(gsm.parts);
  });

  it("toGsm7Basic nie zostawia znaku rozszerzenia (tylko podstawowa tabela)", () => {
    const text = toGsm7Basic("a^b{c}d\\e[f~g]h|i€j");
    expect(countSmsParts(text).units).toBe(text.length);
  });
});
