/**
 * Bony podarunkowe 1a — funkcje czyste: cena brutto (netto i VAT z brutto), rodzaj bonu pod VAT, kod bonu i jego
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
import { formatGr, grToPlnInput, parsePlnToGr, voucherPriceFromGross } from "@/lib/vouchers/money";
import { missingVoucherSellerFields, voucherSellerDataMessage } from "@/lib/vouchers/seller-data";
import { voucherVatKind } from "@/lib/vouchers/vat-kind";

/** NIP fikcyjny z poprawną sumą kontrolną. */
const VALID_NIP = "1234563218";
const SERVICE_ID = "3f9c2b1a-5d4e-4c3b-9a2f-1e0d9c8b7a65";

describe("voucherPriceFromGross: cena brutto wpisana przez salon, netto i VAT z brutto", () => {
  it.each([
    ["23", 20000, 3740, 16260],
    ["23", 50000, 9350, 40650],
    ["23", 12300, 2300, 10000],
    ["8", 10800, 800, 10000],
    ["8", 20000, 1481, 18519],
    ["5", 10500, 500, 10000],
    ["5", 20000, 952, 19048],
    ["0", 20000, 0, 20000],
    ["zw", 20000, 0, 20000],
  ] as const)("stawka %s: brutto %s gr → VAT %s gr, netto %s gr", (rate, gross, vat, net) => {
    expect(voucherPriceFromGross(gross, rate)).toEqual({ netGr: net, vatGr: vat, grossGr: gross });
  });

  it("okrągłe kwoty brutto są osiągalne: brutto zawsze dokładnie to, co wpisał salon", () => {
    for (const rate of VOUCHER_VAT_RATES) {
      for (const zl of [1, 50, 99, 100, 150, 200, 250, 300, 500, 1000, 100_000]) {
        expect(voucherPriceFromGross(zl * 100, rate).grossGr, `${rate} ${zl} zł`).toBe(zl * 100);
      }
    }
  });

  it("brutto = netto + VAT, netto i VAT nieujemne, netto nie większe od brutto (każda stawka, 0..30 000 gr)", () => {
    for (const rate of VOUCHER_VAT_RATES) {
      for (let gross = 0; gross <= 30_000; gross++) {
        const p = voucherPriceFromGross(gross, rate);
        if (p.netGr + p.vatGr !== gross || p.netGr < 0 || p.vatGr < 0 || p.netGr > gross) {
          throw new Error(`stawka ${rate}, brutto ${gross}: ${JSON.stringify(p)}`);
        }
      }
    }
  });

  it("VAT zaokrąglony do grosza: 1 gr i 3 gr przy 23%", () => {
    // 1 × 23/123 = 0,19 gr → 0 gr; 3 × 23/123 = 0,56 gr → 1 gr.
    expect(voucherPriceFromGross(1, "23")).toEqual({ netGr: 1, vatGr: 0, grossGr: 1 });
    expect(voucherPriceFromGross(3, "23")).toEqual({ netGr: 2, vatGr: 1, grossGr: 3 });
    expect(voucherPriceFromGross(0, "23")).toEqual({ netGr: 0, vatGr: 0, grossGr: 0 });
  });

  it("migracja 0035: brutto = dawne netto + VAT od netto daje z powrotem to samo netto", () => {
    // Rachunek migracji (round(netto × stawka / 100), od połowy w górę) i odwrotny z money.ts.
    for (const rate of VOUCHER_VAT_RATES) {
      const percent = rate === "zw" ? 0 : Number(rate);
      for (let net = 1; net <= 30_000; net++) {
        const gross = net + Math.round((net * percent) / 100);
        if (voucherPriceFromGross(gross, rate).netGr !== net) throw new Error(`stawka ${rate}, netto ${net}`);
      }
    }
  });

  it("maksymalna cena (100 000 zł brutto) bez utraty dokładności", () => {
    expect(voucherPriceFromGross(10_000_000, "23")).toEqual({ netGr: 8_130_081, vatGr: 1_869_919, grossGr: 10_000_000 });
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, 1e13])("rzuca dla kwoty %s", (gross) => {
    expect(() => voucherPriceFromGross(gross, "23")).toThrow(RangeError);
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
  const full = {
    name: "Salon A",
    address: "ul. Testowa 1",
    email: "salon@example.invalid",
    settingsJson: { nip: VALID_NIP, sellerLegalName: "Anna Testowa Salon A" },
  };

  it("komplet: brak braków", () => {
    expect(missingVoucherSellerFields(full)).toEqual([]);
  });

  it("braki w stałej kolejności: nazwa, pełna nazwa firmy, adres, NIP, e-mail", () => {
    expect(
      missingVoucherSellerFields({ name: "  ", address: null, email: null, settingsJson: null })
    ).toEqual(["name", "legalName", "address", "nip", "email"]);
    expect(missingVoucherSellerFields({ ...full, email: "nie-mail" })).toEqual(["email"]);
    expect(missingVoucherSellerFields({ ...full, settingsJson: { nip: "123", sellerLegalName: "Anna Testowa Salon A" } })).toEqual(["nip"]);
  });

  it.each([
    ["brak klucza", { nip: VALID_NIP }],
    ["pusta", { nip: VALID_NIP, sellerLegalName: "   " }],
    ["za krótka", { nip: VALID_NIP, sellerLegalName: "AB" }],
    ["bez litery", { nip: VALID_NIP, sellerLegalName: "12345" }],
    ["inny typ", { nip: VALID_NIP, sellerLegalName: 123 }],
  ])("pełna nazwa firmy: %s → brak legalName (nazwa salonu jej nie zastępuje)", (_label, settingsJson) => {
    expect(missingVoucherSellerFields({ ...full, settingsJson })).toEqual(["legalName"]);
  });

  it("etykieta pola i komunikat włączenia modułu", () => {
    expect(voucherSellerDataMessage(["legalName"])).toBe(
      "Aby włączyć bony podarunkowe, uzupełnij w Ustawienia → Dane salonu: pełna nazwa firmy."
    );
  });

  it("komunikat wymienia braki po polsku", () => {
    expect(voucherSellerDataMessage(["address", "nip"])).toBe(
      "Aby włączyć bony podarunkowe, uzupełnij w Ustawienia → Dane salonu: adres, NIP."
    );
  });
});

describe("walidacja definicji bonu", () => {
  const valid = { kind: "amount", name: "Bon 200 zł", grossAmountGr: 20000, vatRate: "23", validityMonths: 12 };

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
    ["kwota 0", { grossAmountGr: 0 }, "grossAmountGr"],
    ["kwota ujemna", { grossAmountGr: -100 }, "grossAmountGr"],
    ["kwota ułamkowa", { grossAmountGr: 100.5 }, "grossAmountGr"],
    ["kwota ponad limit", { grossAmountGr: 10_000_001 }, "grossAmountGr"],
    ["dawne pole netAmountGr zamiast ceny brutto", { grossAmountGr: undefined, netAmountGr: 20000 }, "grossAmountGr"],
    ["kwota jako napis", { grossAmountGr: "100" }, "grossAmountGr"],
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

  it("cena brutto na granicach: 1 gr i 100 000 zł przechodzą", () => {
    expect(voucherDefinitionSchema.safeParse({ ...valid, grossAmountGr: 1 }).success).toBe(true);
    expect(voucherDefinitionSchema.safeParse({ ...valid, grossAmountGr: 10_000_000 }).success).toBe(true);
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