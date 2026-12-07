/**
 * Miasto i dzielnica salonu (src/lib/salon-city.ts): normalizacja, walidacja i pola schematu
 * wspólne dla API (PUT /api/salons/[id], POST /api/register-subscription) i formularzy.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SALON_CITY_INVALID_MESSAGE,
  SALON_CITY_MAX_LENGTH,
  SALON_DISTRICT_MAX_LENGTH,
  formatSalonLocality,
  isValidSalonPlaceName,
  normalizeSalonPlaceName,
  salonCityField,
  salonDistrictField,
} from "@/lib/salon-city";

/** Znak łączący „ostry akcent” (zapis rozłożony litery z akcentem). */
const COMBINING_ACUTE = String.fromCodePoint(0x301);

describe("normalizeSalonPlaceName", () => {
  it.each([
    ["szczecin", "Szczecin"],
    ["  Szczecin  ", "Szczecin"],
    ["łódź", "Łódź"],
    ["żary", "Żary"],
    ["Bielsko-Biała", "Bielsko-Biała"],
    ["bielsko - biała", "Bielsko-biała"],
    ["Bielsko -Biała", "Bielsko-Biała"],
    ["Kędzierzyn-Koźle", "Kędzierzyn-Koźle"],
    ["Nowe   Miasto", "Nowe Miasto"],
    ["nowe miasto nad Pilicą", "Nowe miasto nad Pilicą"],
    ["Zielona\tGóra", "Zielona Góra"],
    ["osiedle 1000-lecia", "Osiedle 1000-lecia"],
  ])("%j → %j", (input, expected) => {
    expect(normalizeSalonPlaceName(input)).toBe(expected);
  });

  it("polskie litery zostają (bez zamiany na ASCII)", () => {
    expect(normalizeSalonPlaceName("Świnoujście")).toBe("Świnoujście");
  });

  it("zapis rozłożony (e + znak łączący) sklejany do jednej litery (NFC)", () => {
    expect(normalizeSalonPlaceName(`e${COMBINING_ACUTE}lk`)).toBe("Élk");
  });

  it.each(["", "   ", "\t\n"])("pusty wpis %j → null", (input) => {
    expect(normalizeSalonPlaceName(input)).toBeNull();
  });

  it.each([null, undefined, 42, {}])("nie-napis %j → null", (input) => {
    expect(normalizeSalonPlaceName(input)).toBeNull();
  });
});

describe("normalizeSalonPlaceName: łączniki z autokorekty", () => {
  it("zamienia półpauzę i pauzę na zwykły myślnik", () => {
    expect(normalizeSalonPlaceName("Bielsko–Biała")).toBe("Bielsko-Biała");
    expect(normalizeSalonPlaceName("Bielsko — Biała")).toBe("Bielsko-Biała");
    expect(normalizeSalonPlaceName("Kędzierzyn‐Koźle")).toBe("Kędzierzyn-Koźle");
  });
});

describe("isValidSalonPlaceName", () => {
  const ok = (value: string) => isValidSalonPlaceName(value, 2, SALON_CITY_MAX_LENGTH);

  it.each(["Szczecin", "Bielsko-Biała", "Nowe Miasto", "Św. Katarzyna", "Ząb", "Osiedle 1000-lecia", "Wola (Warszawa)"])(
    "przyjmuje %j",
    (value) => {
      expect(ok(value)).toBe(true);
    }
  );

  it.each([
    ["jeden znak", "A"],
    ["same cyfry", "1234"],
    ["myślnik na początku", "-Szczecin"],
    ["myślnik na końcu", "Szczecin-"],
    ["znak spoza listy", "Szczecin!"],
    ["znacznik HTML", "<b>Szczecin</b>"],
    ["ukośnik", "Szczecin/Police"],
  ])("odrzuca: %s", (_label, value) => {
    expect(ok(value)).toBe(false);
  });

  it("długość liczona w znakach, nie w bajtach: 60 liter z ogonkiem mieści się w limicie", () => {
    expect(ok("Ą".repeat(SALON_CITY_MAX_LENGTH))).toBe(true);
    expect(ok("Ą".repeat(SALON_CITY_MAX_LENGTH + 1))).toBe(false);
  });
});

describe("salonCityField i salonDistrictField (schemat Zod)", () => {
  const schema = z.object({ city: salonCityField, district: salonDistrictField });

  it("wartość po normalizacji w danych wyjściowych", () => {
    expect(schema.parse({ city: " bielsko - Biała ", district: "stare  miasto" })).toEqual({
      city: "Bielsko-Biała",
      district: "Stare miasto",
    });
  });

  it("pusty napis i same spacje → null; jawny null → null", () => {
    expect(schema.parse({ city: "", district: "   " })).toEqual({ city: null, district: null });
    expect(schema.parse({ city: null, district: null })).toEqual({ city: null, district: null });
  });

  it("klucz pominięty zostaje pominięty (zapis częściowy: kolumna bez zmian)", () => {
    const parsed = schema.parse({});
    expect(Object.hasOwn(parsed, "city")).toBe(false);
    expect(Object.hasOwn(parsed, "district")).toBe(false);
  });

  it("granice długości: miasto 2–60, dzielnica 2–80", () => {
    expect(schema.safeParse({ city: "Ab" }).success).toBe(true);
    expect(schema.safeParse({ city: "A".repeat(SALON_CITY_MAX_LENGTH) }).success).toBe(true);
    expect(schema.safeParse({ city: "A".repeat(SALON_CITY_MAX_LENGTH + 1) }).success).toBe(false);
    expect(schema.safeParse({ district: "A".repeat(SALON_DISTRICT_MAX_LENGTH) }).success).toBe(true);
    expect(schema.safeParse({ district: "A".repeat(SALON_DISTRICT_MAX_LENGTH + 1) }).success).toBe(false);
  });

  it("spacje zwijane przed sprawdzeniem długości: 60 liter z odstępami na brzegach przechodzi", () => {
    expect(schema.parse({ city: `   ${"a".repeat(SALON_CITY_MAX_LENGTH)}   ` }).city).toHaveLength(SALON_CITY_MAX_LENGTH);
  });

  it("bardzo długi surowy wpis odrzucony przed normalizacją", () => {
    expect(schema.safeParse({ city: " ".repeat(500) + "Szczecin" }).success).toBe(false);
  });

  it("błąd ma polski komunikat pola", () => {
    const result = schema.safeParse({ city: "X" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe(SALON_CITY_INVALID_MESSAGE);
  });

  it.each([42, true, ["Szczecin"]])("nie-napis %j → błąd", (city) => {
    expect(schema.safeParse({ city }).success).toBe(false);
  });
});

describe("formatSalonLocality", () => {
  it("dzielnica i miasto", () => {
    expect(formatSalonLocality("Szczecin", "Pogodno")).toBe("Pogodno, Szczecin");
  });

  it("samo miasto albo sama dzielnica", () => {
    expect(formatSalonLocality("Szczecin", null)).toBe("Szczecin");
    expect(formatSalonLocality(null, "Pogodno")).toBe("Pogodno");
  });

  it("nic do pokazania → null", () => {
    expect(formatSalonLocality(null, null)).toBeNull();
    expect(formatSalonLocality(undefined, undefined, "ul. Krótka 1")).toBeNull();
  });

  it("miasto już w adresie (bez względu na wielkość liter) → bez powtórzenia", () => {
    expect(formatSalonLocality("Szczecin", null, "ul. Kwiatowa 15, 70-001 SZCZECIN")).toBeNull();
    expect(formatSalonLocality("Szczecin", "Pogodno", "ul. Kwiatowa 15, 70-001 Szczecin")).toBe("Pogodno");
  });

  it("adres bez miasta → miasto pokazane", () => {
    expect(formatSalonLocality("Szczecin", null, "ul. Kwiatowa 15")).toBe("Szczecin");
  });

  it("nie uznaje miasta za obecne, gdy jest tylko częścią nazwy ulicy", () => {
    expect(formatSalonLocality("Bytom", null, "ul. Bytomska 3")).toBe("Bytom");
    expect(formatSalonLocality("Koło", null, "ul. Kołobrzeska 1")).toBe("Koło");
  });

  it("rozpoznaje miasto jako całe słowo, także po polskich literach i z kodem pocztowym", () => {
    expect(formatSalonLocality("Bytom", null, "ul. Bytomska 3, 41-900 Bytom")).toBeNull();
    expect(formatSalonLocality("Szczecin", null, "70-001 Szczecin")).toBeNull();
    expect(formatSalonLocality("Łódź", null, "ul. Piotrkowska 1, 90-001 łódź")).toBeNull();
  });

  it("obsługuje nazwy wielowyrazowe i z myślnikiem", () => {
    expect(formatSalonLocality("Nowe Miasto", null, "ul. Rynek 1, Nowe  Miasto")).toBeNull();
    expect(formatSalonLocality("Nowe Miasto", null, "ul. Rynek 1")).toBe("Nowe Miasto");
    expect(formatSalonLocality("Bielsko-Biała", null, "43-300 Bielsko-Biała")).toBeNull();
    expect(formatSalonLocality("Bielsko-Biała", "Aleksandrowice", "ul. Cieszyńska 2")).toBe(
      "Aleksandrowice, Bielsko-Biała"
    );
  });

  it("rozpoznaje miasto na samym początku adresu", () => {
    expect(formatSalonLocality("Szczecin", null, "Szczecin, ul. Kwiatowa 15")).toBeNull();
    expect(formatSalonLocality("Bytom", null, "Bytomska 3")).toBe("Bytom");
  });

  it("nie używa lookbehind we wzorcu (Safari < 16.4 rzuca SyntaxError)", () => {
    const source = readFileSync("src/lib/salon-city.ts", "utf8");
    expect(source).not.toContain("(?<");
  });

  it("nie traktuje znaków regex w nazwie jako wzorca", () => {
    expect(formatSalonLocality("St. (Test)", null, "ul. A 1, St. (Test)")).toBeNull();
    expect(formatSalonLocality("A.B", null, "ul. AxB 1")).toBe("A.B");
  });
});
