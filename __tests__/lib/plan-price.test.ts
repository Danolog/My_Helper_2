import { describe, it, expect } from "vitest";
import { PLANS } from "@/lib/constants";
import {
  netGrosze,
  grossGrosze,
  vatSplitFromGross,
  formatZl,
  planPriceText,
  planGrossText,
  planPriceHeadline,
  planPriceMonthly,
  planPriceDifference,
  planNetText,
  PRICE_NET_FOOTNOTE,
  priceFor,
} from "@/lib/plan-price";

describe("plan-price", () => {
  describe("netGrosze", () => {
    it('netGrosze("49.00") → 4900', () => {
      expect(netGrosze("49.00")).toBe(4900);
    });

    it("netGrosze(49) → 4900", () => {
      expect(netGrosze(49)).toBe(4900);
    });

    it('netGrosze("49.5") → 4950', () => {
      expect(netGrosze("49.5")).toBe(4950);
    });

    it('netGrosze("0.01") → 1', () => {
      expect(netGrosze("0.01")).toBe(1);
    });

    it('netGrosze(" 49.00 ") → 4900', () => {
      expect(netGrosze(" 49.00 ")).toBe(4900);
    });

    it('netGrosze("49.999") rzuca wyjątek', () => {
      expect(() => netGrosze("49.999")).toThrow();
    });

    it('netGrosze("-1") rzuca wyjątek', () => {
      expect(() => netGrosze("-1")).toThrow();
    });

    it("netGrosze(-1) rzuca wyjątek", () => {
      expect(() => netGrosze(-1)).toThrow();
    });

    it("netGrosze(NaN) rzuca wyjątek", () => {
      expect(() => netGrosze(NaN)).toThrow();
    });

    it("netGrosze(Infinity) rzuca wyjątek", () => {
      expect(() => netGrosze(Infinity)).toThrow();
    });

    it('netGrosze("") rzuca wyjątek', () => {
      expect(() => netGrosze("")).toThrow();
    });

    it('netGrosze("49,00") rzuca wyjątek', () => {
      expect(() => netGrosze("49,00")).toThrow();
    });

    it('netGrosze("abc") rzuca wyjątek', () => {
      expect(() => netGrosze("abc")).toThrow();
    });

    it("netGrosze(1e21) rzuca wyjątek", () => {
      expect(() => netGrosze(1e21)).toThrow();
    });
  });

  describe("grossGrosze", () => {
    it('grossGrosze("49.00") → 6027', () => {
      expect(grossGrosze("49.00")).toBe(6027);
    });

    it('grossGrosze("149.00") → 18327', () => {
      expect(grossGrosze("149.00")).toBe(18327);
    });

    it("grossGrosze(0) → 0", () => {
      expect(grossGrosze(0)).toBe(0);
    });

    it('grossGrosze("0.01") → 1', () => {
      expect(grossGrosze("0.01")).toBe(1);
    });

    it('grossGrosze("0.50") → 62', () => {
      expect(grossGrosze("0.50")).toBe(62);
    });

    it('grossGrosze("100.00", 0) → 10000', () => {
      expect(grossGrosze("100.00", 0)).toBe(10000);
    });

    it('grossGrosze("100.00", 8) → 10800', () => {
      expect(grossGrosze("100.00", 8)).toBe(10800);
    });

    it('grossGrosze("49.00", 23.5) rzuca wyjątek', () => {
      expect(() => grossGrosze("49.00", 23.5)).toThrow();
    });

    it('grossGrosze("49.00", -1) rzuca wyjątek', () => {
      expect(() => grossGrosze("49.00", -1)).toThrow();
    });

    it('grossGrosze("49.00", 101) rzuca wyjątek', () => {
      expect(() => grossGrosze("49.00", 101)).toThrow();
    });
  });

  describe("vatSplitFromGross", () => {
    it("vatSplitFromGross(6027) → { net: 4900, vat: 1127 }", () => {
      expect(vatSplitFromGross(6027)).toEqual({ net: 4900, vat: 1127 });
    });

    it("vatSplitFromGross(18327) → { net: 14900, vat: 3427 }", () => {
      expect(vatSplitFromGross(18327)).toEqual({ net: 14900, vat: 3427 });
    });

    it("vatSplitFromGross(0) → { net: 0, vat: 0 }", () => {
      expect(vatSplitFromGross(0)).toEqual({ net: 0, vat: 0 });
    });

    it("vatSplitFromGross(1) → { net: 1, vat: 0 }", () => {
      expect(vatSplitFromGross(1)).toEqual({ net: 1, vat: 0 });
    });

    it("vatSplitFromGross(grossGrosze(n)).net → n * 100 dla każdego n od 1 do 500", () => {
      for (let n = 1; n <= 500; n++) {
        expect(vatSplitFromGross(grossGrosze(n)).net).toBe(n * 100);
      }
    });

    it("vatSplitFromGross(-1) rzuca wyjątek", () => {
      expect(() => vatSplitFromGross(-1)).toThrow();
    });

    it("vatSplitFromGross(1.5) rzuca wyjątek", () => {
      expect(() => vatSplitFromGross(1.5)).toThrow();
    });
  });

  describe("formatZl", () => {
    it('formatZl(4900) → "49 zł"', () => {
      expect(formatZl(4900)).toBe("49 zł");
    });

    it('formatZl(6027) → "60,27 zł"', () => {
      expect(formatZl(6027)).toBe("60,27 zł");
    });

    it('formatZl(5) → "0,05 zł"', () => {
      expect(formatZl(5)).toBe("0,05 zł");
    });

    it('formatZl(0) → "0 zł"', () => {
      expect(formatZl(0)).toBe("0 zł");
    });

    it('formatZl(123456) → "1234,56 zł"', () => {
      expect(formatZl(123456)).toBe("1234,56 zł");
    });

    it('formatZl(6020) → "60,20 zł"', () => {
      expect(formatZl(6020)).toBe("60,20 zł");
    });

    it("formatZl(-1) rzuca wyjątek", () => {
      expect(() => formatZl(-1)).toThrow();
    });

    it("formatZl(1.5) rzuca wyjątek", () => {
      expect(() => formatZl(1.5)).toThrow();
    });
  });

  describe("planPriceText", () => {
    it('planPriceText("49.00") → "49 zł netto + 23% VAT"', () => {
      expect(planPriceText("49.00")).toBe("49 zł netto + 23% VAT");
    });

    it('planPriceText(149) → "149 zł netto + 23% VAT"', () => {
      expect(planPriceText(149)).toBe("149 zł netto + 23% VAT");
    });

    it('planPriceText("49.00", 8) → "49 zł netto + 8% VAT"', () => {
      expect(planPriceText("49.00", 8)).toBe("49 zł netto + 8% VAT");
    });

    it('planPriceText("49.00", 23.5) rzuca wyjątek', () => {
      expect(() => planPriceText("49.00", 23.5)).toThrow();
    });
  });

  describe("planPriceHeadline", () => {
    it('planPriceHeadline("49.00") → "49 zł/miesiąc*"', () => {
      expect(planPriceHeadline("49.00")).toBe("49 zł/miesiąc*");
    });

    it('planPriceHeadline(priceFor("pro", "149.00")) → "79 zł/miesiąc*"', () => {
      expect(planPriceHeadline(priceFor("pro", "149.00"))).toBe("79 zł/miesiąc*");
    });

    it('planPriceHeadline("49.50") → "49,50 zł/miesiąc*"', () => {
      expect(planPriceHeadline("49.50")).toBe("49,50 zł/miesiąc*");
    });

    it("bez stawki VAT, kwoty brutto i słowa „netto” — to mówi przypis", () => {
      expect(planPriceHeadline("49.00")).not.toMatch(/VAT|brutto|netto|%/);
    });

    it('planPriceHeadline("49,00") rzuca wyjątek', () => {
      expect(() => planPriceHeadline("49,00")).toThrow();
    });
  });

  describe("planPriceMonthly", () => {
    it('planPriceMonthly("49.00") → "49 zł/miesiąc" (bez gwiazdki)', () => {
      expect(planPriceMonthly("49.00")).toBe("49 zł/miesiąc");
    });

    it("planPriceHeadline = planPriceMonthly + gwiazdka", () => {
      expect(planPriceHeadline("79.00")).toBe(`${planPriceMonthly("79.00")}*`);
    });

    it('planPriceMonthly("-1") rzuca wyjątek', () => {
      expect(() => planPriceMonthly("-1")).toThrow();
    });
  });

  describe("planPriceDifference", () => {
    it('("79.00", "49.00") → "30.00"', () => {
      expect(planPriceDifference("79.00", "49.00")).toBe("30.00");
    });

    it('liczy na groszach: ("49.99", "0.33") → "49.66"', () => {
      expect(planPriceDifference("49.99", "0.33")).toBe("49.66");
    });

    it('równe ceny → "0.00"', () => {
      expect(planPriceDifference(49, "49.00")).toBe("0.00");
    });

    it("tańszy od odejmowanego → null zamiast ujemnej kwoty", () => {
      expect(planPriceDifference("49.00", "79.00")).toBeNull();
    });

    it("nieprawidłowa cena rzuca wyjątek", () => {
      expect(() => planPriceDifference("abc", "49.00")).toThrow();
    });
  });

  describe("PRICE_NET_FOOTNOTE", () => {
    it('= "*ceny netto", bez stawki VAT', () => {
      expect(PRICE_NET_FOOTNOTE).toBe("*ceny netto");
      expect(PRICE_NET_FOOTNOTE).not.toMatch(/VAT|%/);
    });

    it("gwiazdka przypisu odpowiada gwiazdce przy cenie", () => {
      expect(planPriceHeadline(49).endsWith("*")).toBe(true);
      expect(PRICE_NET_FOOTNOTE.startsWith("*")).toBe(true);
    });
  });

  describe("planNetText", () => {
    it('planNetText(49) → "49 zł netto"', () => {
      expect(planNetText(49)).toBe("49 zł netto");
    });

    it('planNetText("79.00") → "79 zł netto", bez stawki VAT', () => {
      expect(planNetText("79.00")).toBe("79 zł netto");
      expect(planNetText("79.00")).not.toMatch(/VAT|%/);
    });

    it('planNetText("-1") rzuca wyjątek', () => {
      expect(() => planNetText("-1")).toThrow();
    });
  });

  describe("planGrossText", () => {
    it('planGrossText("49.00") → "60,27 zł brutto"', () => {
      expect(planGrossText("49.00")).toBe("60,27 zł brutto");
    });

    it('planGrossText(149) → "183,27 zł brutto"', () => {
      expect(planGrossText(149)).toBe("183,27 zł brutto");
    });

    it('planGrossText("100.00", 8) → "108 zł brutto"', () => {
      expect(planGrossText("100.00", 8)).toBe("108 zł brutto");
    });

    it('planGrossText(priceFor("pro", "149.00")) → "97,17 zł brutto"', () => {
      expect(planGrossText(priceFor("pro", "149.00"))).toBe("97,17 zł brutto");
    });
  });

  describe("priceFor", () => {
    it('Pro: wiersz z bazy "149.00" → cena z kodu "79.00"', () => {
      expect(priceFor("pro", "149.00")).toBe("79.00");
    });

    it('Basic: wiersz z bazy "59.00" → cena z kodu "49.00"', () => {
      expect(priceFor("basic", "59.00")).toBe("49.00");
    });

    it("cena z kodu równa PLANS w kształcie kolumny price_monthly", () => {
      expect(priceFor("basic", "")).toBe(PLANS.basic.priceMonthly.toFixed(2));
      expect(priceFor("pro", "")).toBe(PLANS.pro.priceMonthly.toFixed(2));
    });

    it("plan spoza PLANS zachowuje cenę z bazy", () => {
      expect(priceFor("enterprise", "199.00")).toBe("199.00");
    });

    it("slug będący nazwą odziedziczoną (constructor, toString) zachowuje cenę z bazy", () => {
      expect(priceFor("constructor", "12.00")).toBe("12.00");
      expect(priceFor("toString", "13.00")).toBe("13.00");
    });

    it("slug wielkimi literami nie jest znanym planem", () => {
      expect(priceFor("PRO", "149.00")).toBe("149.00");
    });
  });
});
