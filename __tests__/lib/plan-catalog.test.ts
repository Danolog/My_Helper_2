/**
 * Test wywołuje isPlanOnSale i planOnSaleOr z podanymi danymi i porównuje
 * wynik z oczekiwanym. Sprawdza też wartości stałych PLANS_ON_SALE
 * i SOLD_PLAN_SLUG.
 */
import { describe, it, expect } from "vitest";
import {
  PLANS_ON_SALE,
  SOLD_PLAN_SLUG,
  isPlanOnSale,
  planOnSaleOr,
} from "@/lib/plan-catalog";

describe("plan-catalog", () => {
  describe("isPlanOnSale", () => {
    it('isPlanOnSale("basic") → true', () => {
      expect(isPlanOnSale("basic")).toBe(true);
    });

    it('isPlanOnSale("pro") → true', () => {
      expect(isPlanOnSale("pro")).toBe(true);
    });

    it('isPlanOnSale("gold") → false', () => {
      expect(isPlanOnSale("gold")).toBe(false);
    });

    it('isPlanOnSale("Pro") → false', () => {
      expect(isPlanOnSale("Pro")).toBe(false);
    });

    it("isPlanOnSale(undefined) → false", () => {
      expect(isPlanOnSale(undefined)).toBe(false);
    });

    it("isPlanOnSale(null) → false", () => {
      expect(isPlanOnSale(null)).toBe(false);
    });

    it("isPlanOnSale(0) → false", () => {
      expect(isPlanOnSale(0)).toBe(false);
    });

    it('isPlanOnSale("constructor") → false', () => {
      expect(isPlanOnSale("constructor")).toBe(false);
    });

    it('isPlanOnSale("toString") → false', () => {
      expect(isPlanOnSale("toString")).toBe(false);
    });

    it('isPlanOnSale("Basic") → false', () => {
      expect(isPlanOnSale("Basic")).toBe(false);
    });

    it('isPlanOnSale(" basic") → false', () => {
      expect(isPlanOnSale(" basic")).toBe(false);
    });

    it('isPlanOnSale("") → false', () => {
      expect(isPlanOnSale("")).toBe(false);
    });
  });

  describe("planOnSaleOr", () => {
    it('planOnSaleOr("basic") → "basic"', () => {
      expect(planOnSaleOr("basic")).toBe("basic");
    });

    it('planOnSaleOr("pro") → "pro"', () => {
      expect(planOnSaleOr("pro")).toBe("pro");
    });

    it('planOnSaleOr("gold") → "basic"', () => {
      expect(planOnSaleOr("gold")).toBe("basic");
    });

    it('planOnSaleOr(undefined) → "basic"', () => {
      expect(planOnSaleOr(undefined)).toBe("basic");
    });

    it('planOnSaleOr("constructor") → "basic"', () => {
      expect(planOnSaleOr("constructor")).toBe("basic");
    });
  });

  describe("stałe", () => {
    it('PLANS_ON_SALE → ["basic", "pro"]', () => {
      expect(PLANS_ON_SALE).toEqual(["basic", "pro"]);
    });

    it('SOLD_PLAN_SLUG → "basic"', () => {
      expect(SOLD_PLAN_SLUG).toBe("basic");
    });
  });
});
