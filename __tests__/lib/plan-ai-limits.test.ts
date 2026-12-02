/**
 * Rejestr poziomów AI per plan (`@/lib/ai/plan-ai-limits`): lista tanich
 * funkcji Basic, limity planów i reguła deny by default.
 */
import { describe, it, expect } from "vitest";
import {
  AI_BUDGET_EXHAUSTED_MESSAGE,
  AI_PRO_ONLY_MESSAGE,
  CHEAP_AI_FEATURES,
  FREE_AI_FEATURES,
  PLAN_AI_LIMITS,
  aiCallLimitReachedMessage,
  isCheapAIFeature,
  isFreeAIFeature,
  planAILimitsFor,
  planAITier,
  tierAllowsFeature,
  type AITier,
} from "@/lib/ai/plan-ai-limits";

describe("rejestr poziomów AI", () => {
  it("Basic ma dokładnie trzy tanie funkcje: wyszukiwanie, opis usługi, podpis zdjęcia", () => {
    expect([...CHEAP_AI_FEATURES].sort()).toEqual(["generate_description", "photo_caption", "search"]);
  });

  it("funkcja bez kosztu to tylko poprawianie zdjęcia (sharp)", () => {
    expect([...FREE_AI_FEATURES]).toEqual(["image_enhance"]);
  });

  it("listy są rozłączne", () => {
    for (const f of FREE_AI_FEATURES) expect(isCheapAIFeature(f), f).toBe(false);
  });

  it("limity planów: Basic tanie 100 wywołań i sufit 3 USD, Pro pełne 8 USD", () => {
    expect(PLAN_AI_LIMITS).toEqual({
      basic: { tier: "cheap", monthlyCalls: 100, monthlyBudgetUSD: 3 },
      pro: { tier: "full", monthlyBudgetUSD: 8 },
    });
  });

  it("sufit USD Basic pokrywa limit wywołań po szacunku 0,03 USD", () => {
    expect(PLAN_AI_LIMITS.basic.monthlyCalls * 0.03).toBeLessThanOrEqual(PLAN_AI_LIMITS.basic.monthlyBudgetUSD);
  });
});

describe("planAILimitsFor / planAITier", () => {
  it("znane plany", () => {
    expect(planAITier("basic")).toBe("cheap");
    expect(planAITier("pro")).toBe("full");
    expect(planAILimitsFor("pro")).toBe(PLAN_AI_LIMITS.pro);
  });

  it.each([null, undefined, "", "Pro", "BASIC", " pro", "enterprise", "toString", "__proto__", "constructor", 1, {}])(
    "%j → brak limitów, poziom none",
    (slug) => {
      expect(planAILimitsFor(slug)).toBeNull();
      expect(planAITier(slug)).toBe("none");
    },
  );
});

describe("tierAllowsFeature — deny by default", () => {
  const all = [...CHEAP_AI_FEATURES, ...FREE_AI_FEATURES, "business_chat", "auto_summary", "x", ""];

  it("full: każda funkcja i brak funkcji", () => {
    for (const f of all) expect(tierAllowsFeature("full", f), f).toBe(true);
    expect(tierAllowsFeature("full")).toBe(true);
  });

  it("cheap: tylko tanie i bez kosztu; brak funkcji i inne → nie", () => {
    for (const f of CHEAP_AI_FEATURES) expect(tierAllowsFeature("cheap", f), f).toBe(true);
    for (const f of FREE_AI_FEATURES) expect(tierAllowsFeature("cheap", f), f).toBe(true);
    for (const f of ["business_chat", "auto_summary", "SEARCH", "search ", "", "toString"]) {
      expect(tierAllowsFeature("cheap", f), f).toBe(false);
    }
    expect(tierAllowsFeature("cheap")).toBe(false);
  });

  it("none: nic", () => {
    for (const f of all) expect(tierAllowsFeature("none", f), f).toBe(false);
    expect(tierAllowsFeature("none")).toBe(false);
  });

  it("isFreeAIFeature / isCheapAIFeature — dokładny napis", () => {
    expect(isFreeAIFeature("image_enhance")).toBe(true);
    expect(isFreeAIFeature("Image_enhance")).toBe(false);
    expect(isCheapAIFeature(undefined)).toBe(false);
  });

  it("typ AITier ma trzy wartości", () => {
    const tiers: AITier[] = ["none", "cheap", "full"];
    expect(tiers).toHaveLength(3);
  });
});

describe("komunikaty po polsku", () => {
  it("droga funkcja w Basic mówi o planie Pro i wymienia tanie funkcje", () => {
    expect(AI_PRO_ONLY_MESSAGE).toContain("planie Pro");
    expect(AI_PRO_ONLY_MESSAGE).toContain("wyszukiwanie");
    expect(AI_PRO_ONLY_MESSAGE).toContain("opisy usług");
    expect(AI_PRO_ONLY_MESSAGE).toContain("podpisy zdjęć");
    // Basic ma też funkcję bez kosztu (FREE_AI_FEATURES).
    expect(FREE_AI_FEATURES).toEqual(["image_enhance"]);
    expect(AI_PRO_ONLY_MESSAGE).toContain("poprawianie zdjęć");
  });

  it("budżet Pro wyczerpany: po polsku, bez kwoty i bez waluty", () => {
    expect(AI_BUDGET_EXHAUSTED_MESSAGE).toBe(
      "Wykorzystano miesięczny budżet AI. Limit odnowi się 1. dnia miesiąca.",
    );
    expect(AI_BUDGET_EXHAUSTED_MESSAGE).not.toMatch(/USD|\$|\d+[.,]\d{2}/);
  });

  it("limit wywołań: tekst z planu cennika", () => {
    expect(aiCallLimitReachedMessage(100)).toBe(
      "Wykorzystano 100 wywołań AI w tym miesiącu. Limit odnowi się 1. dnia miesiąca. Pełne AI bez tego limitu w planie Pro.",
    );
  });
});
