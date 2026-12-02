/**
 * Treść odpowiedzi błędu tras trendów (500) i newslettera (błąd modelu).
 *
 * Odpowiedź ma stałą treść bez tekstu złapanego wyjątku; szczegóły błędu
 * trafiają wyłącznie do logu (w newsletterze: kod i status dostawcy, bez
 * komunikatu). Odpowiedź 400 walidacji nadal zwraca błędy pól.
 *
 * Bramka jest prawdziwa; mockowane są jej zależności (sesja, salon, plan,
 * limit zapytań, budżet), baza i logger. Model newslettera to
 * `MockLanguageModelV2` zamiast `getChatModel()`.
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { LanguageModel } from "ai";
import type { MockLanguageModelV2 } from "ai/test";
import { GET as trends } from "@/app/api/ai/business/trends/route";
import { POST as newsletter } from "@/app/api/ai/content/newsletter/route";
import { AI_ERROR_MESSAGES } from "@/lib/ai/model";
import { failingModel, providerError, textModel } from "./ai-text-model";
import { createMockRequest } from "./helpers";

const m = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getUserSalonId: vi.fn(),
  getSalonAIAccess: vi.fn(),
  rateCheck: vi.fn(),
  checkAIBudget: vi.fn(),
  trackAIUsage: vi.fn(),
  getChatModel: vi.fn(),
  generateBusinessTrends: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn(),
}));

// Moduł newsletterów jest zamrożony; tu sprawdzamy treść odpowiedzi samej trasy.
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "newsletters" ? false : actual.isModuleFrozen(key),
  };
});

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => m.requireAuth(...a),
  isAuthError: (r: unknown) => r instanceof NextResponse,
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...a: unknown[]) => m.getUserSalonId(...a),
}));
vi.mock("@/lib/subscription", () => ({
  getSalonAIAccess: (...a: unknown[]) => m.getSalonAIAccess(...a),
}));
vi.mock("@/lib/rate-limit", () => ({
  aiRateLimit: { checkAsync: (...a: unknown[]) => m.rateCheck(...a) },
}));
vi.mock("@/lib/ai/usage-limits", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/usage-limits")>()),
  checkAIBudget: (...a: unknown[]) => m.checkAIBudget(...a),
}));
vi.mock("@/lib/db", () => {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve([]),
    then: (resolve: (rows: unknown[]) => unknown) => resolve([]),
  };
  return { db: chain };
});
vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...a: unknown[]) => m.loggerWarn(...a),
    error: (...a: unknown[]) => m.loggerError(...a),
  },
}));
vi.mock("@/lib/ai/helpers", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/helpers")>()),
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
}));
vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
vi.mock("@/lib/ai/business/trends", () => ({
  generateBusinessTrends: (...a: unknown[]) => m.generateBusinessTrends(...a),
}));

const SALON = "salon-1";
const MARKER =
  "znacznik-bledu jan.kowalski@example.com SELECT * FROM clients WHERE salon_id = 'salon-1'";

/** Model of the current test; `getChatModel()` returns it. */
let model: MockLanguageModelV2;

/** Dostęp do AI z `getSalonAIAccess`: Pro z pełnym AI. */
const PRO_AI = { tier: "full", planSlug: "pro", switchedOff: false } as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("GOOGLE_VERTEX_PROJECT", "test-project");
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", undefined);
  vi.stubEnv("google_application_credentials", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("sieć zablokowana w testach");
    }),
  );
  model = textModel("TEMAT: Nowosci\n\nTresc newslettera.");
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
  m.requireAuth.mockResolvedValue({ user: { id: "u1" }, session: {} });
  m.getUserSalonId.mockResolvedValue(SALON);
  m.getSalonAIAccess.mockResolvedValue(PRO_AI);
  m.rateCheck.mockResolvedValue({ success: true, reset: 0 });
  m.checkAIBudget.mockResolvedValue({ allowed: true });
  m.trackAIUsage.mockResolvedValue(undefined);
  m.generateBusinessTrends.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const getTrends = () => trends(createMockRequest("http://localhost/api/ai/business/trends"));
const postNewsletter = (body: unknown) =>
  newsletter(
    createMockRequest("http://localhost/api/ai/content/newsletter", { method: "POST", body }),
  );

describe("ai/business/trends — odpowiedź 500", () => {
  it("wyjątek Error → 500 ze stałą treścią, tekst błędu tylko w logu", async () => {
    const thrown = new Error(MARKER);
    m.generateBusinessTrends.mockRejectedValue(thrown);
    const res = await getTrends();
    expect(res.status).toBe(500);
    const raw = await res.text();
    expect(JSON.parse(raw)).toEqual({ error: "Failed to compute business trends" });
    expect(raw).not.toContain("znacznik-bledu");
    expect(raw).not.toContain("example.com");
    expect(m.loggerError).toHaveBeenCalledWith("[AI Business Trends] Error", { error: thrown });
  });

  it("rzucona wartość niebędąca Error → ta sama stała treść", async () => {
    m.generateBusinessTrends.mockRejectedValue(MARKER);
    const res = await getTrends();
    expect(res.status).toBe(500);
    const raw = await res.text();
    expect(JSON.parse(raw)).toEqual({ error: "Failed to compute business trends" });
    expect(raw).not.toContain("znacznik-bledu");
  });

  it("ścieżka szczęśliwa → 200 z wynikiem bez zmian", async () => {
    const result = { trends: [{ metric: "revenue", change: 12 }] };
    m.generateBusinessTrends.mockResolvedValue(result);
    const res = await getTrends();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(m.generateBusinessTrends).toHaveBeenCalledWith(SALON);
  });
});

describe("ai/content/newsletter POST — odpowiedź błędu modelu i 400", () => {
  it("wyjątek w generowaniu → 502 ze stałą treścią, w logu bez tekstu błędu", async () => {
    model = failingModel(new Error(MARKER));
    const res = await postNewsletter({ topic: "Nowosci jesienne" });
    expect(res.status).toBe(502);
    const raw = await res.text();
    expect(JSON.parse(raw)).toEqual({
      error: AI_ERROR_MESSAGES.AI_PROVIDER_ERROR,
      code: "AI_PROVIDER_ERROR",
    });
    expect(raw).not.toContain("znacznik-bledu");
    expect(raw).not.toContain("example.com");
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ feature: "newsletter", salonId: SALON, code: "AI_PROVIDER_ERROR" }),
    );
    const logged = JSON.stringify([m.loggerWarn.mock.calls, m.loggerError.mock.calls]);
    expect(logged).not.toContain("znacznik-bledu");
    expect(logged).not.toContain("example.com");
  });

  it("błąd HTTP dostawcy → 502, komunikat dostawcy ani w odpowiedzi, ani w logu", async () => {
    model = failingModel(providerError(500, "INTERNAL"));
    const res = await postNewsletter({ topic: "Nowosci jesienne" });
    expect(res.status).toBe(502);
    const raw = await res.text();
    expect(raw).not.toContain("znacznik");
    expect(JSON.stringify(m.loggerWarn.mock.calls)).not.toContain("znacznik");
  });

  it("błąd walidacji ciała → 400 nadal z błędami pól w details", async () => {
    const res = await postNewsletter({ topic: "" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; details: Record<string, unknown> };
    expect(body.error).toBe("Invalid request");
    expect(body.details).toBeTypeOf("object");
    expect(body.details).not.toBeNull();
    expect(Object.keys(body.details)).toContain("topic");
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});
