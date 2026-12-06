/**
 * Bony podarunkowe 1a — funkcje czyste: kwoty netto + VAT, rodzaj bonu pod VAT, kod bonu i jego
 * skrót, NIP salonu, dane sprzedawcy i walidacja definicji (bez bazy).
 */
import { describe, expect, it } from "vitest";
import { parseSalonNip, readSalonNip } from "@/lib/salon-nip";
import {
  VOUCHER_CODE_ALPHABET,
  VOUCHER_CODE_LENGTH,
  generateVoucherCode,
  hashVoucherCode,
  newVoucherCode,
  normalizeVoucherCode,
} from "@/lib/vouchers/code";
import { VOUCHER_VAT_RATES } from "@/lib/vouchers/constants";
import { voucherDefinitionActiveSchema, voucherDefinitionSchema } from "@/lib/vouchers/definition-schema";
import { formatGr, grToPlnInput, parsePlnToGr, voucherPrice } from "@/lib/vouchers/money";
import { missingVoucherSellerFields, voucherSellerDataMessage } from "@/lib/vouchers/seller-data";
import { voucherVatKind } from "@/lib/vouchers/vat-kind";

/** NIP fikcyjny z poprawną sumą kontrolną. */
const VALID_NIP = "1234563218";
const SERVICE_ID = "3f9c2b1a-5d4e-4c3b-9a2f-1e0d9c8b7a65";

describe("voucherPrice: netto + VAT = brutto (w groszach)", () => {
  it.each([
    ["23", 10000, 2300, 12300],
    ["8", 10000, 800, 10800],
    ["5", 10000, 500, 10500],
    ["0", 10000, 0, 10000],
    ["zw", 10000, 0, 10000],
  ] as const)("stawka %s: 100 zł netto", (rate, net, vat, gross) => {
    expect(voucherPrice(net, rate)).toEqual({ netGr: net, vatGr: vat, grossGr: gross });
  });

  it("zaokrąglenie VAT do grosza od połowy w górę", () => {
    // 0,50 zł × 23% = 11,5 gr → 12 gr; 0,02 zł × 23% = 0,46 gr → 0 gr.
    expect(voucherPrice(50, "23")).toEqual({ netGr: 50, vatGr: 12, grossGr: 62 });
    expect(voucherPrice(2, "23")).toEqual({ netGr: 2, vatGr: 0, grossGr: 2 });
    expect(voucherPrice(16260, "23").grossGr).toBe(20000);
  });

  it("maksymalna kwota bez utraty dokładności", () => {
    expect(voucherPrice(10_000_000, "23")).toEqual({ netGr: 10_000_000, vatGr: 2_300_000, grossGr: 12_300_000 });
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("rzuca dla kwoty %s", (net) => {
    expect(() => voucherPrice(net, "23")).toThrow(RangeError);
  });
});

describe("kwoty w złotych", () => {
  it.each([
    ["123", 12300],
    ["123,4", 12340],
    ["123,45", 12345],
    ["123.45", 12345],
    ["1 234,50", 123450],
    ["0,01", 1],
  ])("parsePlnToGr(%s) = %s", (input, gr) => {
    expect(parsePlnToGr(input)).toBe(gr);
  });

  it.each(["", "abc", "12,345", "-5", "1e3", "12,", ",50"])("parsePlnToGr(%s) = null", (input) => {
    expect(parsePlnToGr(input)).toBeNull();
  });

  it("grToPlnInput i formatGr", () => {
    expect(grToPlnInput(12350)).toBe("123,50");
    expect(grToPlnInput(5)).toBe("0,05");
    expect(parsePlnToGr(grToPlnInput(98765))).toBe(98765);
    expect(formatGr(12300).replace(/\s/g, " ")).toBe("123,00 zł");
  });
});

describe("voucherVatKind", () => {
  it("bon na usługę: zawsze jednego przeznaczenia", () => {
    expect(voucherVatKind({ kind: "service" })).toBe("single_purpose");
  });

  it("bon na kwotę, wszystkie aktywne usługi ze stawką równą stawce bonu: jednego przeznaczenia", () => {
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "23", activeServiceVatRates: ["23", "23", "23"] })).toBe("single_purpose");
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "zw", activeServiceVatRates: ["zw"] })).toBe("single_purpose");
  });

  it("bon na kwotę, jednakowa stawka usług inna niż stawka bonu: różnego przeznaczenia", () => {
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "23", activeServiceVatRates: ["8", "8"] })).toBe("multi_purpose");
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "0", activeServiceVatRates: ["zw"] })).toBe("multi_purpose");
  });

  it("bon na kwotę, różne stawki: różnego przeznaczenia", () => {
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "23", activeServiceVatRates: ["23", "8"] })).toBe("multi_purpose");
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "0", activeServiceVatRates: ["0", "zw"] })).toBe("multi_purpose");
  });

  it("bon na kwotę, stawka którejś usługi nieznana albo brak usług: różnego przeznaczenia", () => {
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "23", activeServiceVatRates: ["23", null] })).toBe("multi_purpose");
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "23", activeServiceVatRates: [null] })).toBe("multi_purpose");
    expect(voucherVatKind({ kind: "amount", voucherVatRate: "23", activeServiceVatRates: [] })).toBe("multi_purpose");
  });
});

describe("kod bonu", () => {
  it("format: 4 grupy po 4 znaki z alfabetu bez 0, O, 1, I", () => {
    const code = generateVoucherCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
    expect(VOUCHER_CODE_ALPHABET).toHaveLength(32);
    expect(new Set(VOUCHER_CODE_ALPHABET).size).toBe(32);
    expect(VOUCHER_CODE_ALPHABET).not.toMatch(/[01IO]/);
  });

  it("kody się nie powtarzają (1000 losowań) i używają całego alfabetu", () => {
    const codes = Array.from({ length: 1000 }, () => generateVoucherCode());
    expect(new Set(codes).size).toBe(1000);
    const used = new Set(codes.join("").replace(/-/g, ""));
    expect(used.size).toBe(32);
  });

  it("skrót: SHA-256 base64url, 43 znaki, zgodny z CHECK vouchers_code_hash_format", () => {
    const { code, codeHash } = newVoucherCode();
    expect(codeHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashVoucherCode(code)).toBe(codeHash);
    expect(codeHash).not.toContain(code.replace(/-/g, ""));
  });

  it("skrót nie zależy od zapisu (małe litery, spacje, bez myślników)", () => {
    const code = generateVoucherCode();
    const loose = ` ${code.toLowerCase().replace(/-/g, " ")} `;
    expect(hashVoucherCode(loose)).toBe(hashVoucherCode(code));
    expect(normalizeVoucherCode(loose)).toHaveLength(VOUCHER_CODE_LENGTH);
  });

  it("różne kody mają różne skróty", () => {
    expect(hashVoucherCode("AAAA-AAAA-AAAA-AAAA")).not.toBe(hashVoucherCode("AAAA-AAAA-AAAA-AAAB"));
  });

  it.each(["", "ABCD-EFGH", "ABCD-EFGH-JKLM-NPQRS", "ABCD-EFGH-JKLM-NPQ0", "OOOO-IIII-1111-0000"])(
    "niepoprawny kod %s: normalizacja null, skrót rzuca",
    (input) => {
      expect(normalizeVoucherCode(input)).toBeNull();
      expect(() => hashVoucherCode(input)).toThrow();
    }
  );
});

describe("NIP salonu", () => {
  it.each([VALID_NIP, "123-456-32-18", "PL 123 456 32 18", "pl1234563218"])("poprawny: %s", (input) => {
    expect(parseSalonNip(input)).toBe(VALID_NIP);
  });

  it.each(["1234563217", "123456321", "12345632189", "abcdefghij", "", "0000000000x", 1234563218, null])(
    "niepoprawny: %s",
    (input) => {
      expect(parseSalonNip(input)).toBeNull();
    }
  );

  it("dziewięć cyfr z resztą 10 z sumy kontrolnej: żadna cyfra kontrolna nie daje poprawnego NIP", () => {
    // 000000003: suma ważona = 7·3 = 21, a 21 % 11 = 10.
    expect((7 * 3) % 11).toBe(10);
    for (let d = 0; d <= 9; d++) expect(parseSalonNip(`000000003${d}`)).toBeNull();
  });

  it("readSalonNip czyta settingsJson.nip i odrzuca śmieci", () => {
    expect(readSalonNip({ nip: VALID_NIP })).toBe(VALID_NIP);
    expect(readSalonNip({ nip: "1234563217" })).toBeNull();
    expect(readSalonNip({})).toBeNull();
    expect(readSalonNip(null)).toBeNull();
    expect(readSalonNip("x")).toBeNull();
  });
});

describe("dane sprzedawcy bonów", () => {
  const full = { name: "Salon A", address: "ul. Testowa 1", email: "salon@example.invalid", settingsJson: { nip: VALID_NIP } };

  it("komplet: brak braków", () => {
    expect(missingVoucherSellerFields(full)).toEqual([]);
  });

  it("braki w stałej kolejności: nazwa, adres, NIP, e-mail", () => {
    expect(
      missingVoucherSellerFields({ name: "  ", address: null, email: null, settingsJson: null })
    ).toEqual(["name", "address", "nip", "email"]);
    expect(missingVoucherSellerFields({ ...full, email: "nie-mail" })).toEqual(["email"]);
    expect(missingVoucherSellerFields({ ...full, settingsJson: { nip: "123" } })).toEqual(["nip"]);
  });

  it("komunikat wymienia braki po polsku", () => {
    expect(voucherSellerDataMessage(["address", "nip"])).toBe(
      "Aby włączyć bony podarunkowe, uzupełnij w Ustawienia → Dane salonu: adres, NIP."
    );
  });
});

describe("walidacja definicji bonu", () => {
  const valid = { kind: "amount", name: "Bon 200 zł", netAmountGr: 16260, vatRate: "23", validityMonths: 12 };

  it("poprawny bon na kwotę i na usługę", () => {
    expect(voucherDefinitionSchema.safeParse(valid).success).toBe(true);
    expect(
      voucherDefinitionSchema.safeParse({ ...valid, kind: "service", serviceId: SERVICE_ID }).success
    ).toBe(true);
  });

  it("każda stawka z listy przechodzi", () => {
    for (const vatRate of VOUCHER_VAT_RATES) {
      expect(voucherDefinitionSchema.safeParse({ ...valid, vatRate }).success, vatRate).toBe(true);
    }
  });

  it.each([
    ["ważność 11 miesięcy", { validityMonths: 11 }, "validityMonths"],
    ["ważność 61 miesięcy", { validityMonths: 61 }, "validityMonths"],
    ["ważność ułamkowa", { validityMonths: 12.5 }, "validityMonths"],
    ["kwota 0", { netAmountGr: 0 }, "netAmountGr"],
    ["kwota ujemna", { netAmountGr: -100 }, "netAmountGr"],
    ["kwota ułamkowa", { netAmountGr: 100.5 }, "netAmountGr"],
    ["kwota ponad limit", { netAmountGr: 10_000_001 }, "netAmountGr"],
    ["kwota jako napis", { netAmountGr: "100" }, "netAmountGr"],
    ["stawka 7", { vatRate: "7" }, "vatRate"],
    ["stawka liczbą", { vatRate: 23 }, "vatRate"],
    ["pusta nazwa", { name: "   " }, "name"],
    ["za długa nazwa", { name: "x".repeat(81) }, "name"],
    ["zły rodzaj", { kind: "gift" }, "kind"],
    ["bon na usługę bez usługi", { kind: "service" }, "serviceId"],
    ["bon na kwotę z usługą", { serviceId: SERVICE_ID }, "serviceId"],
    ["usługa nie-uuid", { kind: "service", serviceId: "abc" }, "serviceId"],
  ])("odrzuca: %s", (_name, over, path) => {
    const r = voucherDefinitionSchema.safeParse({ ...valid, ...over });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.path.join("."))).toContain(path);
  });

  it("nazwa przycięta ze spacji", () => {
    const r = voucherDefinitionSchema.safeParse({ ...valid, name: "  Bon  " });
    expect(r.success && r.data.name).toBe("Bon");
  });

  it("PATCH: tylko isActive typu boolean", () => {
    expect(voucherDefinitionActiveSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(voucherDefinitionActiveSchema.safeParse({ isActive: "false" }).success).toBe(false);
    expect(voucherDefinitionActiveSchema.safeParse({}).success).toBe(false);
  });
});