/**
 * Zasada liczenia zużycia AI (counted-model-call.ts): każde wywołanie, na które
 * model odpowiedział, zużywa limit; bez zapisu tylko zamknięta lista błędów
 * „model nie odpowiedział” (`isNoModelResponseError`). Reszta się liczy
 * (fail-closed).
 *
 * Mutacje kontrolne: `isNoModelResponseError` zwracające `true` dla każdego
 * `APICallError` → czerwone „400 dostawcy się liczy”; zapis tylko po sukcesie
 * → czerwone „wyjątek z assertUsableFinish → jeden zapis”.
 */
import { APICallError, RetryError } from "ai";
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({ trackAIUsage: vi.fn() }));

vi.mock("@/lib/ai/helpers", () => ({
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
}));

import { isNoModelResponseError, withCountedModelCall } from "@/lib/ai/counted-model-call";
import {
  AIDailyLimitError,
  AIResponseBlockedError,
  AIResponseTruncatedError,
  AIUnavailableError,
  assertUsableFinish,
} from "@/lib/ai/model";

const SALON = "salon-1";
const FEATURE = "search";

function apiError(statusCode: number | undefined, cause?: unknown): APICallError {
  return new APICallError({
    message: "błąd dostawcy",
    url: "https://example.invalid/model",
    requestBodyValues: {},
    ...(statusCode === undefined ? {} : { statusCode }),
    ...(cause === undefined ? {} : { cause }),
    isRetryable: false,
  });
}

/** Błąd gniazda z kodem, jak `cause` z undici / Node. */
function socketError(code: string): Error {
  return Object.assign(new Error("socket"), { code });
}

/** Błąd sieci tak, jak SDK go opakowuje: `APICallError` bez statusu z przyczyną. */
const networkError = (code = "ECONNRESET") => apiError(undefined, socketError(code));

function retryError(lastError: unknown): RetryError {
  return new RetryError({
    message: "Failed after 3 attempts",
    reason: "maxRetriesExceeded",
    errors: [apiError(503), lastError],
  });
}

/** Wyjątek, który rzuca `assertUsableFinish` dla podanego powodu zakończenia. */
function finishError(...args: Parameters<typeof assertUsableFinish>): unknown {
  try {
    assertUsableFinish(...args);
  } catch (error) {
    return error;
  }
  throw new Error("assertUsableFinish nie rzucił");
}

describe("isNoModelResponseError — zamknięta lista „model nie odpowiedział”", () => {
  it.each([
    ["APICallError 500", () => apiError(500)],
    ["APICallError 502", () => apiError(502)],
    ["APICallError 503", () => apiError(503)],
    ["APICallError 504", () => apiError(504)],
    ["APICallError 599", () => apiError(599)],
    ["APICallError 429", () => apiError(429)],
    ["APICallError bez statusu, przyczyna ECONNRESET", () => networkError("ECONNRESET")],
    ["APICallError bez statusu, przyczyna ECONNREFUSED", () => networkError("ECONNREFUSED")],
    ["APICallError bez statusu, przyczyna EPIPE", () => networkError("EPIPE")],
    ["APICallError bez statusu, przyczyna ETIMEDOUT", () => networkError("ETIMEDOUT")],
    ["APICallError bez statusu, przyczyna ENOTFOUND", () => networkError("ENOTFOUND")],
    ["APICallError bez statusu, przyczyna EAI_AGAIN", () => networkError("EAI_AGAIN")],
    ["APICallError bez statusu, przyczyna UND_ERR_SOCKET", () => networkError("UND_ERR_SOCKET")],
    ["APICallError bez statusu, przyczyna TypeError fetch failed", () => apiError(undefined, new TypeError("fetch failed"))],
    [
      "APICallError bez statusu, kod głębiej w łańcuchu cause",
      () => apiError(undefined, new TypeError("x", { cause: socketError("UND_ERR_CONNECT_TIMEOUT") })),
    ],
    ["RetryError, ostatni błąd 503", () => retryError(apiError(503))],
    ["RetryError, ostatni błąd 429", () => retryError(apiError(429))],
    ["RetryError, ostatni błąd sieci (bez statusu)", () => retryError(networkError())],
    // Próba po 503 zatrzymana przez middleware sufitu, zanim zapytanie wyszło.
    ["RetryError, ostatni błąd to odmowa sufitu dziennego", () => retryError(new AIDailyLimitError())],
    ["AbortError (DOMException)", () => new DOMException("aborted", "AbortError")],
    ["TimeoutError (DOMException)", () => new DOMException("timed out", "TimeoutError")],
    ["AbortError (Error z nazwą)", () => Object.assign(new Error("aborted"), { name: "AbortError" })],
    ["odmowa sufitu dziennego", () => new AIDailyLimitError()],
    ["brak konfiguracji z getChatModel()", () => new AIUnavailableError("missing_project")],
  ])("%s → true (bez zapisu)", (_label, make) => {
    expect(isNoModelResponseError(make())).toBe(true);
  });

  it.each([
    ["400 dostawcy", () => apiError(400)],
    ["401 dostawcy", () => apiError(401)],
    ["403 dostawcy", () => apiError(403)],
    ["404 dostawcy", () => apiError(404)],
    ["413 dostawcy", () => apiError(413)],
    ["status 600 poza zakresem 5xx", () => apiError(600)],
    ["filtr treści z assertUsableFinish", () => finishError("content-filter")],
    ["ucięcie JSON z assertUsableFinish", () => finishError("length", { expectJson: true })],
    ["AIResponseBlockedError", () => new AIResponseBlockedError()],
    ["AIResponseTruncatedError", () => new AIResponseTruncatedError()],
    ["SyntaxError (parser JSON)", () => new SyntaxError("Unexpected token")],
    ["zwykły Error", () => new Error("coś poszło nie tak")],
    ["TypeError (np. fetch failed poza SDK)", () => new TypeError("fetch failed")],
    // Brak statusu sam nie wystarcza: błąd sieci rozpoznajemy po typie i kodzie.
    ["APICallError bez statusu i bez przyczyny", () => apiError(undefined)],
    ["APICallError bez statusu, przyczyna zwykły Error", () => apiError(undefined, new Error("x"))],
    ["APICallError bez statusu, kod spoza listy", () => apiError(undefined, socketError("EACCES"))],
    ["zwykły Error z kodem sieci (poza APICallError)", () => socketError("ECONNRESET")],
    ["RetryError, ostatni błąd bez statusu i bez przyczyny", () => retryError(apiError(undefined))],
    // Decyduje tylko lastError: odmowa sufitu wcześniej w errors nie wystarcza.
    [
      "RetryError, odmowa sufitu nie jako ostatni błąd",
      () => new RetryError({ message: "x", reason: "maxRetriesExceeded", errors: [new AIDailyLimitError(), apiError(400)] }),
    ],
    ["RetryError, ostatni błąd 400", () => retryError(apiError(400))],
    ["RetryError, ostatni błąd zwykły Error", () => retryError(new Error("x"))],
    ["RetryError, ostatni błąd AbortError (poza listą dla RetryError)", () => retryError(new DOMException("a", "AbortError"))],
    ["RetryError, ostatni błąd to brak konfiguracji (poza listą dla RetryError)", () => retryError(new AIUnavailableError("missing_project"))],
    ["napis", () => "error"],
    ["null", () => null],
    ["undefined", () => undefined],
    ["obiekt z nazwą spoza listy", () => ({ name: "ResponseAborted" })],
  ])("%s → false (liczy się)", (_label, make) => {
    expect(isNoModelResponseError(make())).toBe(false);
  });

  it("kontrola: assertUsableFinish dla „stop” nie rzuca (test listy używa prawdziwych wyjątków)", () => {
    expect(() => assertUsableFinish("stop")).not.toThrow();
  });
});

describe("withCountedModelCall — jeden zapis na wywołanie modelu", () => {
  beforeEach(() => {
    m.trackAIUsage.mockReset();
    m.trackAIUsage.mockResolvedValue(undefined);
  });

  it("sukces → zwraca wynik, jeden zapis z outcome ok, w metadanych nic poza outcome", async () => {
    const call = vi.fn(async () => "tekst odpowiedzi z danymi Anny Kowalskiej");

    await expect(withCountedModelCall(SALON, FEATURE, call)).resolves.toBe(
      "tekst odpowiedzi z danymi Anny Kowalskiej",
    );

    expect(call).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, FEATURE, { outcome: "ok" });
    expect(JSON.stringify(m.trackAIUsage.mock.calls)).not.toContain("Kowalsk");
  });

  it("isUsable → false: wynik bez zmian, zapis z outcome unusable", async () => {
    const result = await withCountedModelCall(SALON, FEATURE, async () => null, {
      isUsable: (intent) => intent !== null,
    });

    expect(result).toBeNull();
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, FEATURE, { outcome: "unusable" });
  });

  it("isUsable → true: outcome ok", async () => {
    await withCountedModelCall(SALON, FEATURE, async () => "x", { isUsable: (t) => t.length > 0 });
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, FEATURE, { outcome: "ok" });
  });

  it("wyjątek z isUsable nie gubi zapisu: outcome unusable, wynik zwrócony", async () => {
    const result = await withCountedModelCall(SALON, FEATURE, async () => "x", {
      isUsable: () => {
        throw new Error("błąd sprawdzenia");
      },
    });

    expect(result).toBe("x");
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, FEATURE, { outcome: "unusable" });
  });

  it.each([
    ["filtr treści z assertUsableFinish", () => finishError("content-filter")],
    ["400 dostawcy", () => apiError(400)],
    ["SyntaxError", () => new SyntaxError("Unexpected token")],
    ["zwykły Error", () => new Error("x")],
  ])("wyjątek, który się liczy (%s) → jeden zapis unusable i ten sam wyjątek dalej", async (_label, make) => {
    const error = make();

    await expect(
      withCountedModelCall(SALON, FEATURE, async () => {
        throw error;
      }),
    ).rejects.toBe(error);

    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, FEATURE, { outcome: "unusable" });
  });

  it.each([
    ["503 dostawcy", () => apiError(503)],
    ["429 dostawcy", () => apiError(429)],
    ["limit czasu", () => new DOMException("timed out", "TimeoutError")],
    ["RetryError po 503", () => retryError(apiError(503))],
    ["RetryError: 503, potem odmowa sufitu dziennego", () => retryError(new AIDailyLimitError())],
    ["odmowa sufitu dziennego", () => new AIDailyLimitError()],
  ])("model nie odpowiedział (%s) → bez zapisu, ten sam wyjątek dalej", async (_label, make) => {
    const error = make();

    await expect(
      withCountedModelCall(SALON, FEATURE, async () => {
        throw error;
      }),
    ).rejects.toBe(error);

    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("zapis jest czekany przed powrotem (następne żądanie widzi wiersz)", async () => {
    let recorded = false;
    m.trackAIUsage.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      recorded = true;
      return "id";
    });

    await withCountedModelCall(SALON, FEATURE, async () => "x");

    expect(recorded).toBe(true);
  });
});
