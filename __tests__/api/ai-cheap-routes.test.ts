/**
 * Trasy tanich funkcji AI (Basic) i strona zużycia z prawdziwą bramką
 * (`@/lib/ai/gate`), prawdziwym `getSalonAIAccess` (subskrypcja + flaga
 * `AI_IN_PLAN`), prawdziwym rejestrem poziomów i prawdziwym licznikiem
 * `checkAIBudget` / `getMonthlyAIUsage`.
 *
 * Mockowane: sesja, salon z sesji, odczyty `forSalon().raw` (kolejno:
 * subskrypcja, zużycie miesiąca, dane trasy), limit zapytań na minutę,
 * model, zapis zużycia.
 *
 * Zasada liczenia: odpowiedź modelu bezużyteczna („zepsuta”) też zużywa limit
 * (counted-model-call.ts), więc po 100 takich wywołaniach 101. dostaje 429
 * bez wywołania modelu.
 *
 * Mutacje kontrolne: trasa bez `feature` w bramce → czerwone „Basic: 200”;
 * odpowiedź 429 z `usage` / `budget` dla Basic → czerwone „bez USD”;
 * `image_enhance` liczone do limitu → czerwone „poprawianie zdjęć poza
 * limitem”.
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const m = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getUserSalonId: vi.fn(),
  raw: vi.fn(),
  rateCheck: vi.fn(),
  getChatModel: vi.fn(),
  generateText: vi.fn(),
  parseSearchIntent: vi.fn(),
  searchByIntent: vi.fn(),
  trackAIUsage: vi.fn(),
  getSalonContext: vi.fn(),
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => m.requireAuth(...a),
  isAuthError: (r: unknown) => r instanceof NextResponse,
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...a: unknown[]) => m.getUserSalonId(...a),
}));
vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (...a: unknown[]) => m.raw(...a) }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/rate-limit", () => ({
  aiRateLimit: { checkAsync: (...a: unknown[]) => m.rateCheck(...a) },
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
vi.mock("ai", async (importActual) => ({
  ...(await importActual<typeof import("ai")>()),
  generateText: (...a: unknown[]) => m.generateText(...a),
}));
vi.mock("@/lib/ai/search", () => ({
  parseSearchIntent: (...a: unknown[]) => m.parseSearchIntent(...a),
  searchByIntent: (...a: unknown[]) => m.searchByIntent(...a),
}));
vi.mock("@/lib/ai/helpers", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/helpers")>()),
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
  getSalonContext: (...a: unknown[]) => m.getSalonContext(...a),
}));

import { POST as generateDescription } from "@/app/api/ai/content/generate-description/route";
import { POST as photoCaption } from "@/app/api/ai/content/photo-caption/route";
import { POST as enhance } from "@/app/api/ai/image/enhance/route";
import { POST as search } from "@/app/api/ai/search/route";
import { GET as usage } from "@/app/api/ai/usage/route";
import { requireProAI } from "@/lib/ai/gate";
import {
  AI_BUDGET_EXHAUSTED_MESSAGE,
  AI_DISABLED_MESSAGE,
  aiCallLimitReachedMessage,
} from "@/lib/ai/plan-ai-limits";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";

const SALON = "salon-1";
const DAY = 86_400_000;
const PHOTO_ID = "a1b2c3d4-e5f6-4890-abcd-ef1234567890";

/** Wiersz subskrypcji w kształcie odczytu `readSalonAccess`. */
function sub(planSlug: "basic" | "pro", status: string, dates: { trialEndsAt?: Date; currentPeriodEnd?: Date } = {}) {
  return {
    planSlug,
    planName: planSlug === "pro" ? "Pro" : "Basic",
    status,
    trialEndsAt: dates.trialEndsAt ?? null,
    currentPeriodStart: null,
    currentPeriodEnd: dates.currentPeriodEnd ?? null,
    createdAt: new Date(Date.now() - 30 * DAY),
  };
}
const inDays = (n: number) => new Date(Date.now() + n * DAY);

const BASIC_TRIAL = [sub("basic", "trialing", { trialEndsAt: inDays(7) })];
const PRO_ACTIVE = [sub("pro", "active", { currentPeriodEnd: inDays(20) })];
const TRIAL_EXPIRED = [sub("basic", "trialing", { trialEndsAt: inDays(-1) })];

/** Wiersze zużycia miesiąca (`ai_generated_media` zgrupowane): tekst Vertex po 0,03 USD. */
const used = (feature: string, count: number) => [
  { type: "text", provider: CHAT_PROVIDER_ID, prompt: feature, count },
];

/** Kolejne odczyty `forSalon().raw`: subskrypcja, potem zużycie miesiąca. */
function reads(subscription: unknown[], usageRows?: unknown[]) {
  m.raw.mockResolvedValueOnce(subscription);
  if (usageRows) m.raw.mockResolvedValueOnce(usageRows);
}

const PHOTO_ROW = {
  id: PHOTO_ID,
  description: "Efekt koloryzacji",
  productsUsed: null,
  techniques: "Balayage",
  duration: 90,
  beforePhotoUrl: null,
  afterPhotoUrl: null,
  employeeFirstName: "Marta",
  serviceName: "Koloryzacja",
};

/** Trzy tanie funkcje Basic: trasa, jej AI_FEATURE i żądanie, które przechodzi walidację. */
const CHEAP_ROUTES = [
  {
    feature: "search",
    call: () =>
      search(createMockRequest("http://localhost/api/ai/search", { method: "POST", body: { query: "klientki z dzisiaj" } })),
    modelCalled: () => m.parseSearchIntent.mock.calls.length > 0,
    modelCalls: () => m.parseSearchIntent.mock.calls.length,
    /** Odpowiedź bez intencji → 422. */
    breakModel: () => m.parseSearchIntent.mockResolvedValue(null),
    brokenStatus: 422,
  },
  {
    feature: "generate_description",
    call: () =>
      generateDescription(
        createMockRequest("http://localhost/api/ai/content/generate-description", {
          method: "POST",
          body: { serviceName: "Koloryzacja" },
        }),
      ),
    modelCalled: () => m.generateText.mock.calls.length > 0,
    modelCalls: () => m.generateText.mock.calls.length,
    /** Odpowiedź zatrzymana filtrem treści → 422 AI_RESPONSE_BLOCKED. */
    breakModel: () => m.generateText.mockResolvedValue({ text: "", finishReason: "content-filter" }),
    brokenStatus: 422,
  },
  {
    feature: "photo_caption",
    call: () =>
      photoCaption(
        createMockRequest("http://localhost/api/ai/content/photo-caption", {
          method: "POST",
          body: { photoId: PHOTO_ID, platform: "instagram" },
        }),
      ),
    modelCalled: () => m.generateText.mock.calls.length > 0,
    modelCalls: () => m.generateText.mock.calls.length,
    /** Odpowiedź zatrzymana filtrem treści → 422 AI_RESPONSE_BLOCKED. */
    breakModel: () => m.generateText.mockResolvedValue({ text: "", finishReason: "content-filter" }),
    brokenStatus: 422,
  },
] as const;

/** Klucze i wartości odpowiedzi bez śladu kwot USD. */
function expectNoUSD(body: unknown) {
  const json = JSON.stringify(body);
  expect(json).not.toMatch(/USD|\$/i);
  expect(json).not.toMatch(/budget|cost/i);
}

const flagOn = () => vi.stubEnv("AI_IN_PLAN", "on");

beforeEach(() => {
  vi.clearAllMocks();
  m.raw.mockReset();
  // Trzeci odczyt (tylko podpis zdjęcia): zdjęcie z galerii salonu.
  m.raw.mockResolvedValue(PHOTO_ROW);
  m.requireAuth.mockResolvedValue({ user: { id: "u1" }, session: {} });
  m.getUserSalonId.mockResolvedValue(SALON);
  m.rateCheck.mockResolvedValue({ success: true, reset: 0 });
  m.getChatModel.mockReturnValue({ modelId: "test-model" });
  m.generateText.mockResolvedValue({ text: "Gotowy tekst.", finishReason: "stop" });
  m.parseSearchIntent.mockResolvedValue({ entity: "clients", description: "Klientki" });
  m.searchByIntent.mockResolvedValue([]);
  m.trackAIUsage.mockResolvedValue(undefined);
  m.getSalonContext.mockResolvedValue({
    salonName: "Salon",
    industryType: "beauty_salon",
    industryLabel: "salon kosmetyczny",
  });
  vi.stubEnv("AI_MONTHLY_BUDGET_USD", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(CHEAP_ROUTES)("tania funkcja $feature — prawdziwa bramka i limit planu", (route) => {
  it("Basic, 99 wywołań w miesiącu → 200, model wołany, zużycie zapisane pod nazwą funkcji", async () => {
    flagOn();
    reads(BASIC_TRIAL, used(route.feature, 99));
    const res = await route.call();
    expect(res.status).toBe(200);
    expect(route.modelCalled()).toBe(true);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, route.feature, { outcome: "ok" });
  });

  it("Basic: „zepsuta” odpowiedź modelu zużywa limit; przy 100 zapisanych 101. (też zepsute) → 429 bez modelu", async () => {
    flagOn();
    route.breakModel();

    // 100. wywołanie (99 zapisanych): model odpowiada bezużytecznie, kod jak dotąd, wiersz zapisany.
    reads(BASIC_TRIAL, used(route.feature, 99));
    expect((await route.call()).status).toBe(route.brokenStatus);
    expect(route.modelCalls()).toBe(1);
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, route.feature, { outcome: "unusable" });

    // 101. wywołanie: licznik widzi 100 wierszy (także „zepsute”) → 429, model nie wołany.
    vi.clearAllMocks();
    m.raw.mockReset();
    reads(BASIC_TRIAL, used(route.feature, 100));
    const { status, body } = await parseResponse(await route.call());
    expect(status).toBe(429);
    expect(body.code).toBe("AI_LIMIT_REACHED");
    expect(route.modelCalls()).toBe(0);
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("Basic, 101. wywołanie (100 w miesiącu) → 429 AI_LIMIT_REACHED, bez kwot USD, bez modelu", async () => {
    flagOn();
    reads(BASIC_TRIAL, used(route.feature, 100));
    const { status, body } = await parseResponse(await route.call());
    expect(status).toBe(429);
    expect(body).toEqual({
      error: aiCallLimitReachedMessage(100),
      code: "AI_LIMIT_REACHED",
      cheapCalls: 100,
      cheapLimit: 100,
    });
    expectNoUSD(body);
    expect(route.modelCalled()).toBe(false);
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("Basic: limit liczy wszystkie trzy tanie funkcje razem (40 + 30 + 30 = 100 → 429)", async () => {
    flagOn();
    reads(BASIC_TRIAL, [
      ...used("search", 40),
      ...used("generate_description", 30),
      ...used("photo_caption", 30),
    ]);
    expect((await route.call()).status).toBe(429);
  });

  it("Pro, 150 tanich wywołań (4,50 USD) → 200: Pro nie ma limitu wywołań", async () => {
    flagOn();
    reads(PRO_ACTIVE, used(route.feature, 150));
    expect((await route.call()).status).toBe(200);
  });

  it("Pro, budżet 8 USD wyczerpany → 429 AI_BUDGET_EXCEEDED, komunikat bez kwoty", async () => {
    flagOn();
    reads(PRO_ACTIVE, used("business_chat", 267)); // 8,01 USD
    const { status, body } = await parseResponse(await route.call());
    expect(status).toBe(429);
    expect(body.code).toBe("AI_BUDGET_EXCEEDED");
    expect(body.error).toBe(AI_BUDGET_EXHAUSTED_MESSAGE);
    expect(route.modelCalled()).toBe(false);
  });

  it.each([
    ["Basic", BASIC_TRIAL],
    ["Pro", PRO_ACTIVE],
  ])("flaga AI_IN_PLAN zamknięta, %s → 403 AI_DISABLED, bez licznika i modelu", async (_label, subscription) => {
    reads(subscription);
    const { status, body } = await parseResponse(await route.call());
    expect(status).toBe(403);
    expect(body).toEqual({ error: AI_DISABLED_MESSAGE, code: "AI_DISABLED" });
    expect(m.raw).toHaveBeenCalledTimes(1);
    expect(route.modelCalled()).toBe(false);
  });

  it("okres próbny po terminie → 403 PLAN_UPGRADE_REQUIRED", async () => {
    flagOn();
    reads(TRIAL_EXPIRED);
    const { status, body } = await parseResponse(await route.call());
    expect(status).toBe(403);
    expect(body.code).toBe("PLAN_UPGRADE_REQUIRED");
    expect(route.modelCalled()).toBe(false);
  });

  it("brak sesji → 401, bez odczytów", async () => {
    flagOn();
    m.requireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await route.call()).status).toBe(401);
    expect(m.raw).not.toHaveBeenCalled();
  });

  it("brak salonu → 404, bez odczytów", async () => {
    flagOn();
    m.getUserSalonId.mockResolvedValue(null);
    expect((await route.call()).status).toBe(404);
    expect(m.raw).not.toHaveBeenCalled();
  });

  it("błąd odczytu zużycia → 503 AI_UNAVAILABLE (fail-closed), bez modelu", async () => {
    flagOn();
    m.raw.mockResolvedValueOnce(BASIC_TRIAL).mockRejectedValueOnce(new Error("db down"));
    const { status, body } = await parseResponse(await route.call());
    expect(status).toBe(503);
    expect(body.code).toBe("AI_UNAVAILABLE");
    expect(route.modelCalled()).toBe(false);
  });
});

describe("wyszukiwanie — zapis zaraz po odpowiedzi modelu, przed bazą", () => {
  beforeEach(flagOn);

  const call = () =>
    search(createMockRequest("http://localhost/api/ai/search", { method: "POST", body: { query: "klientki z dzisiaj" } }));

  it("400 „Nieznany typ encji” po intencji → wiersz zapisany", async () => {
    reads(BASIC_TRIAL, used("search", 10));
    m.searchByIntent.mockResolvedValue(null);
    const { status, body } = await parseResponse(await call());
    expect(status).toBe(400);
    expect(body).toEqual({ error: "Nieznany typ encji" });
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "search", { outcome: "ok" });
  });

  it("błąd bazy w searchByIntent po odpowiedzi modelu → 500, wiersz zapisany przed zapytaniem", async () => {
    reads(BASIC_TRIAL, used("search", 10));
    let recordedBeforeQuery = -1;
    m.searchByIntent.mockImplementation(async () => {
      recordedBeforeQuery = m.trackAIUsage.mock.calls.length;
      throw new Error("db down");
    });
    expect((await call()).status).toBe(500);
    expect(recordedBeforeQuery).toBe(1);
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
  });
});

describe("poprawianie zdjęć (image_enhance) — Basic i Pro poza limitem wywołań", () => {
  beforeEach(flagOn);

  it("Basic po 100 tanich wywołaniach i ponad sufitem 3 USD: bramka przepuszcza", async () => {
    reads(BASIC_TRIAL, [...used("search", 100), ...used("business_chat", 20)]); // 3,60 USD
    expect(await requireProAI({ feature: "image_enhance" })).toEqual({ salonId: SALON });
  });

  it("Basic po 100 tanich wywołaniach: trasa przechodzi bramkę (400 z walidacji, nie 429)", async () => {
    reads(BASIC_TRIAL, used("search", 100));
    const res = await enhance(
      createMockRequest("http://localhost/api/ai/image/enhance", { method: "POST", body: {} }),
    );
    expect(res.status).toBe(400);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("flaga zamknięta → 403 AI_DISABLED także dla poprawiania zdjęć", async () => {
    vi.stubEnv("AI_IN_PLAN", "");
    reads(BASIC_TRIAL);
    const res = await enhance(
      createMockRequest("http://localhost/api/ai/image/enhance", { method: "POST", body: {} }),
    );
    expect(res.status).toBe(403);
  });
});

describe("GET /api/ai/usage — Basic: licznik x / 100, Pro: budżet", () => {
  const get = () => usage(createMockRequest("http://localhost/api/ai/usage?period=month"));

  it("Basic → { tier: cheap, cheapCalls, cheapLimit } bez żadnych pól i wartości USD", async () => {
    flagOn();
    reads(BASIC_TRIAL, [...used("search", 30), ...used("photo_caption", 12), ...used("image_enhance", 5)]);
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, tier: "cheap", cheapCalls: 42, cheapLimit: 100, limitReached: false });
    expectNoUSD(body);
    // Jeden odczyt zużycia: Basic nie dostaje statystyk z kosztami.
    expect(m.raw).toHaveBeenCalledTimes(2);
  });

  it("Basic po wykorzystaniu limitu → nadal 200 (strona zużycia bez limitów), licznik przycięty do limitu", async () => {
    flagOn();
    m.rateCheck.mockResolvedValue({ success: false, reset: 5000 });
    reads(BASIC_TRIAL, used("search", 130));
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(200);
    // Równoległe wywołania przekroczyły 100 — salon widzi 100 / 100, nie 130 / 100.
    expect(body).toEqual({ success: true, tier: "cheap", cheapCalls: 100, cheapLimit: 100, limitReached: true });
    expect(m.rateCheck).not.toHaveBeenCalled();
  });

  it("Basic: dokładnie 100 wywołań → limitReached; 99 → jeszcze nie", async () => {
    flagOn();
    reads(BASIC_TRIAL, used("search", 100));
    expect((await parseResponse(await get())).body).toMatchObject({ cheapCalls: 100, limitReached: true });
    reads(BASIC_TRIAL, used("search", 99));
    expect((await parseResponse(await get())).body).toMatchObject({ cheapCalls: 99, limitReached: false });
  });

  it("Basic: sufit USD przed limitem wywołań (Pro→Basic w miesiącu) → limitReached przy 40 / 100, bez USD", async () => {
    flagOn();
    // 100 wywołań czatu z czasu planu Pro (3,00 USD = sufit Basic) + 40 tanich.
    reads(BASIC_TRIAL, [...used("business_chat", 100), ...used("search", 40)]);
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, tier: "cheap", cheapCalls: 40, cheapLimit: 100, limitReached: true });
    expectNoUSD(body);
    // Ta sama reguła co bramka: tanie wywołanie dostaje teraz 429.
    reads(BASIC_TRIAL, [...used("business_chat", 100), ...used("search", 40)]);
    const denied = await requireProAI({ feature: "search" });
    expect((denied as Response).status).toBe(429);
  });

  it("Pro → tier full, koszt i budżet miesiąca (8 USD) oraz statystyki okresu", async () => {
    flagOn();
    reads(PRO_ACTIVE, used("business_chat", 150)); // 4,50 USD
    m.raw.mockResolvedValueOnce([{ type: "text", provider: CHAT_PROVIDER_ID, count: 150 }]);
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      tier: "full",
      costUSD: 4.5,
      budgetUSD: 8,
      limitReached: false,
      period: "month",
    });
    expect(body.usage).toEqual([
      expect.objectContaining({ type: "text", provider: CHAT_PROVIDER_ID, count: 150 }),
    ]);
    expect(body).not.toHaveProperty("cheapLimit");
  });

  it("Pro: AI_MONTHLY_BUDGET_USD niższe od planu obniża budżet (sufit awaryjny)", async () => {
    flagOn();
    vi.stubEnv("AI_MONTHLY_BUDGET_USD", "5");
    reads(PRO_ACTIVE, []);
    m.raw.mockResolvedValueOnce([]);
    const { body } = await parseResponse(await get());
    expect(body).toMatchObject({ tier: "full", costUSD: 0, budgetUSD: 5 });
  });

  it("Pro: budżet miesiąca wykorzystany → 200 z limitReached: true", async () => {
    flagOn();
    reads(PRO_ACTIVE, used("business_chat", 267)); // 8,01 USD
    m.raw.mockResolvedValueOnce([]);
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(200);
    expect(body).toMatchObject({ tier: "full", budgetUSD: 8, limitReached: true });
  });

  it("flaga zamknięta → 403 AI_DISABLED", async () => {
    reads(PRO_ACTIVE);
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(403);
    expect(body.code).toBe("AI_DISABLED");
  });

  it("okres próbny po terminie → 403 PLAN_UPGRADE_REQUIRED", async () => {
    flagOn();
    reads(TRIAL_EXPIRED);
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(403);
    expect(body.code).toBe("PLAN_UPGRADE_REQUIRED");
  });

  it("brak sesji → 401; brak salonu → 404 — bez odczytów", async () => {
    flagOn();
    m.requireAuth.mockResolvedValueOnce(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await get()).status).toBe(401);
    m.getUserSalonId.mockResolvedValueOnce(null);
    expect((await get()).status).toBe(404);
    expect(m.raw).not.toHaveBeenCalled();
  });

  it("błąd odczytu zużycia → 500, w logu sama nazwa i kod błędu", async () => {
    flagOn();
    m.raw
      .mockResolvedValueOnce(BASIC_TRIAL)
      .mockRejectedValueOnce(Object.assign(new Error("Failed query: … params: salon-1"), { code: "57014" }));
    const { status, body } = await parseResponse(await get());
    expect(status).toBe(500);
    expect(body).toEqual({ error: "Błąd pobierania statystyk" });
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith("[AI Usage] Error fetching usage stats", {
      errorName: "Error",
      code: "57014",
    });
  });
});
