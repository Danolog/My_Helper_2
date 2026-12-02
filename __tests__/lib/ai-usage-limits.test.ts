import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

// ────────────────────────────────────────────────────────────
// Mocks
// ────────────────────────────────────────────────────────────

const { mockGroupBy, mockForSalon } = vi.hoisted(() => {
  const mockGroupBy = vi.fn();
  const tx = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          groupBy: (...args: unknown[]) => mockGroupBy(...args),
        })),
      })),
    })),
  };
  // Atrapa bramy: jak prawdziwa rzuca synchronicznie przy pustym salonId,
  // a zapytanie dostaje klienta transakcyjnego (`tx`), nie surowe `db`.
  const mockForSalon = vi.fn((salonId: string) => {
    if (!salonId) throw new Error("repository.forSalon: salonId wymagany");
    return { salonId, raw: (fn: (t: typeof tx) => unknown) => fn(tx) };
  });
  return { mockGroupBy, mockForSalon };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => mockForSalon(salonId),
}));

// Surowe `db` bez metod: odczyt z pominięciem `forSalon` nie trafi do atrapy.
vi.mock("@/lib/db", () => ({ db: {} }));

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { AI_ERROR_MESSAGES } from "@/lib/ai/model";
import {
  AI_BUDGET_EXHAUSTED_MESSAGE,
  AI_MONTHLY_LIMIT_REACHED_MESSAGE,
  PLAN_AI_LIMITS,
  aiCallLimitReachedMessage,
} from "@/lib/ai/plan-ai-limits";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import {
  checkAIBudget,
  getAIBudgetLimits,
  getPlanAIBudgetLimits,
  isBudgetReached,
  isCallLimitReached,
  isMonthlyAILimitReached,
  CHAT_CALL_ESTIMATE,
  COST_MAP,
  DEFAULT_COST_PER_USE,
} from "@/lib/ai/usage-limits";
import { logger } from "@/lib/logger";

const SALON_ID = "11111111-2222-3333-4444-555555555555";

type UsageRow = { type: string; provider: string; prompt?: string | null; count: number };

function mockUsageRows(rows: UsageRow[]) {
  mockGroupBy.mockResolvedValue(rows);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUsageRows([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ────────────────────────────────────────────────────────────
// getAIBudgetLimits
// ────────────────────────────────────────────────────────────

describe("getAIBudgetLimits", () => {
  it("returns sensible defaults when env vars are unset", () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
    vi.stubEnv("AI_MONTHLY_IMAGE_LIMIT", "");

    expect(getAIBudgetLimits()).toEqual({
      monthlyBudgetUSD: 20,
      monthlyImageLimit: 100,
    });
  });

  it("reads overrides from env vars", () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "5");
    vi.stubEnv("AI_MONTHLY_IMAGE_LIMIT", "50");

    expect(getAIBudgetLimits()).toEqual({
      monthlyBudgetUSD: 5,
      monthlyImageLimit: 50,
    });
  });

  it("falls back to defaults for invalid or negative env values", () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "not-a-number");
    vi.stubEnv("AI_MONTHLY_IMAGE_LIMIT", "-3");

    const limits = getAIBudgetLimits();
    expect(limits.monthlyBudgetUSD).toBe(20);
    expect(limits.monthlyImageLimit).toBe(100);
  });
});

// ────────────────────────────────────────────────────────────
// checkAIBudget
// ────────────────────────────────────────────────────────────

describe("checkAIBudget", () => {
  it("allows usage well within the budget (happy path)", async () => {
    mockUsageRows([
      { type: "text", provider: "openrouter", count: 100 }, // 100 * 0.002 = 0.2 USD
      { type: "image", provider: "google_imagen", count: 5 }, // 5 * 0.01 = 0.05 USD
    ]);

    const result = await checkAIBudget(SALON_ID);

    expect(result.allowed).toBe(true);
    expect(result.reason).toBeUndefined();
    expect(result.usage).toEqual({
      totalCostUSD: 0.25,
      imageCount: 5,
      cheapCallCount: 0,
    });
    expect(result.budget).toEqual({
      monthlyBudgetUSD: 20,
      monthlyImageLimit: 100,
    });
  });

  it("blocks any operation when the monthly budget is exhausted", async () => {
    // 10 000 text calls * 0.002 = 20 USD >= default budget of 20 USD
    mockUsageRows([{ type: "text", provider: "openrouter", count: 10_000 }]);

    const result = await checkAIBudget(SALON_ID);

    expect(result.allowed).toBe(false);
    // Po polsku, bez kwoty i waluty (salon płaci w złotych).
    expect(result.reason).toBe(AI_BUDGET_EXHAUSTED_MESSAGE);
    expect(result.reason).not.toMatch(/USD|\$|\d+[.,]\d{2}/);
    expect(result.usage.totalCostUSD).toBe(20);
  });

  it("respects a lowered budget from env", async () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "1");
    // 500 text calls * 0.002 = 1 USD >= 1 USD budget
    mockUsageRows([{ type: "text", provider: "openrouter", count: 500 }]);

    const result = await checkAIBudget(SALON_ID);

    expect(result.allowed).toBe(false);
    expect(result.budget.monthlyBudgetUSD).toBe(1);
  });

  it("historyczne wiersze text:openrouter liczą się do budżetu razem z text:vertex", async () => {
    // Dostawcy już nie ma (trackAIUsage go odrzuca), ale wiersze z bieżącego
    // miesiąca zostają: 1000 * 0.002 + 200 * 0.03 = 2 + 6 = 8 USD.
    mockUsageRows([
      { type: "text", provider: "openrouter", count: 1000 },
      { type: "text", provider: CHAT_PROVIDER_ID, count: 200 },
    ]);
    expect((await checkAIBudget(SALON_ID)).usage.totalCostUSD).toBe(8);

    // Same stare wiersze potrafią wyczerpać budżet: 600 * 0.002 = 1.2 USD >= 1 USD.
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "1");
    mockUsageRows([{ type: "text", provider: "openrouter", count: 600 }]);
    const exhausted = await checkAIBudget(SALON_ID);
    expect(exhausted.allowed).toBe(false);
    expect(exhausted.usage.totalCostUSD).toBe(1.2);
  });

  it("B4: historyczne wiersze wideo liczą się do budżetu po cenie Veo, bez limitu sztuk", async () => {
    // 10 klipów sprzed usunięcia wideo: 10 * 0.15 = 1.5 USD (w budżecie)
    mockUsageRows([{ type: "video", provider: "google_veo", count: 10 }]);

    const textResult = await checkAIBudget(SALON_ID);
    expect(textResult.allowed).toBe(true);
    expect(textResult.usage).toEqual({ totalCostUSD: 1.5, imageCount: 0, cheapCallCount: 0 });

    const imageResult = await checkAIBudget(SALON_ID, "image");
    expect(imageResult.allowed).toBe(true);
  });

  it("blocks image and banner generation when the image unit limit is reached", async () => {
    mockUsageRows([
      { type: "image", provider: "google_imagen", count: 60 },
      { type: "banner", provider: "google_imagen", count: 40 },
    ]);

    const imageResult = await checkAIBudget(SALON_ID, "image");
    expect(imageResult.allowed).toBe(false);
    expect(imageResult.reason).toContain("obrazow");
    expect(imageResult.usage.imageCount).toBe(100);

    const bannerResult = await checkAIBudget(SALON_ID, "banner");
    expect(bannerResult.allowed).toBe(false);
  });

  it("does not count free sharp operations toward the image unit limit", async () => {
    // sharp = server-side processing, zero API cost
    mockUsageRows([
      { type: "image", provider: "sharp", count: 500 },
      { type: "banner", provider: "sharp", count: 200 },
    ]);

    const result = await checkAIBudget(SALON_ID, "image");

    expect(result.allowed).toBe(true);
    expect(result.usage.imageCount).toBe(0);
    expect(result.usage.totalCostUSD).toBe(0);
  });

  it("uses the default cost for unknown type:provider combinations", async () => {
    mockUsageRows([{ type: "text", provider: "mystery_provider", count: 10 }]);

    const result = await checkAIBudget(SALON_ID);

    expect(result.usage.totalCostUSD).toBe(10 * DEFAULT_COST_PER_USE);
  });

  it("błąd bazy → odmowa (fail-closed), log z podciągiem alertu", async () => {
    mockGroupBy.mockRejectedValue(new Error("db down"));

    const result = await checkAIBudget(SALON_ID, "text");

    expect(result.allowed).toBe(false);
    expect(result.unavailable).toBe(true);
    expect(result.reason).toBe(AI_ERROR_MESSAGES.AI_UNAVAILABLE);
    expect(result.usage).toEqual({
      totalCostUSD: 0,
      imageCount: 0,
      cheapCallCount: 0,
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, fields] = vi.mocked(logger.warn).mock.calls[0]!;
    // Alert w Cloud Logging filtruje po tym podciągu — nie zmieniać.
    expect(message).toContain("[AI Budget] Failed to compute usage");
    expect(message).toBe("[AI Budget] Failed to compute usage — failing closed");
    expect(fields).toMatchObject({ salonId: SALON_ID, errorName: "Error" });
  });

  it("błąd bazy: w logu sama nazwa i kod błędu, bez treści zapytania i parametrów", async () => {
    const error = Object.assign(
      new Error('Failed query: select … where "salon_id" = $1\nparams: salon-secret-param'),
      { code: "57014" },
    );
    mockGroupBy.mockRejectedValue(error);

    await checkAIBudget(SALON_ID, "text");

    const [, fields] = vi.mocked(logger.warn).mock.calls[0]!;
    expect(fields).toEqual({ errorName: "Error", code: "57014", salonId: SALON_ID });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/Failed query|params|salon-secret-param/);
  });

  it("odmowa wyczerpanego budżetu nie jest oznaczona jako niedostępność", async () => {
    mockUsageRows([{ type: "text", provider: "openrouter", count: 10_000 }]);

    const result = await checkAIBudget(SALON_ID);

    expect(result.allowed).toBe(false);
    expect(result.unavailable).toBeUndefined();
  });

  it("odczyt idzie przez forSalon z salonId sprawdzanego salonu, raz", async () => {
    mockUsageRows([{ type: "text", provider: "openrouter", count: 100 }]);

    const result = await checkAIBudget(SALON_ID);

    expect(mockForSalon).toHaveBeenCalledTimes(1);
    expect(mockForSalon).toHaveBeenCalledWith(SALON_ID);
    expect(result.usage.totalCostUSD).toBe(0.2);
  });

  it("pusty salonId: odmowa bez wyjątku, bez zapytania", async () => {
    const result = await checkAIBudget("", "image");

    expect(result.allowed).toBe(false);
    expect(result.unavailable).toBe(true);
    expect(result.usage).toEqual({ totalCostUSD: 0, imageCount: 0, cheapCallCount: 0 });
    expect(mockGroupBy).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "[AI Budget] Failed to compute usage — failing closed",
      expect.objectContaining({ salonId: "" }),
    );
  });
});

// ────────────────────────────────────────────────────────────
// Limity planu (poziomy AI): Basic — limit wywołań tanich funkcji i sufit
// USD, Pro — budżet USD planu; AI_MONTHLY_BUDGET_USD jako sufit awaryjny
// ────────────────────────────────────────────────────────────

const vertexRows = (prompt: string, count: number): UsageRow => ({
  type: "text",
  provider: CHAT_PROVIDER_ID,
  prompt,
  count,
});

describe("getPlanAIBudgetLimits", () => {
  it("bez zmiennej: budżet planu (Basic 3 USD + 100 wywołań, Pro 8 USD bez limitu wywołań)", () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
    vi.stubEnv("AI_MONTHLY_IMAGE_LIMIT", "");
    expect(getPlanAIBudgetLimits(PLAN_AI_LIMITS.basic)).toEqual({
      monthlyBudgetUSD: 3,
      monthlyImageLimit: 100,
      monthlyCallLimit: 100,
    });
    expect(getPlanAIBudgetLimits(PLAN_AI_LIMITS.pro)).toEqual({
      monthlyBudgetUSD: 8,
      monthlyImageLimit: 100,
    });
  });

  it("zmienna jako sufit: min(plan, zmienna) — 20 nie podnosi, 5 obniża Pro", () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "20");
    expect(getPlanAIBudgetLimits(PLAN_AI_LIMITS.pro).monthlyBudgetUSD).toBe(8);
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "5");
    expect(getPlanAIBudgetLimits(PLAN_AI_LIMITS.pro).monthlyBudgetUSD).toBe(5);
    expect(getPlanAIBudgetLimits(PLAN_AI_LIMITS.basic).monthlyBudgetUSD).toBe(3);
  });

  it("niepoprawna zmienna → limit planu", () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "abc");
    expect(getPlanAIBudgetLimits(PLAN_AI_LIMITS.pro).monthlyBudgetUSD).toBe(8);
  });
});

describe("checkAIBudget — Basic: limit wywołań tanich funkcji", () => {
  beforeEach(() => vi.stubEnv("AI_MONTHLY_BUDGET_USD", ""));

  it("99 tanich wywołań → wolno; 100 → AI_LIMIT_REACHED z komunikatem", async () => {
    mockUsageRows([vertexRows("search", 50), vertexRows("generate_description", 49)]);
    const ok = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search", op: "text" });
    expect(ok.allowed).toBe(true);
    expect(ok.usage.cheapCallCount).toBe(99);

    mockUsageRows([vertexRows("search", 50), vertexRows("photo_caption", 50)]);
    const out = await checkAIBudget(SALON_ID, { plan: "basic", feature: "photo_caption", op: "text" });
    expect(out.allowed).toBe(false);
    expect(out.code).toBe("AI_LIMIT_REACHED");
    expect(out.unavailable).toBeUndefined();
    expect(out.reason).toBe(aiCallLimitReachedMessage(100));
    expect(out.usage.cheapCallCount).toBe(100);
    expect(out.budget.monthlyCallLimit).toBe(100);
  });

  it("liczą się tylko wiersze tanich funkcji — inne funkcje i brak nazwy nie", async () => {
    mockUsageRows([
      vertexRows("search", 99),
      vertexRows("business_chat", 30),
      { type: "text", provider: CHAT_PROVIDER_ID, prompt: null, count: 10 },
      { type: "image", provider: "sharp", prompt: "image_enhance", count: 500 },
    ]);
    const result = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search" });
    expect(result.usage.cheapCallCount).toBe(99);
  });

  it("historyczne wiersze dawnego dostawcy z nazwą taniej funkcji liczą się do limitu", async () => {
    mockUsageRows([
      { type: "text", provider: "openrouter", prompt: "search", count: 60 },
      vertexRows("search", 40),
    ]);
    const result = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search" });
    expect(result.allowed).toBe(false);
    expect(result.code).toBe("AI_LIMIT_REACHED");
  });

  it("funkcja bez kosztu (image_enhance) nie jest blokowana limitem wywołań ani sufitem USD", async () => {
    // 100 × 0,03 = 3 USD: wyczerpany i limit wywołań, i sufit USD Basic.
    mockUsageRows([vertexRows("search", 100)]);
    const result = await checkAIBudget(SALON_ID, { plan: "basic", feature: "image_enhance" });
    expect(result.allowed).toBe(true);
    // Ta sama sytuacja dla funkcji z kosztem spoza listy: odmowa sufitu USD.
    const paid = await checkAIBudget(SALON_ID, { plan: "basic", feature: "other" });
    expect(paid.allowed).toBe(false);
  });

  it("sufit USD Basic (3 USD) działa jako bezpiecznik niezależnie od licznika, bez kwoty w komunikacie", async () => {
    // 100 wywołań funkcji spoza listy po 0,03 USD = 3 USD (np. błąd klasyfikacji).
    mockUsageRows([vertexRows("business_chat", 100)]);
    const result = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search" });
    expect(result.allowed).toBe(false);
    expect(result.code).toBe("AI_LIMIT_REACHED");
    expect(result.reason).toBe(AI_MONTHLY_LIMIT_REACHED_MESSAGE);
    expect(result.reason).not.toMatch(/USD|\$|\d+[.,]\d{2}/);
    expect(result.budget.monthlyBudgetUSD).toBe(3);
  });
});

describe("checkAIBudget — zmiana planu w trakcie miesiąca", () => {
  beforeEach(() => vi.stubEnv("AI_MONTHLY_BUDGET_USD", ""));

  it("Pro→Basic: koszt z Pro ≥ 3 USD przy 40 tanich wywołaniach → AI_LIMIT_REACHED bez kwoty USD", async () => {
    // Wiersze z części miesiąca w Pro: 70 × 0,03 (czat) + 40 × 0,03 (tanie) = 3,30 USD.
    mockUsageRows([vertexRows("business_chat", 70), vertexRows("search", 40)]);
    const result = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search", op: "text" });
    expect(result.usage.cheapCallCount).toBe(40);
    expect(result.usage.totalCostUSD).toBe(3.3);
    expect(result.allowed).toBe(false);
    expect(result.unavailable).toBeUndefined();
    expect(result.code).toBe("AI_LIMIT_REACHED");
    expect(result.reason).toBe(AI_MONTHLY_LIMIT_REACHED_MESSAGE);
    expect(result.reason).not.toContain("USD");
    // Ten sam stan zużycia w Pro: w budżecie 8 USD.
    expect((await checkAIBudget(SALON_ID, { plan: "pro", feature: "search", op: "text" })).allowed).toBe(true);
  });

  it("Basic→Pro: 100 tanich wywołań (3 USD) → Pro przepuszcza do 8 USD", async () => {
    mockUsageRows([vertexRows("search", 100)]);
    const basic = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search", op: "text" });
    expect(basic.allowed).toBe(false);
    expect(basic.code).toBe("AI_LIMIT_REACHED");

    const pro = await checkAIBudget(SALON_ID, { plan: "pro", feature: "search", op: "text" });
    expect(pro.usage.totalCostUSD).toBe(3);
    expect(pro.allowed).toBe(true);
    expect(
      (await checkAIBudget(SALON_ID, { plan: "pro", feature: "business_chat", op: "text" })).allowed,
    ).toBe(true);

    // 100 + 166 wywołań = 266 × 0,03 = 7,98 USD → wolno; 267 = 8,01 USD → odmowa budżetu Pro.
    mockUsageRows([vertexRows("search", 100), vertexRows("business_chat", 166)]);
    expect((await checkAIBudget(SALON_ID, { plan: "pro", feature: "search" })).allowed).toBe(true);
    mockUsageRows([vertexRows("search", 100), vertexRows("business_chat", 167)]);
    const over = await checkAIBudget(SALON_ID, { plan: "pro", feature: "search" });
    expect(over.allowed).toBe(false);
    expect(over.code).toBeUndefined();
  });
});

describe("checkAIBudget — Pro: budżet planu 8 USD", () => {
  it("7,99 USD → wolno; 8,00 USD → odmowa budżetu (bez kodu limitu wywołań)", async () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
    // 7,99 USD = 799 × 0,01 USD (Imagen) — koszt liczony z COST_MAP.
    mockUsageRows([{ type: "image", provider: "google_imagen", prompt: "x", count: 799 }]);
    const ok = await checkAIBudget(SALON_ID, { plan: "pro", feature: "business_chat", op: "text" });
    expect(ok.usage.totalCostUSD).toBe(7.99);
    expect(ok.allowed).toBe(true);
    expect(ok.budget.monthlyCallLimit).toBeUndefined();

    mockUsageRows([vertexRows("business_chat", 200), vertexRows("search", 200)]);
    const out = await checkAIBudget(SALON_ID, { plan: "pro", feature: "search", op: "text" });
    expect(out.usage.totalCostUSD).toBe(12);
    expect(out.allowed).toBe(false);
    expect(out.code).toBeUndefined();

    // Dokładnie 8,00 USD = 800 × 0,01 USD — granica: ≥ budżetu to odmowa.
    mockUsageRows([{ type: "image", provider: "google_imagen", prompt: "x", count: 800 }]);
    const edge = await checkAIBudget(SALON_ID, { plan: "pro" });
    expect(edge.usage.totalCostUSD).toBe(8);
    expect(edge.allowed).toBe(false);
  });

  it("Pro: tanie wywołania ponad 100 nie są limitowane liczbą", async () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
    mockUsageRows([vertexRows("search", 150)]); // 4,5 USD
    const result = await checkAIBudget(SALON_ID, { plan: "pro", feature: "search" });
    expect(result.allowed).toBe(true);
    expect(result.usage.cheapCallCount).toBe(150);
  });

  it("AI_MONTHLY_BUDGET_USD=20 nie podnosi budżetu Pro ponad 8", async () => {
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "20");
    mockUsageRows([vertexRows("business_chat", 267)]); // 8,01 USD
    const result = await checkAIBudget(SALON_ID, { plan: "pro" });
    expect(result.allowed).toBe(false);
    expect(result.budget.monthlyBudgetUSD).toBe(8);
  });
});

describe("checkAIBudget — plan spoza rejestru", () => {
  it.each(["enterprise", "", "toString"])("%j → odmowa fail-closed bez zapytania", async (plan) => {
    const result = await checkAIBudget(SALON_ID, { plan });
    expect(result.allowed).toBe(false);
    expect(result.unavailable).toBe(true);
    expect(mockGroupBy).not.toHaveBeenCalled();
  });
});

// ────────────────────────────────────────────────────────────
// COST_MAP sanity (shared with GET /api/ai/usage)
// ────────────────────────────────────────────────────────────

describe("COST_MAP", () => {
  it("keeps the documented per-use costs", () => {
    expect(COST_MAP["video:google_veo"]).toBe(0.15);
    expect(COST_MAP["image:google_imagen"]).toBe(0.01);
    expect(COST_MAP["banner:google_imagen"]).toBe(0.01);
    expect(COST_MAP["image:sharp"]).toBe(0);
    expect(COST_MAP["text:openrouter"]).toBe(0.002);
  });

  it("text:vertex is an overstated estimate, above the old text cost and the default", () => {
    expect(COST_MAP["text:vertex"]).toBe(0.03);
    expect(COST_MAP["text:vertex"]!).toBeGreaterThan(COST_MAP["text:openrouter"]!);
    expect(COST_MAP["text:vertex"]!).toBeGreaterThan(DEFAULT_COST_PER_USE);
  });

  it("text:vertex pokrywa szacunek z tokenów (stawki od 2027-01-01 z dopłatą eu) i nie przekracza go o więcej niż cent", () => {
    const e = CHAT_CALL_ESTIMATE;
    const estimate =
      (e.inputTokens * e.inputUSDPerMillionTokens + e.outputTokens * e.outputUSDPerMillionTokens) /
      1_000_000;
    // 8000 × 1,65e-6 + 2000 × 8,25e-6 = 0,0132 + 0,0165 = 0,0297 USD.
    // Stała liczbowa celowo, nie wzór z kodu (test nie może być kopią implementacji).
    expect(estimate).toBeCloseTo(0.0297, 6);
    expect(COST_MAP["text:vertex"]!).toBeGreaterThanOrEqual(estimate);
    expect(COST_MAP["text:vertex"]! - estimate).toBeLessThan(0.01);
  });

  it("szacunek bierze wyższą, standardową stawkę (nie wprowadzającą 0,75 / 3,75 USD)", () => {
    // Progi 1,5 / 7,5 to stawki standardowe bez dopłaty eu: dopłata ~10% jest
    // założeniem niepotwierdzonym w cenniku, więc test jej nie wymusza.
    expect(CHAT_CALL_ESTIMATE.inputUSDPerMillionTokens).toBeGreaterThanOrEqual(1.5);
    expect(CHAT_CALL_ESTIMATE.outputUSDPerMillionTokens).toBeGreaterThanOrEqual(7.5);
    // Wyjście liczone jako pełny limit odpowiedzi czatu (maxOutputTokens 2000).
    expect(CHAT_CALL_ESTIMATE.outputTokens).toBeGreaterThanOrEqual(2000);
  });

  it("klucz kosztu tekstu to text:<CHAT_PROVIDER_ID> — ten sam dostawca co zapis użycia", () => {
    expect(COST_MAP[`text:${CHAT_PROVIDER_ID}`]).toBe(0.03);
  });
});
// ────────────────────────────────────────────────────────────
// Reguła „limit wykorzystany” (checkAIBudget i GET /api/ai/usage)
// ────────────────────────────────────────────────────────────

describe("isMonthlyAILimitReached", () => {
  const basic = getPlanAIBudgetLimits(PLAN_AI_LIMITS.basic);
  const pro = getPlanAIBudgetLimits(PLAN_AI_LIMITS.pro);
  const usage = (cheapCallCount: number, totalCostUSD: number) => ({ cheapCallCount, totalCostUSD, imageCount: 0 });

  it("Basic: 99 wywołań → nie; 100 → tak (limit wywołań)", () => {
    expect(isMonthlyAILimitReached(usage(99, 2.97), basic)).toBe(false);
    expect(isCallLimitReached(usage(100, 3), basic)).toBe(true);
    expect(isMonthlyAILimitReached(usage(100, 3), basic)).toBe(true);
  });

  it("Basic: sufit USD przed limitem wywołań → tak (przy 40 wywołaniach)", () => {
    expect(isCallLimitReached(usage(40, 3), basic)).toBe(false);
    expect(isBudgetReached(usage(40, 3), basic)).toBe(true);
    expect(isMonthlyAILimitReached(usage(40, 3), basic)).toBe(true);
  });

  it("Pro: bez limitu wywołań, sam budżet 8 USD", () => {
    expect(isCallLimitReached(usage(500, 1), pro)).toBe(false);
    expect(isMonthlyAILimitReached(usage(500, 7.99), pro)).toBe(false);
    expect(isMonthlyAILimitReached(usage(0, 8), pro)).toBe(true);
  });

  it("ta sama reguła co checkAIBudget dla taniej funkcji Basic", async () => {
    for (const [calls, cost] of [[99, 2.97], [100, 3], [40, 3]] as const) {
      const rows: UsageRow[] = [
        { type: "text", provider: CHAT_PROVIDER_ID, prompt: "search", count: calls },
        // Dopełnienie kosztu wierszami spoza tanich funkcji (np. z czasu planu Pro).
        ...(cost > calls * 0.03
          ? [{ type: "text", provider: CHAT_PROVIDER_ID, prompt: "business_chat", count: Math.round((cost - calls * 0.03) / 0.03) }]
          : []),
      ];
      mockUsageRows(rows);
      const check = await checkAIBudget(SALON_ID, { plan: "basic", feature: "search" });
      expect(check.allowed).toBe(!isMonthlyAILimitReached(check.usage, check.budget));
    }
  });
});
