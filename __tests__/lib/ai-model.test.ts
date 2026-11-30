// @vitest-environment node
/**
 * getChatModel() — jedyne miejsce wyboru modelu czatu (Vertex AI, lokalizacja `eu`).
 *
 * Bez wywołań na żywo: `fetch` podmieniony na rejestrator, a klient ADC
 * biblioteki uwierzytelnienia Google (ta sama kopia, której używa SDK) zwraca
 * stały token. Każdy adres spoza Vertex AI rzuca błąd, a HOME wskazuje pusty
 * katalog, więc prawdziwe poświadczenia z maszyny nie mają jak się włączyć.
 *
 * Mutacje kontrolne: `low` → `minimal` (czerwony test ciała żądania);
 * lokalizacja `eu` → `global` (czerwony adres); lokalizacja ze zmiennej
 * środowiskowej (czerwony test `GOOGLE_VERTEX_LOCATION=global` i strażnik
 * manifestu); usunięcie odmowy przy `GOOGLE_APPLICATION_CREDENTIALS`
 * (czerwone testy odmowy); komunikat wyjątku w ciele odpowiedzi (czerwone
 * testy ciała); drugi import SDK pod `src/` (czerwony test statyczny);
 * 401 usunięte ze statusów „niedostępny” (czerwony test 401); usunięte
 * rozpoznawanie błędu gaxios po symbolu (czerwony test GaxiosError); wzorzec
 * projektu dopuszcza `?` (czerwona próbka ze znakiem zapytania); usunięty
 * middleware z `getChatModel()` (czerwony test ciała żądania); usunięte
 * `retryAfter` z ciała (czerwony test AI_PROVIDER_BUSY); dodatkowe pole w logu
 * (czerwony test zestawu pól); import podścieżki SDK albo innego dostawcy,
 * model jako napis w wywołaniu, w stałej albo przez alias funkcji, `//`
 * w napisie przed importem podścieżki w tej samej linii (czerwony strażnik dróg
 * do modelu); usunięty domyślny dostawca SDK w model.ts (czerwony test modelu
 * podanego napisem); usunięty middleware sufitu dziennego z `getChatModel()`
 * albo odwrócony warunek sufitu (czerwone testy „sufit dzienny”).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { APICallError, NoSuchModelError, RetryError, generateText, streamText } from "ai";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAIGlobalDailyLimit } from "@/lib/ai/global-limit";
import {
  AIDailyLimitError,
  AIResponseBlockedError,
  AIResponseTruncatedError,
  AIUnavailableError,
  AI_ERROR_MESSAGES,
  CHAT_MODEL_ID,
  CHAT_PROVIDER_OPTIONS,
  aiErrorMessage,
  aiErrorResponse,
  assertUsableFinish,
  getChatModel,
} from "@/lib/ai/model";
import { logger } from "@/lib/logger";

// Podnoszone przez Vitest nad importy: model.ts dostaje atrapę loggera.
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const PROJECT = "test-project";
const EXPECTED_URL = `https://aiplatform.eu.rep.googleapis.com/v1/projects/${PROJECT}/locations/eu/publishers/google/models/${CHAT_MODEL_ID}:generateContent`;

// Biblioteka uwierzytelnienia rozwiązana z miejsca SDK: ta sama instancja modułu,
// którą SDK ładuje (pnpm nie wystawia jej do korzenia node_modules).
const requireHere = createRequire(import.meta.url);
const requireFromVertex = createRequire(requireHere.resolve("@ai-sdk/google-vertex"));
const { GoogleAuth } = requireFromVertex("google-auth-library") as {
  GoogleAuth: { prototype: { getClient: (...args: unknown[]) => Promise<unknown> } };
};

type RecordedCall = { url: string; init: RequestInit };
let calls: RecordedCall[] = [];
let nextResponse: () => Response = () => okResponse();
let getClientSpy: ReturnType<typeof vi.spyOn>;
const emptyHome = mkdtempSync(join(tmpdir(), "ai-model-home-"));

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function okResponse(finishReason = "STOP"): Response {
  return jsonResponse(200, {
    candidates: [
      { content: { role: "model", parts: [{ text: "Odpowiedź testowa" }] }, finishReason },
    ],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 },
  });
}

function googleError(status: number, googleStatus: string, message: string): Response {
  return jsonResponse(status, { error: { code: status, message, status: googleStatus } });
}

/** Wywołanie jak w trasie: sam model, bez osobnych opcji myślenia. */
async function callModel() {
  return generateText({
    model: getChatModel(),
    prompt: "Ile wizyt było w zeszłym tygodniu?",
    maxRetries: 0,
  });
}

/** Ciało ostatniego żądania do Vertex AI. */
function lastBody() {
  return JSON.parse(String(calls.at(-1)!.init.body)) as {
    generationConfig?: Record<string, unknown> & {
      thinkingConfig?: Record<string, unknown>;
    };
  };
}

/** Błąd rzucony przez wywołanie modelu (test pada, gdy wywołanie się uda). */
async function callModelError(): Promise<unknown> {
  try {
    await callModel();
  } catch (error) {
    return error;
  }
  throw new Error("wywołanie modelu miało się nie udać");
}

beforeEach(() => {
  calls = [];
  nextResponse = () => okResponse();
  vi.stubEnv("HOME", emptyHome);
  vi.stubEnv("METADATA_SERVER_DETECTION", "none");
  vi.stubEnv("GOOGLE_VERTEX_PROJECT", PROJECT);
  vi.stubEnv("GOOGLE_VERTEX_LOCATION", undefined);
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", undefined);
  vi.stubEnv("google_application_credentials", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith("https://aiplatform.eu.rep.googleapis.com/")) {
        throw new Error(`sieć zablokowana w testach: ${url}`);
      }
      calls.push({ url, init });
      return nextResponse();
    }),
  );
  getClientSpy = vi
    .spyOn(GoogleAuth.prototype, "getClient")
    .mockResolvedValue({ getAccessToken: async () => ({ token: "test-token" }) });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(logger.warn).mockClear();
});

afterAll(() => {
  rmSync(emptyHome, { recursive: true, force: true });
});

describe("getChatModel — adres, model, uwierzytelnienie", () => {
  it("woła Vertex AI w lokalizacji eu, model gemini-3.8-flash, token z ADC", async () => {
    const result = await callModel();

    expect(result.text).toBe("Odpowiedź testowa");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(EXPECTED_URL);
    expect(calls[0]!.url).toContain("/projects/test-project/locations/eu/");
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get("authorization")).toBe("Bearer test-token");
    expect(getClientSpy).toHaveBeenCalled();
  });

  it("ciało żądania na modelu owiniętym (bez opcji w wywołaniu): thinkingLevel low, bez myśli w odpowiedzi, bez temperature/topP", async () => {
    await callModel();

    const body = lastBody();
    expect(body.generationConfig?.thinkingConfig).toEqual({
      thinkingLevel: "low",
      includeThoughts: false,
    });
    expect(body.generationConfig).not.toHaveProperty("temperature");
    expect(body.generationConfig).not.toHaveProperty("topP");
    expect(body.generationConfig?.thinkingConfig).not.toHaveProperty("thinkingBudget");
  });

  it("GOOGLE_VERTEX_LOCATION=global nie zmienia lokalizacji (eu na stałe w kodzie)", async () => {
    vi.stubEnv("GOOGLE_VERTEX_LOCATION", "global");

    await callModel();

    expect(calls[0]!.url).toBe(EXPECTED_URL);
    expect(calls[0]!.url).not.toContain("global");
  });

  it("świadome nadpisanie w wywołaniu działa tylko dla tego wywołania; stała bez zmian", async () => {
    const model = getChatModel();
    await generateText({
      model,
      prompt: "x",
      maxRetries: 0,
      providerOptions: { google: { thinkingConfig: { thinkingLevel: "high" } } },
    });
    expect(lastBody().generationConfig?.thinkingConfig).toEqual({
      thinkingLevel: "high",
      includeThoughts: false,
    });

    await generateText({ model, prompt: "x", maxRetries: 0 });
    expect(lastBody().generationConfig?.thinkingConfig).toEqual({
      thinkingLevel: "low",
      includeThoughts: false,
    });
    expect(CHAT_PROVIDER_OPTIONS.google.thinkingConfig.thinkingLevel).toBe("low");
  });
});

describe("getChatModel — odmowa przed siecią", () => {
  it.each([
    ["nieustawiony", undefined, "missing_project"],
    ["pusty napis (pusta zmienna repo w workflow)", "", "missing_project"],
    ["z ukośnikiem", "test-project/locations/global", "invalid_project"],
    ["ze znakiem zapytania", "test-project?x", "invalid_project"],
    ["z wielkimi literami", "Test-Project", "invalid_project"],
    ["za krótki", "abc", "invalid_project"],
  ])("projekt %s → AIUnavailableError, zero fetch", (_label, value, reason) => {
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", value);

    let thrown: unknown;
    try {
      getChatModel();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AIUnavailableError);
    expect((thrown as AIUnavailableError).reason).toBe(reason);
    expect((thrown as AIUnavailableError).code).toBe("AI_UNAVAILABLE");
    if (value) expect((thrown as Error).message).not.toContain(value);
    expect(fetch).not.toHaveBeenCalled();
    expect(getClientSpy).not.toHaveBeenCalled();
  });

  it.each(["GOOGLE_APPLICATION_CREDENTIALS", "google_application_credentials"])(
    "ustawione %s → odmowa (klucz w pliku), zero fetch, zero ADC",
    (name) => {
      vi.stubEnv(name, "/tmp/key.json");

      expect(() => getChatModel()).toThrow(AIUnavailableError);
      try {
        getChatModel();
      } catch (error) {
        expect((error as AIUnavailableError).reason).toBe("key_file_credentials");
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(getClientSpy).not.toHaveBeenCalled();
    },
  );
});

describe("getChatModel — sufit dzienny wywołań (wszystkie salony razem)", () => {
  beforeEach(() => {
    resetAIGlobalDailyLimit();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv("AI_GLOBAL_DAILY_REQUEST_LIMIT", "2");
  });

  afterEach(() => {
    resetAIGlobalDailyLimit();
  });

  it("generateText: do limitu przechodzi, powyżej odmowa bez wywołania modelu", async () => {
    await callModel();
    await callModel();
    expect(calls).toHaveLength(2);

    const error = await callModelError();

    expect(error).toBeInstanceOf(AIDailyLimitError);
    expect(calls).toHaveLength(2);
  });

  it("odmowa → 429 AI_BUDGET_EXCEEDED z polskim tekstem, jak odmowa budżetu w bramce", async () => {
    await callModel();
    await callModel();
    const error = await callModelError();

    const res = aiErrorResponse(error, { feature: "search", salonId: "salon-1" });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: AI_ERROR_MESSAGES.AI_BUDGET_EXCEEDED,
      code: "AI_BUDGET_EXCEEDED",
    });
    expect(AI_ERROR_MESSAGES.AI_BUDGET_EXCEEDED).toMatch(/[ąćęłńóśźż]/);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[AI Budget\]/), {
      limit: 2,
    });
  });

  it("streamText: odmowa jako błąd strumienia, bez wywołania modelu", async () => {
    await callModel();
    await callModel();
    const errors: unknown[] = [];

    const result = streamText({
      model: getChatModel(),
      prompt: "Ile wizyt było w zeszłym tygodniu?",
      maxRetries: 0,
      onError: ({ error }) => {
        errors.push(error);
      },
    });
    await result.consumeStream();

    expect(calls).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AIDailyLimitError);
    expect(aiErrorMessage(errors[0])).toBe(AI_ERROR_MESSAGES.AI_BUDGET_EXCEEDED);
  });

  it("licznik wspólny dla wszystkich modeli z getChatModel()", async () => {
    await generateText({ model: getChatModel(), prompt: "a", maxRetries: 0 });
    await generateText({ model: getChatModel(), prompt: "b", maxRetries: 0 });

    await expect(
      generateText({ model: getChatModel(), prompt: "c", maxRetries: 0 }),
    ).rejects.toBeInstanceOf(AIDailyLimitError);
    expect(calls).toHaveLength(2);
  });
});

describe("model podany napisem — domyślny dostawca SDK ustawiony przez model.ts", () => {
  it("generateText i streamText z napisem rzucają NoSuchModelError, zero fetch", async () => {
    expect(globalThis.AI_SDK_DEFAULT_PROVIDER).toBeDefined();

    await expect(
      generateText({ model: "anthropic/claude-sonnet-4", prompt: "x", maxRetries: 0 }),
    ).rejects.toSatisfy((error) => NoSuchModelError.isInstance(error));

    // streamText rozwiązuje model od razu przy wywołaniu, więc rzuca synchronicznie.
    let streamError: unknown;
    try {
      streamText({ model: "openai/gpt-5", prompt: "x", maxRetries: 0 });
    } catch (error) {
      streamError = error;
    }
    expect(NoSuchModelError.isInstance(streamError)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();

    const provider = globalThis.AI_SDK_DEFAULT_PROVIDER!;
    expect(() => provider.textEmbeddingModel("google/text-embedding")).toThrow(NoSuchModelError);
    expect(() => provider.imageModel("google/imagen")).toThrow(NoSuchModelError);
  });
});

describe("aiErrorResponse — błędy dostawcy", () => {
  async function bodyOf(response: Response) {
    const text = await response.text();
    return { text, json: JSON.parse(text) as { error: string; code: string } };
  }

  /** Log błędu bez komunikatu wyjątku i bez nazwy projektu. */
  function expectSafeLog(forbidden: string[]) {
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls[0]);
    for (const text of forbidden) expect(logged).not.toContain(text);
  }

  it("429 dostawcy → 503 AI_PROVIDER_BUSY z retryAfter w ciele i nagłówkiem Retry-After", async () => {
    nextResponse = () => googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for test-project");

    const response = aiErrorResponse(await callModelError(), { feature: "chat", salonId: "salon-1" });
    const { text, json } = await bodyOf(response);

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(json).toEqual({
      error: AI_ERROR_MESSAGES.AI_PROVIDER_BUSY,
      code: "AI_PROVIDER_BUSY",
      retryAfter: 60,
    });
    expect(text).not.toContain("Quota");
    expect(text).not.toContain(PROJECT);
    expectSafeLog(["Quota", PROJECT]);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({
      feature: "chat",
      salonId: "salon-1",
      providerStatus: 429,
      providerErrorStatus: "RESOURCE_EXHAUSTED",
    });
  });

  it("403 dostawcy (brak roli IAM) → 503 AI_UNAVAILABLE, ciało bez tekstu wyjątku", async () => {
    nextResponse = () =>
      googleError(403, "PERMISSION_DENIED", "Permission denied on resource project test-project.");

    const response = aiErrorResponse(await callModelError());
    const { text, json } = await bodyOf(response);

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(json).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
    expect(text).not.toContain("Permission denied");
    expect(text).not.toContain(PROJECT);
    expectSafeLog(["Permission denied", PROJECT]);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({
      providerStatus: 403,
      providerErrorStatus: "PERMISSION_DENIED",
    });
  });

  it("401 dostawcy (token odrzucony) → 503 AI_UNAVAILABLE, ciało bez tekstu wyjątku", async () => {
    nextResponse = () =>
      googleError(401, "UNAUTHENTICATED", "Request had invalid authentication credentials.");

    const response = aiErrorResponse(await callModelError());
    const { text, json } = await bodyOf(response);

    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(json).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
    expect(text).not.toContain("invalid authentication");
    expectSafeLog(["invalid authentication"]);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({
      providerStatus: 401,
      providerErrorStatus: "UNAUTHENTICATED",
    });
  });

  it("404 dostawcy (model niedostępny w lokalizacji) → 503 AI_UNAVAILABLE", async () => {
    nextResponse = () => googleError(404, "NOT_FOUND", "Publisher model was not found");

    const response = aiErrorResponse(await callModelError());

    expect(response.status).toBe(503);
    expect((await bodyOf(response)).json.code).toBe("AI_UNAVAILABLE");
  });

  it("500 dostawcy → 502 AI_PROVIDER_ERROR", async () => {
    nextResponse = () => googleError(500, "INTERNAL", "Internal error encountered.");

    const response = aiErrorResponse(await callModelError());
    const { text, json } = await bodyOf(response);

    expect(response.status).toBe(502);
    expect(json).toEqual({ error: AI_ERROR_MESSAGES.AI_PROVIDER_ERROR, code: "AI_PROVIDER_ERROR" });
    expect(text).not.toContain("Internal error");
  });

  it("błąd ADC z zamockowanej biblioteki uwierzytelnienia → 503 AI_UNAVAILABLE, ciało bez tekstu wyjątku", async () => {
    getClientSpy.mockRejectedValue(
      new Error("Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication"),
    );

    const error = await callModelError();
    const response = aiErrorResponse(error);
    const { text, json } = await bodyOf(response);

    expect(calls).toHaveLength(0);
    expect(response.status).toBe(503);
    expect(json).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
    expect(text).not.toContain("credentials");
    expectSafeLog(["credentials", "cloud.google.com"]);
  });

  it("GaxiosError z biblioteki uwierzytelnienia (np. token z serwera metadanych) → 503 AI_UNAVAILABLE", async () => {
    // gaxios oznacza swoje błędy właściwością pod symbolem z globalnego rejestru
    // (`Symbol.for("gaxios-gaxios-error")`, wartość: wersja paczki). Komunikat
    // celowo bez żadnego z rozpoznawanych początków: rozstrzyga tylko symbol.
    const gaxiosError = Object.assign(
      new Error("Unsuccessful response status code. Request failed with status code 403"),
      { [Symbol.for("gaxios-gaxios-error")]: "7.1.4" },
    );
    gaxiosError.name = "GaxiosError";
    getClientSpy.mockRejectedValue(gaxiosError);

    const error = await callModelError();
    const response = aiErrorResponse(error);
    const { text, json } = await bodyOf(response);

    expect(calls).toHaveLength(0);
    expect(response.status).toBe(503);
    expect(json).toEqual({ error: AI_ERROR_MESSAGES.AI_UNAVAILABLE, code: "AI_UNAVAILABLE" });
    expect(text).not.toContain("status code");
    expectSafeLog(["Unsuccessful", "status code"]);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({ errorName: "GaxiosError" });
  });

  it("błąd sieci → 502 AI_PROVIDER_ERROR (nie „niedostępny”)", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("fetch failed"));

    const response = aiErrorResponse(await callModelError());

    expect(response.status).toBe(502);
    expect((await bodyOf(response)).json.code).toBe("AI_PROVIDER_ERROR");
  });

  it("RetryError po ponowieniach oceniany po ostatnim błędzie (429 → AI_PROVIDER_BUSY)", async () => {
    const last = new APICallError({
      message: "Quota exceeded",
      url: EXPECTED_URL,
      requestBodyValues: {},
      statusCode: 429,
      isRetryable: true,
    });
    const error = new RetryError({
      message: "Failed after 3 attempts",
      reason: "maxRetriesExceeded",
      errors: [new Error("pierwszy"), last],
    });

    const response = aiErrorResponse(error);

    expect(response.status).toBe(503);
    expect((await bodyOf(response)).json.code).toBe("AI_PROVIDER_BUSY");
  });

  it("AIUnavailableError z getChatModel → 503 AI_UNAVAILABLE, powód w logu", async () => {
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "");

    let error: unknown;
    try {
      getChatModel();
    } catch (e) {
      error = e;
    }
    const response = aiErrorResponse(error);

    expect(response.status).toBe(503);
    expect((await bodyOf(response)).json.code).toBe("AI_UNAVAILABLE");
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({ reason: "missing_project" });
  });
});

const LOG_FIELDS = [
  "code",
  "errorName",
  "feature",
  "providerErrorStatus",
  "providerStatus",
  "reason",
  "salonId",
];

/** Błąd każdej klasy z tabeli tekstów (przez prawdziwe wywołanie, gdzie się da). */
const ERROR_CASES: Array<[keyof typeof AI_ERROR_MESSAGES, () => Promise<unknown>]> = [
  ["AI_UNAVAILABLE", async () => new AIUnavailableError("missing_project")],
  [
    "AI_PROVIDER_BUSY",
    async () => {
      nextResponse = () => googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for test-project");
      return callModelError();
    },
  ],
  [
    "AI_PROVIDER_ERROR",
    async () => {
      nextResponse = () => googleError(500, "INTERNAL", "Internal error encountered.");
      return callModelError();
    },
  ],
  ["AI_RESPONSE_BLOCKED", async () => new AIResponseBlockedError()],
  ["AI_BUDGET_EXCEEDED", async () => new AIDailyLimitError()],
];

describe("aiErrorMessage — tekst dla błędu w trakcie strumienia", () => {
  it.each(ERROR_CASES)("%s → tekst z AI_ERROR_MESSAGES, bez tekstu wyjątku", async (code, makeError) => {
    const error = await makeError();

    const message = aiErrorMessage(error, { feature: "business_chat", salonId: "salon-1" });

    expect(message).toBe(AI_ERROR_MESSAGES[code]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0]![0]).toBe("[AI] Model call failed");
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({ code, salonId: "salon-1" });
  });

  it.each(ERROR_CASES)("%s → ten sam log co aiErrorResponse", async (_code, makeError) => {
    const error = await makeError();

    aiErrorMessage(error, { feature: "f", salonId: "s" });
    aiErrorResponse(error, { feature: "f", salonId: "s" });

    const [first, second] = vi.mocked(logger.warn).mock.calls;
    expect(first).toEqual(second);
  });
});

describe("log błędu — dokładny zestaw pól", () => {
  it.each(ERROR_CASES)("%s: aiErrorResponse i aiErrorMessage logują tylko 7 pól", async (_code, makeError) => {
    const error = await makeError();

    aiErrorResponse(error, { feature: "business_chat", salonId: "salon-1" });
    aiErrorMessage(error);

    expect(logger.warn).toHaveBeenCalledTimes(2);
    for (const [, args] of vi.mocked(logger.warn).mock.calls) {
      expect(Object.keys(args as object).sort()).toEqual(LOG_FIELDS);
    }
  });
});

describe("powód zakończenia", () => {
  it("filtr treści (finishReason content-filter, bez wyjątku) → 422 AI_RESPONSE_BLOCKED", async () => {
    nextResponse = () => okResponse("SAFETY");

    const result = await callModel();
    expect(result.finishReason).toBe("content-filter");

    let error: unknown;
    try {
      assertUsableFinish(result.finishReason);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AIResponseBlockedError);
    const response = aiErrorResponse(error);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: AI_ERROR_MESSAGES.AI_RESPONSE_BLOCKED,
      code: "AI_RESPONSE_BLOCKED",
    });
  });

  it("ucięcie przez limit długości: błąd tylko, gdy trasa oczekuje JSON (→ 502)", async () => {
    nextResponse = () => okResponse("MAX_TOKENS");

    const result = await callModel();
    expect(result.finishReason).toBe("length");

    expect(() => assertUsableFinish(result.finishReason)).not.toThrow();
    let error: unknown;
    try {
      assertUsableFinish(result.finishReason, { expectJson: true });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AIResponseTruncatedError);
    expect(aiErrorResponse(error).status).toBe(502);
  });

  it("zwykłe zakończenie nie rzuca", () => {
    expect(() => assertUsableFinish("stop", { expectJson: true })).not.toThrow();
  });
});

describe("strażnik statyczny: jedno miejsce wyboru modelu", () => {
  const ROOT = process.cwd();
  const MODEL_FILE = "src/lib/ai/model.ts";

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return walk(full);
      return /\.(m|c)?[jt]sx?$/.test(name) ? [full] : [];
    });
  }

  const FILES = walk(join(ROOT, "src")).map((file) => ({
    path: relative(ROOT, file).split(sep).join("/"),
    text: readFileSync(file, "utf8"),
  }));

  it("kontrola: skaner widzi pliki i model.ts", () => {
    expect(FILES.length).toBeGreaterThan(100);
    expect(FILES.some((f) => f.path === MODEL_FILE)).toBe(true);
  });

  it("tylko model.ts importuje @ai-sdk/google-vertex", () => {
    const importers = FILES.filter((f) => /["'`]@ai-sdk\/google-vertex["'`/]/.test(f.text)).map(
      (f) => f.path,
    );
    expect(importers).toEqual([MODEL_FILE]);
  });

  it("identyfikator modelu to wersja stabilna, nie podgląd (cennik i limity podglądu są inne)", () => {
    expect(CHAT_MODEL_ID).not.toMatch(/-preview$/);
    expect(CHAT_MODEL_ID.toLowerCase()).not.toContain("preview");
    expect(CHAT_MODEL_ID).toBe("gemini-3.8-flash");
  });

  it("identyfikator modelu tylko w model.ts", () => {
    const hits = FILES.filter((f) => f.text.includes(CHAT_MODEL_ID)).map((f) => f.path);
    expect(hits).toEqual([MODEL_FILE]);
  });

  it("żaden plik nie ma lokalizacji global ani hosta Vertex spoza eu", () => {
    const global = FILES.filter((f) => f.text.includes("locations/global")).map((f) => f.path);
    expect(global).toEqual([]);
    const otherHosts = FILES.flatMap((f) =>
      [...f.text.matchAll(/[a-z0-9.-]{0,40}aiplatform[a-z0-9.-]{0,40}/g)]
        .map((m) => m[0])
        .filter((host) => host !== "aiplatform.eu.rep.googleapis.com")
        .map((host) => `${f.path}: ${host}`),
    );
    expect(otherHosts).toEqual([]);
  });

  /**
   * Usuwa tylko komentarze zaczynające się na początku linii (`/** … *\/`,
   * `// …`). Komentarz za kodem zostaje, więc `//` albo `/*` w napisie nie ukryje
   * reszty linii ani kolejnych linii.
   */
  function withoutWholeLineComments(text: string): string {
    return text.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "").replace(/^[ \t]*\/\/[^\n]*/gm, "");
  }

  it("model.ts nie ustawia temperature, topP ani thinkingBudget (kod bez komentarzy)", () => {
    expect(withoutWholeLineComments(`const s = "a//b"; temperature: 1`)).toContain("temperature");
    expect(withoutWholeLineComments(`const t = "image/*";\ntopP: 1\n// */`)).toContain("topP");
    expect(withoutWholeLineComments(`  /** temperature */\n  // topP\nx`)).toBe("\n\nx");
    const code = withoutWholeLineComments(FILES.find((f) => f.path === MODEL_FILE)!.text);
    expect(code).not.toMatch(/\b(temperature|topP|thinkingBudget)\b/);
    expect(code).not.toContain("credentials:");
    expect(code).not.toContain("keyFile");
  });
});

describe("strażnik dróg do modelu (src/, z model.ts włącznie)", () => {
  const ROOT = process.cwd();

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return walk(full);
      return /\.(m|c)?[jt]sx?$/.test(name) ? [full] : [];
    });
  }

  /**
   * Surowy tekst plików, z komentarzami: usuwanie komentarzy wyrażeniem
   * regularnym myli `//` i `/*` w napisach z komentarzem i ukrywa prawdziwy kod.
   */
  const FILES = walk(join(ROOT, "src")).map((file) => ({
    path: relative(ROOT, file).split(sep).join("/"),
    code: readFileSync(file, "utf8"),
  }));

  /** Paczki z innymi drogami do modelu niż `getChatModel()` w lokalizacji `eu`. */
  const FORBIDDEN_PACKAGES = [
    "@ai-sdk/anthropic",
    "@ai-sdk/google",
    "@ai-sdk/gateway",
    "@ai-sdk/openai-compatible",
  ];

  /**
   * Import (statyczny, dynamiczny, `require`, re-eksport) podścieżki SDK Vertex
   * (`/anthropic`, `/edge`, `/maas`, …) albo zakazanej paczki z dowolną podścieżką.
   * `@ai-sdk/google` nie łapie `@ai-sdk/google-vertex` (po nazwie musi być
   * cudzysłów albo `/`).
   */
  const FORBIDDEN_IMPORT = new RegExp(
    String.raw`["'\x60](@ai-sdk/google-vertex/[^"'\x60]*|(` +
      FORBIDDEN_PACKAGES.map((p) => p.replace("/", "\\/")).join("|") +
      String.raw`)(/[^"'\x60]*)?)["'\x60]`,
  );

  const MODEL_FUNCTIONS = /\b(generateText|streamText|generateObject|streamObject)\s*(<[^(]*>)?\s*\(/g;

  /** Tekst argumentów wywołania od `(` do pasującego `)` (bez analizy napisów). */
  function callArguments(code: string, openParen: number): string {
    let depth = 0;
    for (let i = openParen; i < code.length; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") {
        depth--;
        if (depth === 0) return code.slice(openParen, i + 1);
      }
    }
    return code.slice(openParen);
  }

  /**
   * Import funkcji modelu pod inną nazwą: wywołanie aliasu omija
   * `MODEL_FUNCTIONS`, więc alias jest zakazany.
   */
  const ALIASED_MODEL_FUNCTION = /\b(generateText|streamText|generateObject|streamObject)\s+as\s/g;

  /**
   * Napis w formacie bramki dostawców (`"<dostawca>/<model>"`) w dowolnym miejscu
   * kodu: łapie model podany napisem przez stałą, zmienną albo alias funkcji.
   * Typy MIME (`image/…`) nie pasują, bo `image` nie jest nazwą dostawcy.
   */
  const PROVIDER_MODEL_STRING =
    /["'`](google|anthropic|openai|xai|meta|mistral)\/[a-z0-9.-]+["'`]/g;

  /**
   * Znane wystąpienia. Lista jest dokładna i obecnie pusta: każde nowe
   * wystąpienie daje czerwony test, a wyjątek dopisuje się świadomie.
   */
  const PROVIDER_MODEL_STRING_EXCEPTIONS: string[] = [];

  function providerModelStrings(path: string, code: string): string[] {
    return [...code.matchAll(PROVIDER_MODEL_STRING)].map((m) => `${path}: ${m[0]}`);
  }

  /** Wywołania funkcji modelu, w których `model:` dostaje literał napisu. */
  function stringModelCalls(path: string, code: string): string[] {
    return [...code.matchAll(MODEL_FUNCTIONS)].flatMap((match) => {
      const openParen = match.index + match[0].length - 1;
      const args = callArguments(code, openParen);
      return /\bmodel\s*:\s*["'`]/.test(args) ? [`${path}: ${match[1]}`] : [];
    });
  }

  it("kontrola: skaner widzi pliki, wywołania modelu i wzorce działają", () => {
    expect(FILES.length).toBeGreaterThan(100);
    expect(FILES.some((f) => f.path === "src/lib/ai/model.ts")).toBe(true);
    const chat = FILES.find((f) => f.path === "src/lib/ai/business/chat.ts");
    expect(stringModelCalls("x", chat!.code.replace(/streamText\(\{\s*model,/, `streamText({ model: "probe",`))).toHaveLength(1);
    // Próbki: każdy wzorzec łapie to, co ma łapać, i przepuszcza dozwolone.
    expect(FORBIDDEN_IMPORT.test(`import { x } from "@ai-sdk/google-vertex/anthropic";`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`await import('@ai-sdk/google-vertex/edge')`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`require("@ai-sdk/gateway")`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`from "@ai-sdk/google"`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`from "@ai-sdk/google/internal"`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`from "@ai-sdk/openai-compatible"`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`from "@ai-sdk/anthropic"`)).toBe(true);
    expect(FORBIDDEN_IMPORT.test(`from "@ai-sdk/google-vertex"`)).toBe(false);
    expect(FORBIDDEN_IMPORT.test(`from "@ai-sdk/react"`)).toBe(false);
    expect(stringModelCalls("x", `streamText({ system: "a", model: "google/gemini" })`)).toHaveLength(1);
    expect(stringModelCalls("x", `generateText<T>({ model: \`x\`, prompt })`)).toHaveLength(1);
    expect(stringModelCalls("x", `generateObject({ model, schema: z.object({ a: f("b") }) })`)).toHaveLength(0);
    expect(providerModelStrings("x", `const M = "anthropic/claude-sonnet-4";`)).toHaveLength(1);
    expect(providerModelStrings("x", `st({ model: 'openai/gpt-5' })`)).toHaveLength(1);
    expect(providerModelStrings("x", "const m = `google/gemini-3.8-flash`;")).toHaveLength(1);
    expect(providerModelStrings("x", `accept: "image/*", type: "image/png", url: "/google/x"`)).toHaveLength(0);
    expect(`import { streamText as st } from "ai";`.match(ALIASED_MODEL_FUNCTION)).toHaveLength(1);
    expect(`import { streamText, type generateText } from "ai";`.match(ALIASED_MODEL_FUNCTION)).toBeNull();
  });

  it("(a) brak importu podścieżek @ai-sdk/google-vertex/ i paczek innych dostawców", () => {
    const hits = FILES.filter((f) => FORBIDDEN_IMPORT.test(f.code)).map((f) => f.path);
    expect(hits).toEqual([]);
  });

  it("(b) model nie jest napisem w generateText / streamText / generateObject / streamObject", () => {
    const hits = FILES.flatMap((f) => stringModelCalls(f.path, f.code));
    expect(hits).toEqual([]);
  });

  it("(b) funkcje modelu nie są importowane pod inną nazwą", () => {
    const hits = FILES.filter((f) => f.code.match(ALIASED_MODEL_FUNCTION)).map((f) => f.path);
    expect(hits).toEqual([]);
  });

  it("(b) brak napisu „<dostawca>/<model>” w src/ poza jawną listą wyjątków", () => {
    const hits = FILES.flatMap((f) => providerModelStrings(f.path, f.code)).sort();
    expect(hits).toEqual([...PROVIDER_MODEL_STRING_EXCEPTIONS].sort());
  });

  it("(c) zakazane paczki nie są bezpośrednią zależnością w package.json", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Record<
      string,
      Record<string, string> | undefined
    >;
    const direct = [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ].flatMap((field) => Object.keys(pkg[field] ?? {}));
    expect(direct.length).toBeGreaterThan(10);
    expect(direct.filter((name) => FORBIDDEN_PACKAGES.includes(name))).toEqual([]);
  });
});
