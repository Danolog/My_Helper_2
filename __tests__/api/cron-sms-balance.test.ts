/**
 * Cron salda JustSend (/api/cron/sms-balance) i odczyt salda (`@/lib/sms-balance`).
 *
 * Strażniki:
 * - sekret crona: brak/zły → 401, dostawca niewołany;
 * - flaga SMS_PROVIDER_ENABLED != "1" albo brak JUSTSEND_APP_KEY → 200 bez
 *   wywołania dostawcy i bez logu błędu;
 * - saldo poniżej progu → logger.error ze stałym komunikatem, saldem i progiem;
 *   powyżej / równe progowi → bez logu błędu;
 * - błąd HTTP, sieć, przekroczony czas, odpowiedź bez salda → logger.error
 *   z osobnym stałym komunikatem, 502;
 * - klucz ani treść odpowiedzi dostawcy nie trafiają do logów ani odpowiedzi.
 * Zmockowane: baza (import `@/lib/sms`), sesja, fetch i logger.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/repository", () => ({ forSalon: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET, POST } from "@/app/api/cron/sms-balance/route";
import { logger } from "@/lib/logger";
import { JUSTSEND_TIMEOUT_MS } from "@/lib/sms";
import {
  DEFAULT_SMS_BALANCE_ALERT_THRESHOLD,
  JUSTSEND_ACCOUNT_SUMMARY_URL,
  SMS_BALANCE_CHECK_FAILED_LOG,
  SMS_BALANCE_LOW_LOG,
  readJustSendBalance,
  smsBalanceAlertThreshold,
} from "@/lib/sms-balance";
import { createMockRequest, parseResponse } from "./helpers";

const SECRET = "test-cron-secret";
const APP_KEY = "app-key-do-not-leak-7f3a";
const ACCOUNT_ID = 987654321;
const URL_ = "http://localhost/api/cron/sms-balance";
const mockFetch = vi.fn();

function cronRequest(method: "GET" | "POST" = "POST", secret: string | null = SECRET) {
  return createMockRequest(URL_, { method, headers: secret ? { authorization: `Bearer ${secret}` } : {} });
}

/** Odpowiedź podsumowania konta jak w dokumentacji (6.1). */
function summary(accountBalance: unknown, status = 200) {
  const body = {
    id: ACCOUNT_ID,
    accountBalance,
    promoPoints: 350,
    pricingConfigs: [{ bulkVariant: "PRO", priceInPoints: 9 }],
  };
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function httpError(status: number) {
  const body = { errorCode: "INVALID_APP_KEY", detail: `key ${APP_KEY} rejected` };
  return { ok: false, status, json: async () => body, text: async () => JSON.stringify(body) };
}

/** Wszystko, co trafiło do loggera i odpowiedzi. */
function everythingLogged(): string {
  return JSON.stringify(
    (["debug", "info", "warn", "error"] as const).flatMap((l) => vi.mocked(logger[l]).mock.calls)
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("JUSTSEND_APP_KEY", APP_KEY);
  vi.stubEnv("SMS_BALANCE_ALERT_THRESHOLD", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("/api/cron/sms-balance: bramki", () => {
  it.each([
    ["brak nagłówka", null],
    ["zły sekret", "wrong-secret"],
  ])("%s → 401, dostawca niewołany", async (_l, secret) => {
    const { status } = await parseResponse(await POST(cronRequest("POST", secret)));
    expect(status).toBe(401);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("CRON_SECRET nieustawiony → 500 (fail-closed), dostawca niewołany", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([["brak flagi", ""], ["inna wartość", "true"]])(
    "flaga SMS_PROVIDER_ENABLED wyłączona (%s) → 200 provider_disabled, bez dostawcy i bez błędu w logu",
    async (_l, flag) => {
      vi.stubEnv("SMS_PROVIDER_ENABLED", flag);
      const { status, body } = await parseResponse(await POST(cronRequest()));
      expect(status).toBe(200);
      expect(body).toEqual({ success: true, data: { checked: false, reason: "provider_disabled" } });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    }
  );

  it("brak JUSTSEND_APP_KEY → 200 no_app_key, bez dostawcy i bez błędu w logu", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { checked: false, reason: "no_app_key" } });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("/api/cron/sms-balance: saldo", () => {
  it("żądanie: GET podsumowania konta z nagłówkiem App-Key i sygnałem przerwania", async () => {
    mockFetch.mockResolvedValue(summary(20000));
    await POST(cronRequest());
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(JUSTSEND_ACCOUNT_SUMMARY_URL);
    expect(url).toBe("https://justsend.io/api/payment/account/summary");
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ "App-Key": APP_KEY });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("saldo powyżej progu → 200 low: false, bez logu błędu", async () => {
    mockFetch.mockResolvedValue(summary(20000));
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { checked: true, balance: 20000, threshold: DEFAULT_SMS_BALANCE_ALERT_THRESHOLD, low: false },
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("saldo równe progowi → nie jest niskie", async () => {
    mockFetch.mockResolvedValue(summary(DEFAULT_SMS_BALANCE_ALERT_THRESHOLD));
    const { body } = await parseResponse(await POST(cronRequest()));
    expect((body.data as { low: boolean }).low).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("saldo poniżej progu → logger.error ze stałym komunikatem, saldem i progiem; 200 low: true", async () => {
    mockFetch.mockResolvedValue(summary(246));
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { checked: true, balance: 246, threshold: DEFAULT_SMS_BALANCE_ALERT_THRESHOLD, low: true },
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(SMS_BALANCE_LOW_LOG, {
      balance: 246,
      threshold: DEFAULT_SMS_BALANCE_ALERT_THRESHOLD,
    });
    expect(SMS_BALANCE_LOW_LOG).toBe("SMS provider balance low");
  });

  it("saldo zero → niskie", async () => {
    mockFetch.mockResolvedValue(summary(0));
    const { body } = await parseResponse(await POST(cronRequest()));
    expect((body.data as { low: boolean }).low).toBe(true);
  });

  it("próg z SMS_BALANCE_ALERT_THRESHOLD", async () => {
    vi.stubEnv("SMS_BALANCE_ALERT_THRESHOLD", "300");
    mockFetch.mockResolvedValue(summary(246));
    const { body } = await parseResponse(await POST(cronRequest()));
    expect(body.data).toMatchObject({ threshold: 300, low: true });
    vi.stubEnv("SMS_BALANCE_ALERT_THRESHOLD", "200");
    const second = await parseResponse(await POST(cronRequest()));
    expect(second.body.data).toMatchObject({ threshold: 200, low: false });
  });

  it("GET zachowuje się jak POST", async () => {
    mockFetch.mockResolvedValue(summary(100));
    const { status, body } = await parseResponse(await GET(cronRequest("GET")));
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ checked: true, balance: 100, low: true });
  });

  it("odpowiedź bez danych konta poza saldem (bez id, punktów promocyjnych i cennika)", async () => {
    mockFetch.mockResolvedValue(summary(246));
    const { body } = await parseResponse(await POST(cronRequest()));
    const text = JSON.stringify(body);
    expect(text).not.toContain(String(ACCOUNT_ID));
    expect(text).not.toMatch(/promoPoints|pricingConfigs|priceInPoints|350/);
  });
});

describe("/api/cron/sms-balance: błąd odczytu", () => {
  it.each([401, 403, 500, 503])("HTTP %i → 502, logger.error z osobnym komunikatem i kodem HTTP", async (code) => {
    mockFetch.mockResolvedValue(httpError(code));
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(502);
    expect(body).toEqual({ success: false, error: "balance_check_failed" });
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(SMS_BALANCE_CHECK_FAILED_LOG, { reason: "http", status: code });
    expect(SMS_BALANCE_CHECK_FAILED_LOG).toBe("SMS provider balance check failed");
  });

  it("błąd sieci → 502, reason network, bez przyczyny z fetch w logu", async () => {
    mockFetch.mockRejectedValue(new TypeError(`fetch failed for App-Key ${APP_KEY}`));
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(502);
    expect(logger.error).toHaveBeenCalledWith(SMS_BALANCE_CHECK_FAILED_LOG, { reason: "network" });
  });

  it("przekroczony czas: przerwanie po JUSTSEND_TIMEOUT_MS → 502, reason timeout", async () => {
    vi.useFakeTimers();
    mockFetch.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        })
    );
    const pending = POST(cronRequest());
    await vi.advanceTimersByTimeAsync(JUSTSEND_TIMEOUT_MS);
    const { status } = await parseResponse(await pending);
    expect(JUSTSEND_TIMEOUT_MS).toBe(10_000);
    expect(status).toBe(502);
    expect(logger.error).toHaveBeenCalledWith(SMS_BALANCE_CHECK_FAILED_LOG, { reason: "timeout" });
  });

  it.each([
    ["brak accountBalance", { id: 1 }],
    ["saldo jako tekst", { accountBalance: "246.00" }],
    ["saldo null", { accountBalance: null }],
    ["tablica", [1, 2]],
  ])("odpowiedź 200 bez liczbowego salda (%s) → 502, reason invalid_response", async (_l, payload) => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => payload });
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(502);
    expect(logger.error).toHaveBeenCalledWith(SMS_BALANCE_CHECK_FAILED_LOG, { reason: "invalid_response", status: 200 });
  });

  it("treść nie-JSON → 502, reason invalid_response", async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } });
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(502);
    expect(logger.error).toHaveBeenCalledWith(SMS_BALANCE_CHECK_FAILED_LOG, { reason: "invalid_response", status: 200 });
  });
});

describe("/api/cron/sms-balance: bez klucza i odpowiedzi dostawcy w logach", () => {
  it.each([
    ["saldo poniżej progu", () => mockFetch.mockResolvedValue(summary(246))],
    ["saldo powyżej progu", () => mockFetch.mockResolvedValue(summary(20000))],
    ["HTTP 401 z kluczem w treści", () => mockFetch.mockResolvedValue(httpError(401))],
    ["błąd sieci z kluczem w komunikacie", () => mockFetch.mockRejectedValue(new TypeError(`fetch failed ${APP_KEY}`))],
  ])("%s", async (_l, arrange) => {
    arrange();
    const res = await POST(cronRequest());
    const text = JSON.stringify(await res.json()) + everythingLogged();
    expect(text).not.toContain(APP_KEY);
    expect(text).not.toContain(String(ACCOUNT_ID));
    expect(text).not.toMatch(/promoPoints|pricingConfigs|INVALID_APP_KEY|rejected|fetch failed/);
  });
});

describe("smsBalanceAlertThreshold", () => {
  it.each([
    ["", DEFAULT_SMS_BALANCE_ALERT_THRESHOLD],
    ["  ", DEFAULT_SMS_BALANCE_ALERT_THRESHOLD],
    ["abc", DEFAULT_SMS_BALANCE_ALERT_THRESHOLD],
    ["-5", DEFAULT_SMS_BALANCE_ALERT_THRESHOLD],
    ["Infinity", DEFAULT_SMS_BALANCE_ALERT_THRESHOLD],
    ["0", 0],
    ["4500", 4500],
    [" 1200.5 ", 1200.5],
  ])("%j → %d", (raw, expected) => {
    vi.stubEnv("SMS_BALANCE_ALERT_THRESHOLD", raw);
    expect(smsBalanceAlertThreshold()).toBe(expected);
  });

  it("domyślny próg = 1000 SMS PRO po 9 punktów", () => {
    expect(DEFAULT_SMS_BALANCE_ALERT_THRESHOLD).toBe(1000 * 9);
  });
});

describe("readJustSendBalance", () => {
  it("saldo ułamkowe z dokumentacji (246.00) → liczba", async () => {
    mockFetch.mockResolvedValue(summary(246.5));
    await expect(readJustSendBalance(APP_KEY)).resolves.toEqual({ ok: true, balance: 246.5 });
  });

  it("nie rzuca przy błędzie sieci", async () => {
    mockFetch.mockRejectedValue(new Error("boom"));
    await expect(readJustSendBalance(APP_KEY)).resolves.toEqual({ ok: false, reason: "network" });
  });
});
