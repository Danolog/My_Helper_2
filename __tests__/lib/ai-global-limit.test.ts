// @vitest-environment node
/**
 * Globalny dzienny sufit wywołań modelu AI (wszystkie salony razem).
 *
 * Licznik idzie przez `createRateLimit(...).checkAsync()`: z Upstash, gdy jest
 * skonfigurowany, inaczej w pamięci instancji. Wywołanie modelu przez
 * `getChatModel()` sprawdza `__tests__/lib/ai-model.test.ts` („sufit dzienny”).
 *
 * Mutacje kontrolne: `count <= limit` → `count < limit` (czerwony test „do
 * limitu”); domyślna zamiast zmiennej (czerwony test wartości z env); klucz
 * z salonem (czerwony test klucza Upstash); bez logu przy odmowie (czerwony
 * test logu).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_GLOBAL_DAILY_REQUEST_LIMIT_DEFAULT,
  checkAIGlobalDailyLimit,
  getAIGlobalDailyRequestLimit,
  resetAIGlobalDailyLimit,
} from "@/lib/ai/global-limit";
import { logger } from "@/lib/logger";

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const ENV = "AI_GLOBAL_DAILY_REQUEST_LIMIT";

beforeEach(() => {
  resetAIGlobalDailyLimit();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  vi.mocked(logger.warn).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getAIGlobalDailyRequestLimit — wartość ze zmiennej", () => {
  it("domyślnie 2000", () => {
    vi.stubEnv(ENV, undefined);
    expect(AI_GLOBAL_DAILY_REQUEST_LIMIT_DEFAULT).toBe(2000);
    expect(getAIGlobalDailyRequestLimit()).toBe(2000);
  });

  it("liczba całkowita > 0 ze zmiennej", () => {
    vi.stubEnv(ENV, "500");
    expect(getAIGlobalDailyRequestLimit()).toBe(500);
    vi.stubEnv(ENV, " 7 ");
    expect(getAIGlobalDailyRequestLimit()).toBe(7);
  });

  it.each(["", "   ", "0", "-5", "1.5", "abc", "12abc", "1e3", "Infinity", "NaN", "99999999999999999999"])(
    "zła wartość %j → domyślna",
    (raw) => {
      vi.stubEnv(ENV, raw);
      expect(getAIGlobalDailyRequestLimit()).toBe(AI_GLOBAL_DAILY_REQUEST_LIMIT_DEFAULT);
    },
  );
});

describe("checkAIGlobalDailyLimit — licznik w pamięci (bez Upstash)", () => {
  it("przepuszcza do limitu włącznie, odmawia powyżej", async () => {
    vi.stubEnv(ENV, "3");

    const results = [];
    for (let i = 0; i < 5; i++) results.push((await checkAIGlobalDailyLimit()).allowed);

    expect(results).toEqual([true, true, true, false, false]);
  });

  it("każda odmowa loguje ostrzeżenie [AI Budget] z samym limitem", async () => {
    vi.stubEnv(ENV, "1");

    await checkAIGlobalDailyLimit();
    expect(logger.warn).not.toHaveBeenCalled();

    await checkAIGlobalDailyLimit();
    await checkAIGlobalDailyLimit();

    expect(logger.warn).toHaveBeenCalledTimes(2);
    for (const [message, fields] of vi.mocked(logger.warn).mock.calls) {
      expect(message).toMatch(/^\[AI Budget\]/);
      expect(fields).toEqual({ limit: 1 });
    }
  });

  it("licznik jest jeden dla całej aplikacji (bez klucza wołającego)", async () => {
    vi.stubEnv(ENV, "2");

    expect((await checkAIGlobalDailyLimit()).allowed).toBe(true);
    expect((await checkAIGlobalDailyLimit()).allowed).toBe(true);
    expect((await checkAIGlobalDailyLimit()).allowed).toBe(false);
  });
});

describe("checkAIGlobalDailyLimit — Upstash", () => {
  const UPSTASH_URL = "https://test-redis.upstash.io";

  function stubUpstash(count: number) {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", UPSTASH_URL);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify([{ result: count }, { result: 1 }, { result: 3_600_000 }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("stały klucz globalny z dobowym oknem, bez danych osobowych", async () => {
    vi.stubEnv(ENV, "10");
    const fetchMock = stubUpstash(1);

    await checkAIGlobalDailyLimit();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${UPSTASH_URL}/pipeline`);
    expect(JSON.parse(String(init.body))).toEqual([
      ["INCR", "rl:ai-global-day:all"],
      ["PEXPIRE", "rl:ai-global-day:all", "86400000", "NX"],
      ["PTTL", "rl:ai-global-day:all"],
    ]);
  });

  it("licznik z Upstash równy limitowi → przepuszcza; powyżej → odmawia", async () => {
    vi.stubEnv(ENV, "10");

    stubUpstash(10);
    expect((await checkAIGlobalDailyLimit()).allowed).toBe(true);

    stubUpstash(11);
    expect((await checkAIGlobalDailyLimit()).allowed).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/^\[AI Budget\]/),
      { limit: 10 },
    );
  });
});
