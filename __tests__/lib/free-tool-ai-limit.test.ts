// @vitest-environment node
/**
 * Limity narzędzia z AI bez konta (src/lib/free-tools/ai-limit.ts), decyzja W18:
 * 3 zapytania na adres IP na 24 h, 100 na dobę łącznie, fail-closed.
 *
 * Upstash zastąpiony atrapą `fetch` z licznikiem w Map (INCR, GET, PEXPIRE NX, PTTL),
 * więc test przechodzi tę samą drogę co produkcja.
 *
 * Mutacje kontrolne: `count > dailyLimit` → `>=` (czerwony „100. przechodzi”);
 * bez `failClosed` w limiterach (czerwone testy 503); usunięta odmowa dla
 * „unknown” (czerwony test unknown); `<` → `<=` w warunku 10% (czerwony
 * test granicy 200/2000); kolejność liczników odwrócona (czerwony test
 * „odmowa adresu nie zużywa puli dziennej”); bez podglądu puli przed
 * licznikiem adresu (czerwony „wyczerpana pula nie zużywa limitu adresu”).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkFreeToolAILimit,
  FREE_TOOL_AI_DAILY_LIMIT_DEFAULT,
  FREE_TOOL_AI_LIMIT_MESSAGES,
  FREE_TOOL_AI_PER_IP_LIMIT,
  freeToolAILimitResponse,
  getFreeToolAIDailyLimit,
  isFreeToolAILimitWithinGlobalShare,
  resetFreeToolAILimit,
} from "@/lib/free-tools/ai-limit";
import { logger } from "@/lib/logger";

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const UPSTASH_URL = "https://test-redis.upstash.io";
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Atrapa Upstash REST /pipeline: stan liczników między wywołaniami. */
function fakeUpstash() {
  const counters = new Map<string, number>();
  const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
    const commands = JSON.parse(init.body) as string[][];
    const results = commands.map(([cmd, key]) => {
      if (cmd === "INCR") {
        const next = (counters.get(key!) ?? 0) + 1;
        counters.set(key!, next);
        return { result: next };
      }
      if (cmd === "GET") return { result: counters.has(key!) ? String(counters.get(key!)) : null };
      if (cmd === "PEXPIRE") return { result: 1 };
      if (cmd === "PTTL") return { result: counters.has(key!) ? WINDOW_MS - 1000 : -2 };
      return { error: "ERR unknown command" };
    });
    return { ok: true, status: 200, json: async () => results };
  });
  return { counters, fetchMock };
}

function requestFrom(ip?: string): Request {
  const headers = new Headers();
  if (ip) headers.set("x-forwarded-for", ip);
  return new Request("http://localhost/api/narzedzia/opis-profilu", { method: "POST", headers });
}

let upstash: ReturnType<typeof fakeUpstash>;

beforeEach(() => {
  resetFreeToolAILimit();
  vi.mocked(logger.warn).mockClear();
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("TRUSTED_PROXIES", "");
  vi.stubEnv("FREE_TOOL_AI_DAILY_LIMIT", "");
  vi.stubEnv("AI_GLOBAL_DAILY_REQUEST_LIMIT", "");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", UPSTASH_URL);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
  upstash = fakeUpstash();
  vi.stubGlobal("fetch", upstash.fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("limit na adres IP", () => {
  it("3 zapytania z jednego adresu przechodzą, 4. dostaje 429", async () => {
    expect(FREE_TOOL_AI_PER_IP_LIMIT).toBe(3);
    for (let i = 0; i < 3; i++) {
      expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toEqual({ allowed: true });
    }
    const fourth = await checkFreeToolAILimit(requestFrom("203.0.113.5"));
    expect(fourth).toMatchObject({ allowed: false, status: 429, reason: "ip_limit" });
  });

  it("inny adres ma własny limit", async () => {
    for (let i = 0; i < 3; i++) await checkFreeToolAILimit(requestFrom("203.0.113.5"));
    expect(await checkFreeToolAILimit(requestFrom("198.51.100.7"))).toEqual({ allowed: true });
  });

  it("IPv6 z tej samej sieci /64 dzieli limit", async () => {
    for (let i = 0; i < 3; i++) {
      await checkFreeToolAILimit(requestFrom(`2001:db8:1:2::${i + 1}`));
    }
    const rotated = await checkFreeToolAILimit(requestFrom("2001:db8:1:2:ffff::9"));
    expect(rotated).toMatchObject({ allowed: false, reason: "ip_limit" });
  });

  it("odmowa adresu nie zużywa puli dziennej", async () => {
    for (let i = 0; i < 5; i++) await checkFreeToolAILimit(requestFrom("203.0.113.5"));
    expect(upstash.counters.get("rl:free-ai-day:all")).toBe(3);
  });

  it("adres tylko w kluczu kubełka adresu; w logu odmowy bez adresu", async () => {
    for (let i = 0; i < 4; i++) await checkFreeToolAILimit(requestFrom("203.0.113.5"));
    expect([...upstash.counters.keys()].sort()).toEqual(["rl:free-ai-day:all", "rl:free-ai-ip:203.0.113.5"]);
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    expect(logged).not.toContain("203.0.113.5");
    expect(logged).toContain("ip_limit");
  });
});

describe("limit dzienny narzędzia", () => {
  it("domyślnie 100: 100. zapytanie dnia przechodzi, 101. dostaje 429", async () => {
    expect(FREE_TOOL_AI_DAILY_LIMIT_DEFAULT).toBe(100);
    upstash.counters.set("rl:free-ai-day:all", 99);
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toEqual({ allowed: true });
    const over = await checkFreeToolAILimit(requestFrom("198.51.100.7"));
    expect(over).toMatchObject({ allowed: false, status: 429, reason: "daily_limit" });
  });

  it("101 zapytań ze 101 adresów: ostatnie odrzucone", async () => {
    const results = [];
    for (let i = 0; i < 101; i++) {
      results.push(await checkFreeToolAILimit(requestFrom(`203.0.113.${i + 1}`)));
    }
    expect(results.slice(0, 100).every((r) => r.allowed)).toBe(true);
    expect(results[100]).toMatchObject({ allowed: false, reason: "daily_limit" });
  });

  it("wyczerpana pula nie zużywa limitu adresu (odmowa przed licznikiem adresu)", async () => {
    upstash.counters.set("rl:free-ai-day:all", 100);
    for (let i = 0; i < 5; i++) {
      expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toMatchObject({
        allowed: false,
        status: 429,
        reason: "daily_limit",
      });
    }
    expect(upstash.counters.has("rl:free-ai-ip:203.0.113.5")).toBe(false);
    expect(upstash.counters.get("rl:free-ai-day:all")).toBe(100);
    // Po odnowieniu puli adres ma nadal wszystkie 3 próby.
    upstash.counters.delete("rl:free-ai-day:all");
    for (let i = 0; i < 3; i++) {
      expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toEqual({ allowed: true });
    }
  });

  it("podgląd puli nie zalicza zapytania: 99 w puli → zapytanie przechodzi i liczy się raz", async () => {
    upstash.counters.set("rl:free-ai-day:all", 99);
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toEqual({ allowed: true });
    expect(upstash.counters.get("rl:free-ai-day:all")).toBe(100);
  });

  it("wartość ze zmiennej FREE_TOOL_AI_DAILY_LIMIT", async () => {
    vi.stubEnv("FREE_TOOL_AI_DAILY_LIMIT", "2");
    await checkFreeToolAILimit(requestFrom("203.0.113.1"));
    await checkFreeToolAILimit(requestFrom("203.0.113.2"));
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.3"))).toMatchObject({ reason: "daily_limit" });
  });

  it.each(["", "  ", "0", "-5", "1.5", "abc", "1e3", "99999999999999999999"])(
    "zła wartość %j → domyślna 100",
    (raw) => {
      vi.stubEnv("FREE_TOOL_AI_DAILY_LIMIT", raw);
      expect(getFreeToolAIDailyLimit()).toBe(100);
    },
  );
});

describe("warunek: limit narzędzia < 10% globalnego sufitu AI", () => {
  it("granica liczona ściśle", () => {
    expect(isFreeToolAILimitWithinGlobalShare(100, 2000)).toBe(true);
    expect(isFreeToolAILimitWithinGlobalShare(199, 2000)).toBe(true);
    expect(isFreeToolAILimitWithinGlobalShare(200, 2000)).toBe(false);
    expect(isFreeToolAILimitWithinGlobalShare(100, 1000)).toBe(false);
  });

  it("domyślne wartości (100 z 2000) spełniają warunek", () => {
    expect(isFreeToolAILimitWithinGlobalShare()).toBe(true);
  });

  it("limit narzędzia za duży → 503 dla każdego zapytania, bez zużycia liczników", async () => {
    vi.stubEnv("FREE_TOOL_AI_DAILY_LIMIT", "200");
    const result = await checkFreeToolAILimit(requestFrom("203.0.113.5"));
    expect(result).toEqual({ allowed: false, status: 503, reason: "over_global_share" });
    expect(upstash.fetchMock).not.toHaveBeenCalled();
  });

  it("obniżony sufit globalny też zamyka narzędzie", async () => {
    vi.stubEnv("AI_GLOBAL_DAILY_REQUEST_LIMIT", "1000");
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toMatchObject({
      status: 503,
      reason: "over_global_share",
    });
  });
});

describe("adres nieustalony", () => {
  it("brak adresu („unknown”) → odmowa 503 bez liczenia", async () => {
    const result = await checkFreeToolAILimit(requestFrom());
    expect(result).toEqual({ allowed: false, status: 503, reason: "unknown_ip" });
    expect(upstash.fetchMock).not.toHaveBeenCalled();
  });

  it("niepoprawny wpis X-Forwarded-For → odmowa", async () => {
    expect(await checkFreeToolAILimit(requestFrom("not-an-ip"))).toMatchObject({ reason: "unknown_ip" });
  });
});

describe("fail-closed: Upstash niedostępny", () => {
  it("bez konfiguracji Upstash → 503, bez licznika w pamięci", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    for (let i = 0; i < 5; i++) {
      expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toEqual({
        allowed: false,
        status: 503,
        reason: "limiter_unavailable",
      });
    }
  });

  it("błąd sieci Upstash → 503", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toMatchObject({
      status: 503,
      reason: "limiter_unavailable",
    });
  });

  it("Upstash odpowiada 500 → 503", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => [] }));
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toMatchObject({ status: 503 });
  });

  it("licznik adresu działa, dzienny zawodzi → 503 (nie przepuszcza)", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        calls += 1;
        // 1. podgląd puli, 2. licznik adresu; 3. licznik dzienny zawodzi.
        if (calls <= 2) return upstash.fetchMock(url, init);
        throw new Error("network down");
      }),
    );
    expect(await checkFreeToolAILimit(requestFrom("203.0.113.5"))).toMatchObject({
      status: 503,
      reason: "limiter_unavailable",
    });
  });
});

describe("freeToolAILimitResponse: odpowiedzi po polsku", () => {
  it("429 adresu: polski tekst i Retry-After w sekundach", async () => {
    const res = freeToolAILimitResponse({
      allowed: false,
      status: 429,
      reason: "ip_limit",
      retryAfterMs: 3_600_500,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3601");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      success: false,
      code: "RATE_LIMITED",
      error: FREE_TOOL_AI_LIMIT_MESSAGES.ip_limit,
    });
  });

  it("429 dzienny: własny tekst; Retry-After co najmniej 1", async () => {
    const res = freeToolAILimitResponse({ allowed: false, status: 429, reason: "daily_limit", retryAfterMs: 0 });
    expect(res.headers.get("Retry-After")).toBe("1");
    expect((await res.json()).error).toBe(FREE_TOOL_AI_LIMIT_MESSAGES.daily_limit);
  });

  it.each(["unknown_ip", "over_global_share", "limiter_unavailable"] as const)(
    "503 (%s): jeden tekst, bez szczegółów konfiguracji i bez Retry-After",
    async (reason) => {
      const res = freeToolAILimitResponse({ allowed: false, status: 503, reason });
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBeNull();
      const body = await res.json();
      expect(body).toEqual({ success: false, code: "AI_UNAVAILABLE", error: FREE_TOOL_AI_LIMIT_MESSAGES.unavailable });
      expect(body.error).not.toMatch(/upstash|redis|adres/i);
    },
  );

  it("odpowiedź z prawdziwej odmowy: 4. zapytanie z adresu → 429 z Retry-After", async () => {
    let last;
    for (let i = 0; i < 4; i++) last = await checkFreeToolAILimit(requestFrom("203.0.113.5"));
    expect(last!.allowed).toBe(false);
    if (last!.allowed) return;
    const res = freeToolAILimitResponse(last!);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});
