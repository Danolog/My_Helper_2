/**
 * Cena Stripe ↔ plan: mapowanie z STRIPE_PRICE_BASIC / STRIPE_PRICE_PRO
 * (trasa zakupu i webhook `invoice.paid`) i cena opłaconego okresu z linii
 * faktury. Identyfikatory cen fikcyjne.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { paidInvoicePriceIds, planSlugForStripePrice, stripePriceIdForPlan } from "@/lib/stripe-plan-price";

const saved = { basic: process.env.STRIPE_PRICE_BASIC, pro: process.env.STRIPE_PRICE_PRO };

beforeEach(() => {
  process.env.STRIPE_PRICE_BASIC = "price_basic_test";
  process.env.STRIPE_PRICE_PRO = "  price_pro_test  ";
});

afterEach(() => {
  if (saved.basic === undefined) delete process.env.STRIPE_PRICE_BASIC;
  else process.env.STRIPE_PRICE_BASIC = saved.basic;
  if (saved.pro === undefined) delete process.env.STRIPE_PRICE_PRO;
  else process.env.STRIPE_PRICE_PRO = saved.pro;
});

describe("stripePriceIdForPlan", () => {
  it("basic i pro → cena z właściwej zmiennej, bez spacji", () => {
    expect(stripePriceIdForPlan("basic")).toBe("price_basic_test");
    expect(stripePriceIdForPlan("pro")).toBe("price_pro_test");
  });

  it("inny slug → undefined", () => {
    expect(stripePriceIdForPlan("enterprise")).toBeUndefined();
    expect(stripePriceIdForPlan("")).toBeUndefined();
  });

  it("brak albo pusta zmienna → undefined; zmienna drugiego planu nie jest czytana", () => {
    delete process.env.STRIPE_PRICE_BASIC;
    process.env.STRIPE_PRICE_PRO = "   ";
    expect(stripePriceIdForPlan("basic")).toBeUndefined();
    expect(stripePriceIdForPlan("pro")).toBeUndefined();
  });
});

describe("planSlugForStripePrice", () => {
  it("cena planu → slug (także ze spacjami w zmiennej i w wejściu)", () => {
    expect(planSlugForStripePrice("price_basic_test")).toBe("basic");
    expect(planSlugForStripePrice(" price_pro_test")).toBe("pro");
  });

  it("nieznana albo pusta cena → null", () => {
    expect(planSlugForStripePrice("price_other")).toBeNull();
    expect(planSlugForStripePrice("")).toBeNull();
    expect(planSlugForStripePrice("   ")).toBeNull();
  });

  it("brak zmiennych → każda cena nieznana (pusty napis nie pasuje do pustej zmiennej)", () => {
    delete process.env.STRIPE_PRICE_BASIC;
    process.env.STRIPE_PRICE_PRO = "";
    expect(planSlugForStripePrice("price_basic_test")).toBeNull();
    expect(planSlugForStripePrice("")).toBeNull();
  });
});

describe("paidInvoicePriceIds", () => {
  const line = (start: number, end: number, extra: Record<string, unknown> = {}) => ({ period: { start, end }, ...extra });

  it("obiekt price (starsze API), napis price i pricing.price_details.price (nowsze API)", () => {
    expect(paidInvoicePriceIds({ lines: { data: [line(1, 2, { price: { id: "price_a" } })] } })).toEqual(["price_a"]);
    expect(paidInvoicePriceIds({ lines: { data: [line(1, 2, { price: "price_b" })] } })).toEqual(["price_b"]);
    expect(
      paidInvoicePriceIds({ lines: { data: [line(1, 2, { pricing: { price_details: { price: "price_c" } } })] } })
    ).toEqual(["price_c"]);
    expect(
      paidInvoicePriceIds({ lines: { data: [line(1, 2, { pricing: { price_details: { price: { id: "price_d" } } } })] } })
    ).toEqual(["price_d"]);
  });

  it("linia o największym końcu okresu wygrywa; pozycje jednorazowe (start = end) i bez okresu są pomijane", () => {
    expect(
      paidInvoicePriceIds({
        lines: {
          data: [
            line(1, 2, { price: { id: "price_old" } }),
            line(5, 5, { price: { id: "price_one_time" } }),
            { price: { id: "price_no_period" } },
            line(2, 4, { price: { id: "price_new" } }),
          ],
        },
      })
    ).toEqual(["price_new"]);
  });

  it("kilka linii tego samego okresu → ceny bez powtórzeń", () => {
    expect(
      paidInvoicePriceIds({
        lines: { data: [line(1, 2, { price: "price_a" }), line(1, 2, { price: "price_a" }), line(0, 2, { price: "price_b" })] },
      })
    ).toEqual(["price_a", "price_b"]);
  });

  it("brak linii, linie bez ceny albo z pustą ceną → pusta lista", () => {
    expect(paidInvoicePriceIds({})).toEqual([]);
    expect(paidInvoicePriceIds({ lines: null })).toEqual([]);
    expect(paidInvoicePriceIds({ lines: { data: null } })).toEqual([]);
    expect(paidInvoicePriceIds({ lines: { data: [line(1, 2), line(1, 2, { price: "  " }), line(1, 2, { price: null })] } })).toEqual(
      []
    );
  });
});
