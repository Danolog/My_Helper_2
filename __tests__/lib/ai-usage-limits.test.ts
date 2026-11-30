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
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import {
  checkAIBudget,
  getAIBudgetLimits,
  CHAT_CALL_ESTIMATE,
  COST_MAP,
  DEFAULT_COST_PER_USE,
} from "@/lib/ai/usage-limits";
import { logger } from "@/lib/logger";

const SALON_ID = "11111111-2222-3333-4444-555555555555";

type UsageRow = { type: string; provider: string; count: number };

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
    expect(result.reason).toContain("budzet");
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
    expect(textResult.usage).toEqual({ totalCostUSD: 1.5, imageCount: 0 });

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
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, fields] = vi.mocked(logger.warn).mock.calls[0]!;
    // Alert w Cloud Logging filtruje po tym podciągu — nie zmieniać.
    expect(message).toContain("[AI Budget] Failed to compute usage");
    expect(message).toBe("[AI Budget] Failed to compute usage — failing closed");
    expect(fields).toMatchObject({ salonId: SALON_ID });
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
    expect(result.usage).toEqual({ totalCostUSD: 0, imageCount: 0 });
    expect(mockGroupBy).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "[AI Budget] Failed to compute usage — failing closed",
      expect.objectContaining({ salonId: "" }),
    );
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
