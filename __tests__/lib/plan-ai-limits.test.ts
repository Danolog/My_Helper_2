/**
 * Rejestr poziomów AI per plan (`@/lib/ai/plan-ai-limits`): lista tanich
 * funkcji Basic, limity planów i reguła deny by default.
 */
import { describe, it, expect, vi } from "vitest";
import {
  AI_BUDGET_EXHAUSTED_MESSAGE,
  AI_DISABLED_MESSAGE,
  AI_MONTHLY_LIMIT_REACHED_MESSAGE,
  AI_PRO_ONLY_MESSAGE,
  CHEAP_AI_FEATURES,
  FREE_AI_FEATURES,
  PLAN_AI_LIMITS,
  aiCallLimitReachedMessage,
  aiTierMeets,
  isCheapAIFeature,
  isFreeAIFeature,
  planAILimitsFor,
  parseAITier,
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

describe("parseAITier / aiTierMeets", () => {
  it("parseAITier: tylko dokładne \"cheap\" i \"full\", reszta → none", () => {
    expect(parseAITier("cheap")).toBe("cheap");
    expect(parseAITier("full")).toBe("full");
    for (const v of ["none", "Full", " full", "pro", "", null, undefined, true, 1, {}, ["full"]]) {
      expect(parseAITier(v), JSON.stringify(v)).toBe("none");
    }
  });

  it("aiTierMeets: full ⊃ cheap ⊃ none", () => {
    expect(aiTierMeets("full", "full")).toBe(true);
    expect(aiTierMeets("full", "cheap")).toBe(true);
    expect(aiTierMeets("cheap", "cheap")).toBe(true);
    expect(aiTierMeets("cheap", "full")).toBe(false);
    expect(aiTierMeets("none", "cheap")).toBe(false);
    expect(aiTierMeets("none", "full")).toBe(false);
  });

  it("aiTierMeets: wartość spoza typu (np. brak pola w atrapie) → false", () => {
    expect(aiTierMeets(undefined as unknown as AITier, "cheap")).toBe(false);
    expect(aiTierMeets("toString" as unknown as AITier, "cheap")).toBe(false);
  });
});

describe("komunikaty po polsku", () => {
  it("droga funkcja w Basic wymienia wszystko, co Basic ma w AI", () => {
    expect(AI_PRO_ONLY_MESSAGE).toContain("W planie Basic AI obejmuje");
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

  it("limit wywołań: tekst z planu cennika (Pro w sprzedaży — ze zdaniem o Pro)", () => {
    expect(aiCallLimitReachedMessage(100)).toBe(
      "Wykorzystano 100 wywołań AI w tym miesiącu. Limit odnowi się 1. dnia miesiąca. Pełne AI bez tego limitu w planie Pro.",
    );
  });
});

/**
 * Komunikaty odmowy trafiają do interfejsu bez zmian, więc nie mogą obiecywać
 * planu, którego nie można kupić: „Pro” pojawia się wtedy i tylko wtedy, gdy
 * `isPlanOnSale("pro")`. Katalog podstawiony w obu stanach; moduł ładowany
 * od nowa, bo teksty liczy przy imporcie.
 *
 * Mutacja kontrolna: stałe zdanie o Pro w którymkolwiek komunikacie →
 * czerwony stan „Pro poza sprzedażą”.
 */
describe("komunikaty odmowy a sprzedaż planu Pro", () => {
  async function messagesWith(proOnSale: boolean) {
    vi.resetModules();
    vi.doMock("@/lib/plan-catalog", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/plan-catalog")>();
      return {
        ...actual,
        isPlanOnSale: (slug: unknown) => (slug === "pro" ? proOnSale : actual.isPlanOnSale(slug)),
      };
    });
    try {
      const m = await import("@/lib/ai/plan-ai-limits");
      return {
        proOnly: m.AI_PRO_ONLY_MESSAGE,
        monthly: m.AI_MONTHLY_LIMIT_REACHED_MESSAGE,
        calls: m.aiCallLimitReachedMessage(100),
        budget: m.AI_BUDGET_EXHAUSTED_MESSAGE,
        disabled: m.AI_DISABLED_MESSAGE,
      };
    } finally {
      vi.doUnmock("@/lib/plan-catalog");
      vi.resetModules();
    }
  }

  it("Pro poza sprzedażą: żaden komunikat nie wspomina Pro; teksty neutralne", async () => {
    const t = await messagesWith(false);
    for (const [name, text] of Object.entries(t)) expect(text, name).not.toMatch(/\bPro\b/);
    expect(t.proOnly).toBe(
      "Ta funkcja AI nie jest dostępna w Twoim planie. W planie Basic AI obejmuje wyszukiwanie, opisy usług, podpisy zdjęć i poprawianie zdjęć.",
    );
    expect(t.monthly).toBe("Wykorzystano miesięczny limit AI. Limit odnowi się 1. dnia miesiąca.");
    expect(t.calls).toBe("Wykorzystano 100 wywołań AI w tym miesiącu. Limit odnowi się 1. dnia miesiąca.");
  });

  it("Pro w sprzedaży: odmowa funkcji i oba komunikaty 429 Basic wskazują plan Pro", async () => {
    const t = await messagesWith(true);
    expect(t.proOnly).toBe(
      "Ta funkcja AI jest dostępna w planie Pro. W planie Basic AI obejmuje wyszukiwanie, opisy usług, podpisy zdjęć i poprawianie zdjęć.",
    );
    expect(t.monthly).toBe(
      "Wykorzystano miesięczny limit AI. Limit odnowi się 1. dnia miesiąca. Pełne AI bez tego limitu w planie Pro.",
    );
    expect(t.calls).toBe(
      "Wykorzystano 100 wywołań AI w tym miesiącu. Limit odnowi się 1. dnia miesiąca. Pełne AI bez tego limitu w planie Pro.",
    );
    // Komunikaty spoza Basic nie zmieniają się ze sprzedażą.
    expect(t.budget).toBe(AI_BUDGET_EXHAUSTED_MESSAGE);
    expect(t.disabled).toBe(AI_DISABLED_MESSAGE);
  });

  it("stałe z importu (prawdziwy katalog) = stan bieżącego katalogu", async () => {
    const { isPlanOnSale } = await import("@/lib/plan-catalog");
    const current = await messagesWith(isPlanOnSale("pro"));
    expect(AI_PRO_ONLY_MESSAGE).toBe(current.proOnly);
    expect(AI_MONTHLY_LIMIT_REACHED_MESSAGE).toBe(current.monthly);
  });
});
