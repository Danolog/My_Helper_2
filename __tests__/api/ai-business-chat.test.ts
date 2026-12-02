// @vitest-environment node
/**
 * POST /api/ai/business/chat — czat asystenta na modelu z getChatModel().
 *
 * Prawdziwe: trasa, bramka (@/lib/ai/gate), streamBusinessChat z prawdziwym
 * streamText z paczki `ai`, mapowanie błędów z @/lib/ai/model. Mockowane:
 * sesja, salon, plan, limit zapytań, budżet, zapis zużycia, warstwa danych
 * salonu i sam model (MockLanguageModelV2 zamiast getChatModel()).
 * `fetch` rzuca błąd — test, który zapomni o mocku modelu, pada.
 *
 * Mutacje kontrolne: zapis zużycia przed konfiguracją modelu (czerwony test
 * „brak GOOGLE_VERTEX_PROJECT”); `onError` zwraca `String(error)` (czerwone
 * testy treści strumienia); usunięty `requireProAI` (czerwone testy bramki);
 * salonId z ciała żądania (czerwony test rozdzielenia salonów); usunięta
 * transformacja filtra treści (czerwony test content-filter).
 */
import { createRequire } from "node:module";
import { NextResponse } from "next/server";
import { APICallError, type LanguageModel } from "ai";
import { MockLanguageModelV2, convertArrayToReadableStream } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const m = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getUserSalonId: vi.fn(),
  getSalonAIAccess: vi.fn(),
  rateCheck: vi.fn(),
  checkAIBudget: vi.fn(),
  trackAIUsage: vi.fn(),
  recordAIUsageTokens: vi.fn(),
  getChatModel: vi.fn(),
  forSalon: vi.fn(),
  eq: vi.fn(),
}));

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
// Prawdziwy `createRateLimit` zostaje: z niego liczy globalny sufit dzienny
// w modelu z getChatModel() (global-limit.ts). Atrapa tylko limitu na salon.
vi.mock("@/lib/rate-limit", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/rate-limit")>()),
  aiRateLimit: { checkAsync: (...a: unknown[]) => m.rateCheck(...a) },
}));
vi.mock("@/lib/ai/usage-limits", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/usage-limits")>()),
  checkAIBudget: (...a: unknown[]) => m.checkAIBudget(...a),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/ai/helpers", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/helpers")>()),
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
  recordAIUsageTokens: (...a: unknown[]) => m.recordAIUsageTokens(...a),
}));
vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
// Odczyty salonu: forSalon zapisuje salonId, a `raw` wykonuje zapytanie na
// atrapie transakcji (każdy etap zwraca pusty wynik), żeby warunki `eq` poszły.
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    m.forSalon(salonId);
    return { raw: (fn: (tx: unknown) => unknown) => fn(fakeTx()) };
  },
}));
vi.mock("drizzle-orm", async (importActual) => {
  const actual = await importActual<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: (...a: unknown[]) => {
      m.eq(...a);
      return (actual.eq as (...x: unknown[]) => unknown)(...a);
    },
  };
});

import { POST } from "@/app/api/ai/business/chat/route";
import { AI_ERROR_MESSAGES } from "@/lib/ai/model";
import { logger } from "@/lib/logger";
import { clients } from "@/lib/schema";

const SALON_A = "salon-a";
const SALON_B = "salon-b";

function fakeTx(): unknown {
  const chain: Record<string, unknown> = {};
  for (const step of ["select", "from", "where", "innerJoin", "groupBy", "orderBy", "limit"]) {
    chain[step] = () => chain;
  }
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve([]).then(resolve, reject);
  return chain;
}

const USAGE = { inputTokens: 10, outputTokens: 3, totalTokens: 13 };
const USAGE_ROW_ID = "usage-row-1";

/** Część strumienia modelu (typ z interfejsu modelu, bez importu paczki dostawcy). */
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV2["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;

function textChunks(deltas: string[], finishReason = "stop"): StreamPart[] {
  return [
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "t1" },
    ...deltas.map((delta) => ({ type: "text-delta", id: "t1", delta })),
    { type: "text-end", id: "t1" },
    { type: "finish", finishReason, usage: USAGE },
  ] as StreamPart[];
}

/** Model, który odpowiada podanymi kawałkami strumienia. */
function streamingModel(chunks: StreamPart[]): MockLanguageModelV2 {
  return new MockLanguageModelV2({
    doStream: async () => ({ stream: convertArrayToReadableStream<StreamPart>(chunks) }),
  });
}

/** Model, którego wywołanie kończy się błędem dostawcy (bez ponowień). */
function failingModel(error: unknown): MockLanguageModelV2 {
  return new MockLanguageModelV2({
    doStream: async () => {
      throw error;
    },
  });
}

function providerError(statusCode: number, googleStatus: string, message: string): APICallError {
  return new APICallError({
    message,
    url: "https://example.invalid/v1/projects/test-project/models/x",
    requestBodyValues: { contents: "Ile zarobilam w tym miesiacu?" },
    statusCode,
    responseBody: JSON.stringify({ error: { message, status: googleStatus } }),
    data: { error: { code: statusCode, message, status: googleStatus } },
    isRetryable: false,
  });
}

function chatReq(body: unknown) {
  return createMockRequest("http://localhost/api/ai/business/chat", { method: "POST", body });
}
const user = (text: string, id = "u") => ({ id, role: "user", parts: [{ type: "text", text }] });
const okBody = () => ({ messages: [user("Jak idzie salon?")] });

/** Części strumienia UI (linie `data: {...}`), bez `[DONE]`. */
async function readUIStream(res: Response) {
  const raw = await res.text();
  const parts = raw
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as { type: string; delta?: string; errorText?: string });
  return {
    raw,
    text: parts
      .filter((p) => p.type === "text-delta")
      .map((p) => p.delta)
      .join(""),
    errors: parts.filter((p) => p.type === "error").map((p) => p.errorText),
  };
}

let model: MockLanguageModelV2;
let consoleError: ReturnType<typeof vi.spyOn>;

/** Dostęp do AI z `getSalonAIAccess`: Pro z pełnym AI / brak dostępu. */
const PRO_AI = { tier: "full", planSlug: "pro", switchedOff: false } as const;
const NO_AI = { tier: "none", planSlug: null, switchedOff: false } as const;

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
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  m.requireAuth.mockResolvedValue({ user: { id: "u1" }, session: {} });
  m.getUserSalonId.mockResolvedValue(SALON_A);
  m.getSalonAIAccess.mockResolvedValue(PRO_AI);
  m.rateCheck.mockResolvedValue({ success: true, reset: 0 });
  m.checkAIBudget.mockResolvedValue({ allowed: true });
  m.trackAIUsage.mockResolvedValue(USAGE_ROW_ID);
  m.recordAIUsageTokens.mockResolvedValue(undefined);
  model = streamingModel(textChunks(["Przychód ", "rośnie."]));
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ai/business/chat — odpowiedź modelu", () => {
  it("salon Pro: strumień z odpowiedzią, zapis zużycia raz, model z getChatModel(), bez własnych providerOptions", async () => {
    const res = await POST(chatReq(okBody()));

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const stream = await readUIStream(res);
    expect(stream.text).toBe("Przychód rośnie.");
    expect(stream.errors).toEqual([]);

    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON_A, "business_chat", { messageCount: 1 });
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(model.doStreamCalls).toHaveLength(1);
    const call = model.doStreamCalls[0]!;
    // Opcje myślenia daje model z getChatModel() (middleware), nie chat.ts.
    expect(call.providerOptions).toBeUndefined();
    expect(call.maxOutputTokens).toBe(2000);
    expect(call.prompt[0]).toMatchObject({ role: "system" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("zapis zużycia po konfiguracji modelu i przed strumieniem", async () => {
    await (await POST(chatReq(okBody()))).text();

    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0] ?? 0;
    expect(order(m.getChatModel)).toBeLessThan(order(m.trackAIUsage));
    expect(order(m.trackAIUsage)).toBeLessThan(order(m.forSalon));
  });
});

describe("ai/business/chat — błędy dostawcy w strumieniu", () => {
  it("błąd dostawcy (500) → polski tekst AI_PROVIDER_ERROR, bez tekstu wyjątku i bez wypisu do konsoli", async () => {
    model = failingModel(providerError(500, "INTERNAL", "Internal error for test-project"));

    const res = await POST(chatReq(okBody()));

    expect(res.status).toBe(200);
    const stream = await readUIStream(res);
    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_PROVIDER_ERROR]);
    expect(stream.raw).not.toContain("Internal error");
    expect(stream.raw).not.toContain("test-project");
    expect(stream.raw).not.toContain("Ile zarobilam");
    expect(logger.warn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ feature: "business_chat", salonId: SALON_A, code: "AI_PROVIDER_ERROR", providerStatus: 500 }),
    );
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("Internal error");
    // Domyślny onError SDK wypisałby cały wyjątek (z treścią zapytania) do konsoli.
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("limit dostawcy (429) → tekst AI_PROVIDER_BUSY w strumieniu", async () => {
    model = failingModel(providerError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for test-project"));

    const stream = await readUIStream(await POST(chatReq(okBody())));

    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_PROVIDER_BUSY]);
    expect(stream.raw).not.toContain("Quota");
  });

  it("RESOURCE_EXHAUSTED w trakcie strumienia (po części odpowiedzi) → tekst AI_PROVIDER_BUSY", async () => {
    const midStream = providerError(400, "RESOURCE_EXHAUSTED", "Resource exhausted for test-project");
    model = streamingModel([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Przychód " },
      { type: "error", error: midStream },
    ] as StreamPart[]);

    const stream = await readUIStream(await POST(chatReq(okBody())));

    expect(stream.text).toBe("Przychód ");
    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_PROVIDER_BUSY]);
    expect(stream.raw).not.toContain("Resource exhausted");
  });

  it("filtr treści dostawcy (finishReason content-filter) → tekst AI_RESPONSE_BLOCKED zamiast pustej odpowiedzi", async () => {
    model = streamingModel(textChunks([], "content-filter"));

    const stream = await readUIStream(await POST(chatReq(okBody())));

    expect(stream.text).toBe("");
    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_RESPONSE_BLOCKED]);
    expect(logger.warn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_RESPONSE_BLOCKED", errorName: "AIResponseBlockedError" }),
    );
  });

  it("zwykłe zakończenie i ucięcie przez limit długości → bez błędu w strumieniu", async () => {
    for (const reason of ["stop", "length"]) {
      model = streamingModel(textChunks(["Odpowiedź"], reason));
      const stream = await readUIStream(await POST(chatReq(okBody())));
      expect(stream.text, reason).toBe("Odpowiedź");
      expect(stream.errors, reason).toEqual([]);
    }
  });
});

describe("ai/business/chat — konfiguracja modelu", () => {
  async function useRealGetChatModel() {
    const actual = await vi.importActual<typeof import("@/lib/ai/model")>("@/lib/ai/model");
    m.getChatModel.mockImplementation(() => actual.getChatModel());
  }

  it.each([
    ["brak GOOGLE_VERTEX_PROJECT", () => vi.stubEnv("GOOGLE_VERTEX_PROJECT", undefined)],
    ["pusty GOOGLE_VERTEX_PROJECT", () => vi.stubEnv("GOOGLE_VERTEX_PROJECT", "")],
    ["klucz w pliku (GOOGLE_APPLICATION_CREDENTIALS)", () => vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/tmp/key.json")],
  ])("%s → 503 AI_UNAVAILABLE, bez zapisu zużycia, bez modelu i bez danych salonu", async (_label, setEnv) => {
    await useRealGetChatModel();
    setEnv();

    const res = await POST(chatReq(okBody()));
    const { status, body } = await parseResponse(res);

    expect(status).toBe(503);
    expect(body).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
    expect(m.trackAIUsage).not.toHaveBeenCalled();
    expect(m.forSalon).not.toHaveBeenCalled();
    expect(model.doStreamCalls).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("prawdziwy getChatModel() z projektem: trasa przechodzi do modelu (sieć zablokowana → błąd w strumieniu)", async () => {
    await useRealGetChatModel();
    // Uwierzytelnienie bez sieci: bez serwera metadanych i bez pobierania
    // tokenu (ta sama instancja biblioteki, którą ładuje SDK).
    vi.stubEnv("METADATA_SERVER_DETECTION", "none");
    const requireFromVertex = createRequire(createRequire(import.meta.url).resolve("@ai-sdk/google-vertex"));
    const { GoogleAuth } = requireFromVertex("google-auth-library") as {
      GoogleAuth: { prototype: { getClient: (...args: unknown[]) => Promise<unknown> } };
    };
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      getAccessToken: async () => ({ token: "test-token" }),
    });

    const res = await POST(chatReq(okBody()));
    const stream = await readUIStream(res);

    expect(res.status).toBe(200);
    // Jedyna próba sieci to żądanie do Vertex AI w lokalizacji eu, zablokowane mockiem fetch.
    const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^https:\/\/aiplatform\.eu\.rep\.googleapis\.com\/v1\/projects\/test-project\/locations\/eu\//);
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(stream.errors).toHaveLength(1);
    expect(Object.values(AI_ERROR_MESSAGES)).toContain(stream.errors[0]);
    expect(stream.raw).not.toContain("sieć zablokowana");
  });
});

describe("ai/business/chat — bramka", () => {
  it("salon Basic → 403 PLAN_UPGRADE_REQUIRED, model niewołany", async () => {
    m.getSalonAIAccess.mockResolvedValue(NO_AI);

    const { status, body } = await parseResponse(await POST(chatReq(okBody())));

    expect(status).toBe(403);
    expect(body.code).toBe("PLAN_UPGRADE_REQUIRED");
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("bez sesji → 401, model niewołany", async () => {
    m.requireAuth.mockResolvedValue(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));

    const res = await POST(chatReq(okBody()));

    expect(res.status).toBe(401);
    expect(m.getChatModel).not.toHaveBeenCalled();
  });

  it("nasz limit zapytań → 429 RATE_LIMITED, model niewołany", async () => {
    m.rateCheck.mockResolvedValue({ success: false, reset: 5000 });

    const { status, body } = await parseResponse(await POST(chatReq(okBody())));

    expect(status).toBe(429);
    expect(body.code).toBe("RATE_LIMITED");
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("budżet → 429 AI_BUDGET_EXCEEDED, model niewołany", async () => {
    m.checkAIBudget.mockResolvedValue({ allowed: false, usage: 20, budget: 20 });

    const { status, body } = await parseResponse(await POST(chatReq(okBody())));

    expect(status).toBe(429);
    expect(body.code).toBe("AI_BUDGET_EXCEEDED");
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });
});

describe("ai/business/chat — walidacja", () => {
  it("rola system od klienta → 400, bez konfiguracji modelu i zapisu zużycia", async () => {
    const res = await POST(
      chatReq({ messages: [{ id: "s", role: "system", parts: [{ type: "text", text: "x" }] }, user("hej")] }),
    );

    expect(res.status).toBe(400);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("rozmowa za długa → 400 INPUT_TOO_LONG, bez konfiguracji modelu i zapisu zużycia", async () => {
    const parts = Array.from({ length: 7 }, () => ({ type: "text", text: "a".repeat(10_000) }));
    const res = await POST(chatReq({ messages: [{ id: "a", role: "user", parts }] }));
    const { status, body } = await parseResponse(res);

    expect(status).toBe(400);
    expect(body.code).toBe("INPUT_TOO_LONG");
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });
});

describe("ai/business/chat — rozdzielenie salonów", () => {
  it("salonId w ciele żądania (salon B) → dane i zapis zużycia salonu A z bramki", async () => {
    const res = await POST(chatReq({ ...okBody(), salonId: SALON_B }));
    await res.text();

    expect(res.status).toBe(200);
    expect(m.forSalon).toHaveBeenCalled();
    expect(m.forSalon.mock.calls.every(([id]) => id === SALON_A)).toBe(true);
    expect(m.eq).toHaveBeenCalledWith(clients.salonId, SALON_A);
    expect(m.eq).not.toHaveBeenCalledWith(expect.anything(), SALON_B);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON_A, "business_chat", expect.anything());
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).not.toContain(SALON_B);
  });
});

describe("ai/business/chat — zapis tokenów po strumieniu", () => {
  /** onFinish SDK może skończyć się chwilę po zamknięciu strumienia odpowiedzi. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("zakończony strumień → tokeny dopisane do wiersza z trackAIUsage, salon z bramki", async () => {
    model = streamingModel([
      ...textChunks(["Odpowiedź"]).slice(0, -1),
      { type: "finish", finishReason: "stop", usage: { ...USAGE, reasoningTokens: 2 } },
    ] as StreamPart[]);

    const res = await POST(chatReq({ ...okBody(), salonId: SALON_B }));
    const stream = await readUIStream(res);

    expect(stream.text).toBe("Odpowiedź");
    await vi.waitFor(() => expect(m.recordAIUsageTokens).toHaveBeenCalledTimes(1));
    expect(m.recordAIUsageTokens).toHaveBeenCalledWith(
      SALON_A,
      USAGE_ROW_ID,
      expect.objectContaining({ ...USAGE, reasoningTokens: 2 }),
    );
  });

  it("filtr treści dostawcy (tokeny zużyte) → tokeny dopisane", async () => {
    model = streamingModel(textChunks([], "content-filter"));

    const stream = await readUIStream(await POST(chatReq(okBody())));

    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_RESPONSE_BLOCKED]);
    await vi.waitFor(() => expect(m.recordAIUsageTokens).toHaveBeenCalledTimes(1));
  });

  it("brak id wiersza (zapis zużycia nie wyszedł) → bez dopisania, odpowiedź bez zmian", async () => {
    m.trackAIUsage.mockResolvedValue(undefined);

    const stream = await readUIStream(await POST(chatReq(okBody())));
    await settle();

    expect(stream.text).toBe("Przychód rośnie.");
    expect(m.recordAIUsageTokens).not.toHaveBeenCalled();
  });

  it("błąd zapisu tokenów → odpowiedź 200 z pełnym tekstem, log bez treści rozmowy", async () => {
    m.recordAIUsageTokens.mockRejectedValue(new Error("Jak idzie salon? zapis padł"));

    const res = await POST(chatReq(okBody()));
    const stream = await readUIStream(res);
    await vi.waitFor(() => expect(m.recordAIUsageTokens).toHaveBeenCalledTimes(1));
    await settle();

    expect(res.status).toBe(200);
    expect(stream.text).toBe("Przychód rośnie.");
    expect(stream.errors).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith("[AI Business] Usage callback failed", { errorName: "Error", code: undefined });
    const logged = JSON.stringify([vi.mocked(logger.warn).mock.calls, vi.mocked(logger.error).mock.calls]);
    expect(logged).not.toContain("Jak idzie salon");
    expect(logged).not.toContain("Przychód");
  });

  it("błąd dostawcy w trakcie strumienia → bez dopisania, bez wyjątku", async () => {
    model = streamingModel([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Przychód " },
      { type: "error", error: providerError(500, "INTERNAL", "Internal error") },
    ] as StreamPart[]);

    const res = await POST(chatReq(okBody()));
    const stream = await readUIStream(res);
    await settle();

    expect(res.status).toBe(200);
    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_PROVIDER_ERROR]);
    expect(m.recordAIUsageTokens).not.toHaveBeenCalled();
  });

  it("błąd dostawcy w trakcie strumienia → wiersz zużycia zapisany przed strumieniem zostaje", async () => {
    // Zapis kończy się przed pierwszym kawałkiem strumienia modelu.
    let rowWrittenBeforeStream = false;
    m.trackAIUsage.mockImplementation(async () => USAGE_ROW_ID);
    model = new MockLanguageModelV2({
      doStream: async () => {
        rowWrittenBeforeStream = m.trackAIUsage.mock.calls.length === 1;
        return {
          stream: convertArrayToReadableStream<StreamPart>([
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Przychód " },
            { type: "error", error: providerError(503, "UNAVAILABLE", "Service unavailable") },
          ] as StreamPart[]),
        };
      },
    });

    const res = await POST(chatReq(okBody()));
    const stream = await readUIStream(res);
    await settle();

    expect(res.status).toBe(200);
    expect(stream.errors).toEqual([AI_ERROR_MESSAGES.AI_PROVIDER_ERROR]);
    expect(rowWrittenBeforeStream).toBe(true);
    // Jeden zapis, bez cofania: czat nie ma ścieżki, która usuwa albo
    // nadpisuje wiersz po błędzie strumienia (tokeny dopisuje tylko onFinish).
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON_A, "business_chat", { messageCount: 1 });
    expect(m.recordAIUsageTokens).not.toHaveBeenCalled();
  });

  it("błąd wywołania modelu przed strumieniem → bez dopisania", async () => {
    model = failingModel(providerError(429, "RESOURCE_EXHAUSTED", "Quota exceeded"));

    await readUIStream(await POST(chatReq(okBody())));
    await settle();

    expect(m.recordAIUsageTokens).not.toHaveBeenCalled();
  });

  it("klient przerywa strumień przed końcem → bez dopisania, bez wyjątku", async () => {
    // Strumień modelu bez `finish`: zostaje otwarty, aż klient się rozłączy.
    model = new MockLanguageModelV2({
      doStream: async () => ({
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] } as StreamPart);
            controller.enqueue({ type: "text-start", id: "t1" } as StreamPart);
            controller.enqueue({ type: "text-delta", id: "t1", delta: "Przy" } as StreamPart);
          },
        }),
      }),
    });

    const res = await POST(chatReq(okBody()));
    const reader = res.body!.getReader();
    await reader.read();
    await expect(reader.cancel()).resolves.toBeUndefined();
    await settle();

    expect(m.recordAIUsageTokens).not.toHaveBeenCalled();
  });
});
