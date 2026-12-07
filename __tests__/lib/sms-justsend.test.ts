import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Wysyłka SMS przez JustSend (REST API 3.0, `POST /sender/singlemessage/send`):
 * żądanie, mapowanie błędów na komunikat bez numeru i treści, limit czasu bez
 * ponawiania, kolejność dostawców i bramki przed wywołaniem dostawcy.
 */

// Salon testu wysyła SMS-y przez dostawcę (tryb "provider" z listy operatora).
vi.mock("@/lib/sms-provider-salons", async () =>
  (await import("../sms-provider-salons-mock")).smsProviderSalonsAllMock()
);
vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return {
    forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }),
  };
});

const { mockDbReturning, mockDbValues, mockDbInsertInto } = vi.hoisted(() => {
  const mockDbReturning = vi.fn();
  const mockDbValues = vi.fn().mockReturnValue({ returning: mockDbReturning });
  const mockDbInsertInto = vi.fn().mockReturnValue({ values: mockDbValues });
  return { mockDbReturning, mockDbValues, mockDbInsertInto };
});

vi.mock("@/lib/db", () => ({
  db: { insert: (...args: unknown[]) => mockDbInsertInto(...args) },
}));

vi.mock("@/lib/schema", () => ({ notifications: "notifications_table" }));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "@/lib/logger";
import {
  JUSTSEND_SENDER,
  JUSTSEND_TIMEOUT_MS,
  SMS_PROVIDER_DISABLED_ERROR,
  SMS_SEND_FAILED_ERROR,
  PROVIDER_MESSAGE_ID,
  SMS_HISTORY_WRITE_FAILED_LOG,
  SMS_TEST_PHONE_ERROR,
  safeProviderMessageId,
  sendSms,
  smsProviderUnavailablePlatform,
} from "@/lib/sms";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { TEST_PHONE } from "@/lib/test-phone";
import { loggedText } from "../helpers/logged-text";

const JUSTSEND_URL = "https://justsend.io/api/sender/singlemessage/send";
const PHONE = "+48512345678";
const PHONE_DIGITS = "512345678";
const MESSAGE = "Tresc poufna: wizyta jutro o 10:00";
const SALON_ID = "salon-1";

const mockFetch = vi.fn();

/** Odpowiedź `fetch` z treścią jako tekst (JustSend czytamy przez `text()`). */
function response(status: number, body: unknown) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) };
}

/** `error.message` z pierwszego wywołania logger.error (logger zmockowany — bez redakcji). */
function loggedErrorMessage(): string {
  const meta = vi.mocked(logger.error).mock.calls[0]?.[1] as { error?: unknown } | undefined;
  return meta?.error instanceof Error ? meta.error.message : "";
}

const send = (to = PHONE) => sendSms({ to, message: MESSAGE, salonId: SALON_ID, clientId: "client-1" });

beforeEach(() => {
  vi.clearAllMocks();
  mockDbInsertInto.mockReturnValue({ values: mockDbValues });
  mockDbValues.mockReturnValue({ returning: mockDbReturning });
  mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("SMSAPI_TOKEN", "");
  vi.stubEnv("JUSTSEND_APP_KEY", "test-app-key");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("JustSend: wysyłka", () => {
  it("żądanie: POST, nagłówek App-Key, wariant PRO, nadawca MyHelper, numer bez „+”; wynik z identyfikatorem", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "a1b2-c3d4" }));

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-1", providerMessageId: "a1b2-c3d4" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(JUSTSEND_URL);
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "App-Key": "test-app-key", "Content-Type": "application/json" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      sender: "MyHelper",
      msisdn: `48${PHONE_DIGITS}`,
      bulkVariant: "PRO",
      content: MESSAGE,
    });
    expect(mockDbValues).toHaveBeenCalledWith(expect.objectContaining({ salonId: SALON_ID, status: "sent", message: MESSAGE }));
  });

  it("nadawca: maks. 11 znaków, same litery ASCII", () => {
    expect(JUSTSEND_SENDER.length).toBeLessThanOrEqual(11);
    expect(JUSTSEND_SENDER).toMatch(/^[A-Za-z]+$/);
  });

  it.each([
    ["liczbowy messageId", { messageId: 123 }, "123"],
    ["pusta odpowiedź", "", undefined],
    ["tekst zamiast JSON", "PROCESS_STARTED", undefined],
    ["identyfikator z niedozwolonymi znakami", { id: "<x> 512345678" }, undefined],
    // Echo numeru odbiorcy w polu identyfikatora (Ryan N2): sama postać by przeszła.
    ["numer odbiorcy jako id", { id: "48512345678" }, undefined],
    ["numer odbiorcy z myślnikami", { id: "msg-512-345-678" }, undefined],
    ["numer odbiorcy jako liczba", { messageId: 48512345678 }, undefined],
    ["echo numeru w id, poprawny messageId", { id: PHONE_DIGITS, messageId: "m-2" }, "m-2"],
    ["inne 9 cyfr", { id: "512345679" }, "512345679"],
  ])("2xx (%s) → wysłane; identyfikator tylko w bezpiecznej postaci", async (_n, body, id) => {
    mockFetch.mockResolvedValue(response(201, body));

    const result = await send();

    expect(result.success).toBe(true);
    expect(result.providerMessageId).toBe(id);
  });

  it("z kluczem JustSend i tokenem SMSAPI wysyła tylko JustSend", async () => {
    vi.stubEnv("SMSAPI_TOKEN", "test-token");
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    await send();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]![0]).toBe(JUSTSEND_URL);
  });
});

describe("JustSend: błędy dostawcy", () => {
  it.each([
    [400, { errorCode: "VALIDATION_ERROR", detail: `msisdn ${PHONE_DIGITS}` }, "HTTP 400, code VALIDATION_ERROR", undefined],
    [401, { title: "INVALID_APP_KEY" }, "HTTP 401, code INVALID_APP_KEY", "provider_account"],
    [402, {}, "HTTP 402, code unknown", "provider_account"],
    [403, { errorCode: "IP_FORBIDDEN" }, "HTTP 403, code IP_FORBIDDEN", "provider_account"],
    [400, { errorCode: "INSUFFICIENT_FUNDS" }, "HTTP 400, code INSUFFICIENT_FUNDS", "provider_account"],
    [404, { errorCode: "NOT_FOUND" }, "HTTP 404, code NOT_FOUND", undefined],
    [
      429,
      { errorCode: "SMS_RATE_LIMIT_EXCEEDED", errorDetails: { retryAfterSeconds: 30, msisdn: PHONE_DIGITS } },
      "HTTP 429, code SMS_RATE_LIMIT_EXCEEDED",
      "provider_transient",
    ],
    [500, "Internal Server Error", "HTTP 500, code unknown", "provider_transient"],
    [503, {}, "HTTP 503, code unknown", "provider_transient"],
    [400, { errorCode: `Bad number ${PHONE_DIGITS}`, title: MESSAGE }, "HTTP 400, code unknown", undefined],
  ] as const)("HTTP %i → ogólny błąd, wpis failed, jedno żądanie, log tylko z kodem; stopBatch %#", async (status, body, logged, stopBatch) => {
    mockFetch.mockResolvedValue(response(status, body));

    const result = await send();

    expect(result).toEqual({ success: false, error: SMS_SEND_FAILED_ERROR, ...(stopBatch ? { stopBatch } : {}) });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(loggedErrorMessage()).toBe(`JustSend error: ${logged}`);
    expect(mockDbValues).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
    const text = loggedText(logger);
    expect(text).not.toContain(PHONE_DIGITS);
    expect(text).not.toContain(MESSAGE);
    expect(text).toContain("***");
  });

  it("przekroczony czas → błąd „timeout”, bez ponowienia", async () => {
    vi.useFakeTimers();
    mockFetch.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("This operation was aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );

    const pending = send();
    await vi.advanceTimersByTimeAsync(JUSTSEND_TIMEOUT_MS - 1);
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(JUSTSEND_TIMEOUT_MS).toBe(10_000);
    expect(result).toEqual({ success: false, error: SMS_SEND_FAILED_ERROR, stopBatch: "provider_transient" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(loggedErrorMessage()).toBe("JustSend error: timeout");
    expect(mockDbValues).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  });

  it("błąd sieci z numerem w komunikacie → log bez numeru i bez treści", async () => {
    mockFetch.mockRejectedValue(new Error(`connect failed for ${PHONE} body ${MESSAGE}`));

    const result = await send();

    expect(result).toEqual({ success: false, error: SMS_SEND_FAILED_ERROR, stopBatch: "provider_transient" });
    expect(loggedErrorMessage()).toBe("JustSend error: network");
    const text = loggedText(logger);
    expect(text).not.toContain(PHONE_DIGITS);
    expect(text).not.toContain(MESSAGE);
  });
});

describe("JustSend: logi", () => {
  it("sukces: numer zamaskowany, bez treści SMS", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    await send();

    const text = loggedText(logger);
    expect(text).toContain("SMS sent via JustSend");
    expect(text).toContain("***");
    expect(text).not.toContain(PHONE_DIGITS);
    expect(text).not.toContain(MESSAGE);
    expect(text).not.toContain("test-app-key");
  });
});

describe("JustSend: bramki przed dostawcą bez zmian", () => {
  it("bramka SMS_PROVIDER_ENABLED wyłączona → bez fetch i bez wpisu", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "");

    const result = await send();

    expect(result).toEqual({ success: false, error: SMS_PROVIDER_DISABLED_ERROR, skipped: "provider_disabled" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });

  it("numer testowy → bez fetch i bez wpisu", async () => {
    const result = await send(TEST_PHONE);

    expect(result).toEqual({ success: false, error: SMS_TEST_PHONE_ERROR, skipped: "test_phone" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });
});

describe("kolejność dostawców", () => {
  it("bez klucza JustSend z tokenem SMSAPI → dotychczasowa wysyłka przez SMSAPI", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    vi.stubEnv("SMSAPI_TOKEN", "test-token");
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ count: 1, list: [{ id: "s-1" }] }) });

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-1", providerMessageId: "s-1" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]![0]).toBe("https://api.smsapi.pl/sms.do");
  });

  it("bez klucza i tokenu poza hostingiem → symulacja, bez fetch", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-1" });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("SMSAPI: błąd sieci → provider_transient; HTTP 400 bez flagi", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    vi.stubEnv("SMSAPI_TOKEN", "test-token");
    mockFetch.mockRejectedValueOnce(new Error(`connect failed for ${PHONE}`));
    expect(await send()).toEqual({ success: false, error: SMS_SEND_FAILED_ERROR, stopBatch: "provider_transient" });
    expect(loggedText(logger)).not.toContain(PHONE_DIGITS);

    mockFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) });
    expect(await send()).toEqual({ success: false, error: SMS_SEND_FAILED_ERROR });

    mockFetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({}) });
    expect(await send()).toEqual({ success: false, error: SMS_SEND_FAILED_ERROR, stopBatch: "provider_transient" });
  });

  it("hosting: sam klucz JustSend wystarcza (dostawca dostępny)", () => {
    vi.stubEnv("K_SERVICE", "myhelper");
    expect(smsProviderUnavailablePlatform()).toBeNull();
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    expect(smsProviderUnavailablePlatform()).not.toBeNull();
  });
});

describe("historia: dostawca i identyfikator wiadomości (notifications.provider, provider_message_id)", () => {
  /** Wartości ostatniego zapisu do notifications. */
  const savedRow = () => mockDbValues.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
  const smsapiOk = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

  it("JustSend z identyfikatorem → justsend + identyfikator", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "a1b2-c3d4" }));

    await send();

    expect(savedRow()).toMatchObject({ status: "sent", provider: "justsend", providerMessageId: "a1b2-c3d4" });
  });

  it.each([
    ["liczbowy messageId", { messageId: 123 }, "123"],
    ["pusta odpowiedź", "", null],
    ["identyfikator z numerem i znakami spoza listy", { id: "<x> 512345678" }, null],
    ["identyfikator dłuższy niż 64 znaki", { id: "a".repeat(65) }, null],
  ])("JustSend 2xx (%s) → justsend, identyfikator tylko w bezpiecznej postaci", async (_n, body, id) => {
    mockFetch.mockResolvedValue(response(201, body));

    await send();

    expect(savedRow()).toMatchObject({ status: "sent", provider: "justsend", providerMessageId: id });
  });

  it("JustSend: błąd HTTP → wpis failed wskazuje dostawcę, bez identyfikatora", async () => {
    mockFetch.mockResolvedValue(response(400, { errorCode: "VALIDATION_ERROR" }));

    await send();

    expect(savedRow()).toMatchObject({ status: "failed", provider: "justsend", providerMessageId: null });
  });

  it("JustSend: zapis po wysyłce się nie udał → ponowiony wpis sent z dostawcą, identyfikatorem i tym samym czasem przyjęcia", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "m-77" }));
    mockDbReturning.mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce([{ id: "notif-2" }]);

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-2", providerMessageId: "m-77" });
    expect(mockDbValues).toHaveBeenCalledTimes(2);
    const [first, retry] = mockDbValues.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(retry).toMatchObject({ status: "sent", provider: "justsend", providerMessageId: "m-77", clientId: "client-1" });
    expect(retry!.sentAt).toBeInstanceOf(Date);
    expect(retry!.sentAt).toEqual(first!.sentAt);
    expect(logger.error).not.toHaveBeenCalledWith(SMS_HISTORY_WRITE_FAILED_LOG, expect.anything());
  });

  it("JustSend: po wysyłce zapis i wpis failed padają (np. klucz obcy klienta) → wpis bez klienta", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "m-78" }));
    mockDbReturning
      .mockRejectedValueOnce(new Error("db down"))
      .mockRejectedValueOnce(Object.assign(new Error("fk"), { code: "23503" }))
      .mockResolvedValueOnce([{ id: "notif-3" }]);

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-3", providerMessageId: "m-78" });
    expect(mockDbValues).toHaveBeenCalledTimes(3);
    expect(mockDbValues.mock.calls[1]![0]).toMatchObject({ clientId: "client-1" });
    expect(mockDbValues.mock.calls[1]![0]).toMatchObject({ status: "sent" });
    expect(mockDbValues.mock.calls[2]![0]).toMatchObject({
      clientId: null,
      status: "sent",
      provider: "justsend",
      providerMessageId: "m-78",
    });
    expect((mockDbValues.mock.calls[2]![0] as { sentAt?: unknown }).sentAt).toBeInstanceOf(Date);
    expect(logger.error).not.toHaveBeenCalledWith(SMS_HISTORY_WRITE_FAILED_LOG, expect.anything());
  });

  it("JustSend: po wysyłce żaden zapis historii się nie udał → stały komunikat z dostawcą, identyfikatorem i czasem, bez numeru i treści", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "m-79" }));
    mockDbReturning.mockRejectedValue(new Error(`db down for ${PHONE} ${MESSAGE}`));

    const result = await send();

    expect(result).toEqual({ success: true, providerMessageId: "m-79" });
    expect(mockDbValues).toHaveBeenCalledTimes(3);
    expect(SMS_HISTORY_WRITE_FAILED_LOG).toBe("SMS sent but history write failed");
    const call = vi.mocked(logger.error).mock.calls.find(([m]) => m === SMS_HISTORY_WRITE_FAILED_LOG);
    expect(call?.[1]).toEqual({ provider: "justsend", providerMessageId: "m-79", sentAt: expect.any(String) });
    const meta = JSON.stringify(call?.[1]);
    expect(meta).not.toContain(PHONE_DIGITS);
    expect(meta).not.toContain(MESSAGE);
    expect(meta).not.toContain(SALON_ID);
  });

  it("JustSend: dostawca nie podał bezpiecznego identyfikatora, zapisy padają → stały komunikat z identyfikatorem null", async () => {
    mockFetch.mockResolvedValue(response(200, { id: "48512345678" }));
    mockDbReturning.mockRejectedValue(new Error("db down"));

    await send();

    expect(logger.error).toHaveBeenCalledWith(SMS_HISTORY_WRITE_FAILED_LOG, {
      provider: "justsend",
      providerMessageId: null,
      sentAt: expect.any(String),
    });
  });

  it("JustSend: błąd dostawcy → jeden wpis failed bez czasu wysyłki (bez ponowienia), wynik success false", async () => {
    mockFetch.mockResolvedValue(response(500, { errorCode: "INTERNAL" }));

    const result = await send();

    expect(result.success).toBe(false);
    expect(result).not.toHaveProperty("providerMessageId");

    expect(mockDbValues).toHaveBeenCalledTimes(1);
    expect(savedRow()).toMatchObject({ status: "failed", provider: "justsend" });
    expect(savedRow()).not.toHaveProperty("sentAt");
  });

  it("symulacja: zapis historii się nie udał → jedno ponowienie sent, bez komunikatu alarmu", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    mockDbReturning.mockRejectedValueOnce(new Error("db down")).mockResolvedValueOnce([{ id: "notif-4" }]);

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-4" });

    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbValues).toHaveBeenCalledTimes(2);
    expect(savedRow()).toMatchObject({ status: "sent", provider: "simulation", clientId: "client-1" });
    expect(logger.error).not.toHaveBeenCalledWith(SMS_HISTORY_WRITE_FAILED_LOG, expect.anything());
  });

  it("symulacja: żaden zapis historii się nie udał → bez wpisu bez klienta i bez komunikatu alarmu", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    mockDbReturning.mockRejectedValue(new Error("db down"));

    const result = await send();

    expect(result).toEqual({ success: true });
    expect(mockDbValues).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalledWith(SMS_HISTORY_WRITE_FAILED_LOG, expect.anything());
  });

  it("JustSend: błąd dostawcy i nieudany zapis failed → bez komunikatu o wysłanym SMS-ie", async () => {
    mockFetch.mockResolvedValue(response(400, { errorCode: "VALIDATION_ERROR" }));
    mockDbReturning.mockRejectedValue(new Error("db down"));

    await send();

    expect(mockDbValues).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalledWith(SMS_HISTORY_WRITE_FAILED_LOG, expect.anything());
  });

  it("SMSAPI z identyfikatorem → smsapi + identyfikator", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    vi.stubEnv("SMSAPI_TOKEN", "test-token");
    mockFetch.mockResolvedValue(smsapiOk({ count: 1, list: [{ id: "5ACF5A4B31" }] }));

    const result = await send();

    expect(result.providerMessageId).toBe("5ACF5A4B31");
    expect(savedRow()).toMatchObject({ status: "sent", provider: "smsapi", providerMessageId: "5ACF5A4B31" });
  });

  it.each([
    ["bez listy", { count: 1 }],
    ["identyfikator spoza listy znaków", { count: 1, list: [{ id: "48512345678 x" }] }],
    ["identyfikator = numer odbiorcy", { count: 1, list: [{ id: "48512345678" }] }],
  ])("SMSAPI %s → smsapi bez identyfikatora", async (_n, body) => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");
    vi.stubEnv("SMSAPI_TOKEN", "test-token");
    mockFetch.mockResolvedValue(smsapiOk(body));

    const result = await send();

    expect(result).toEqual({ success: true, notificationId: "notif-1" });
    expect(savedRow()).toMatchObject({ status: "sent", provider: "smsapi", providerMessageId: null });
  });

  it("symulacja → simulation, bez identyfikatora", async () => {
    vi.stubEnv("JUSTSEND_APP_KEY", "");

    await send();

    expect(savedRow()).toMatchObject({ status: "sent", provider: "simulation", providerMessageId: null });
  });

  it("niepoprawny numer → wpis failed bez dostawcy (nic nie wyszło)", async () => {
    await send("123");

    expect(mockFetch).not.toHaveBeenCalled();
    expect(savedRow()).toMatchObject({ status: "failed", provider: null, providerMessageId: null });
  });

  it.each([
    ["numer testowy", () => send(TEST_PHONE)],
    ["salon demo", () => sendSms({ to: PHONE, message: MESSAGE, salonId: DEMO_SALON_ID })],
    [
      "wyłączony dostawca",
      () => {
        vi.stubEnv("SMS_PROVIDER_ENABLED", "");
        return send();
      },
    ],
  ])("pominięcie (%s) → bez wpisu i bez dostawcy", async (_n, run) => {
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    const result = await run();

    expect(result.success).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });
});

describe("safeProviderMessageId", () => {
  it.each([
    ["tekst w postaci", "a1b2-c3d4", undefined, "a1b2-c3d4"],
    ["liczba całkowita", 123, undefined, "123"],
    ["liczba niecałkowita", 1.5, undefined, undefined],
    ["pusty tekst", "", undefined, undefined],
    ["65 znaków", "a".repeat(65), undefined, undefined],
    ["spacja", "a b", undefined, undefined],
    ["ostatnie 9 cyfr numeru", "x512345678y", PHONE, undefined],
    ["numer rozbity myślnikami", "5-1-2-3-4-5-6-7-8", PHONE, undefined],
    ["8 cyfr numeru", "51234567", PHONE, "51234567"],
    ["bez numeru odbiorcy: tylko postać", PHONE_DIGITS, undefined, PHONE_DIGITS],
    ["numer odbiorcy krótszy niż 9 cyfr: tylko postać", "12345678", "+4812345678".slice(0, 6), "12345678"],
  ])("%s", (_label, value, recipient, expected) => {
    expect(safeProviderMessageId(value, recipient)).toBe(expected);
  });
});

describe("wzorzec identyfikatora = CHECK w migracjach (Leo N1)", () => {
  const ROOT = join(__dirname, "..", "..");
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
  const sqlPattern = (text: string, column: string): string[] =>
    [...text.matchAll(new RegExp(`"${column}" ~ '([^']+)'`, "g"))].map((m) => m[1]!);

  it("0028: CHECK notifications.provider_message_id ma ten sam wzorzec co kod", () => {
    const found = sqlPattern(read("drizzle/0028_sms_provider_message_id.sql"), "provider_message_id");
    expect(found.length).toBeGreaterThan(0);
    for (const pattern of found) expect(pattern).toBe(PROVIDER_MESSAGE_ID.source);
  });

  it("0029: CHECK sms_provider_deletions.provider_message_id ma ten sam wzorzec co kod", () => {
    const found = sqlPattern(read("drizzle/0029_sms_provider_deletions.sql"), "provider_message_id");
    expect(found).toHaveLength(1);
    expect(found[0]).toBe(PROVIDER_MESSAGE_ID.source);
  });

  it("schema.ts: oba CHECK z tym samym wzorcem", () => {
    const found = [...read("src/lib/schema.ts").matchAll(/providerMessageId\} ~ '([^']+)'/g)].map((m) => m[1]);
    expect(found).toEqual([PROVIDER_MESSAGE_ID.source, PROVIDER_MESSAGE_ID.source]);
  });

  it("wzorzec bez flag (CHECK w Postgresie jest wrażliwy na wielkość liter)", () => {
    expect(PROVIDER_MESSAGE_ID.flags).toBe("");
  });
});
