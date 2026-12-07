import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Wyłącznik wysyłki SMS przez dostawcę dla wybranych salonów
 * (SMS_BLOCKED_SALON_IDS): parsowanie wartości i zachowanie `sendSms`.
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
import { SMS_PROVIDER_DISABLED_ERROR, sendSms, smsFailureReason } from "@/lib/sms";
import { isSmsSalonBlocked, parseSmsBlockedSalonIds } from "@/lib/sms-salon-block";

const BLOCKED = "00000000-0000-4000-8000-0000000000aa";
const BLOCKED_2 = "00000000-0000-4000-8000-0000000000bb";
const OTHER = "00000000-0000-4000-8000-0000000000cc";
const PHONE = "+48512345678";
const MESSAGE = "Tresc poufna: wizyta jutro o 10:00";

const mockFetch = vi.fn();

function response(status: number, body: unknown) {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDbInsertInto.mockReturnValue({ values: mockDbValues });
  mockDbValues.mockReturnValue({ returning: mockDbReturning });
  mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue(response(200, { id: "m-1" }));
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("SMSAPI_TOKEN", "");
  vi.stubEnv("JUSTSEND_APP_KEY", "test-app-key");
  vi.stubEnv("SMS_BLOCKED_SALON_IDS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("parseSmsBlockedSalonIds", () => {
  it.each([
    ["brak zmiennej", undefined],
    ["pusta", ""],
    ["same spacje i przecinki", " , ,, "],
  ])("%s → nikt", (_n, raw) => {
    expect(parseSmsBlockedSalonIds(raw)).toEqual({ ids: new Set(), invalid: 0 });
  });

  it("spacje wokół wpisów ignorowane, kilka salonów", () => {
    const { ids, invalid } = parseSmsBlockedSalonIds(`  ${BLOCKED} ,${BLOCKED_2}  ,`);
    expect([...ids].sort()).toEqual([BLOCKED, BLOCKED_2]);
    expect(invalid).toBe(0);
  });

  it("wielkie litery w UUID → zapis małymi", () => {
    const { ids } = parseSmsBlockedSalonIds(BLOCKED.toUpperCase());
    expect([...ids]).toEqual([BLOCKED]);
  });

  it("śmieci pominięte i policzone, poprawne wpisy zostają", () => {
    const { ids, invalid } = parseSmsBlockedSalonIds(`salon-1,${BLOCKED};${BLOCKED_2},${BLOCKED_2},123,<x>`);
    expect([...ids]).toEqual([BLOCKED_2]);
    expect(invalid).toBe(4);
  });
});

describe("isSmsSalonBlocked", () => {
  it("salon z listy (także inna wielkość liter) → true; inny salon → false", () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", BLOCKED.toUpperCase());
    expect(isSmsSalonBlocked(BLOCKED)).toBe(true);
    expect(isSmsSalonBlocked(BLOCKED.toUpperCase())).toBe(true);
    expect(isSmsSalonBlocked(OTHER)).toBe(false);
  });

  it("niepoprawne wpisy → ostrzeżenie z liczbą, bez wartości, raz na wartość", () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", `tajny-wpis-1,${BLOCKED}`);
    expect(isSmsSalonBlocked(BLOCKED)).toBe(true);
    expect(isSmsSalonBlocked(OTHER)).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toEqual({ invalid: 1 });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("tajny-wpis-1");
  });

  it("zmiana wartości zmiennej działa bez restartu (bez trwałego stanu)", () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", BLOCKED);
    expect(isSmsSalonBlocked(BLOCKED)).toBe(true);
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", "");
    expect(isSmsSalonBlocked(BLOCKED)).toBe(false);
  });
});

describe("sendSms: salon zablokowany przez operatora", () => {
  it("salon z listy → bez fetch, bez wpisu, wynik provider_disabled, log bez numeru i treści", async () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", `${BLOCKED_2}, ${BLOCKED}`);

    const result = await sendSms({ to: PHONE, message: MESSAGE, salonId: BLOCKED, clientId: "client-1" });

    expect(result).toEqual({ success: false, error: SMS_PROVIDER_DISABLED_ERROR, skipped: "provider_disabled" });
    expect(smsFailureReason(result)).toBe("provider_disabled");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbInsertInto).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("SMS skipped: salon blocked", {
      salonId: BLOCKED,
      reason: "salon_blocked",
    });
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain("512345678");
    expect(logged).not.toContain("poufna");
  });

  it("inny salon przy niepustej liście → wysyłka przez dostawcę", async () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", BLOCKED);

    const result = await sendSms({ to: PHONE, message: MESSAGE, salonId: OTHER });

    expect(result).toMatchObject({ success: true, notificationId: "notif-1" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("lista ze śmieciami → poprawny salon nadal zablokowany, reszta wysyła", async () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", `xyz,${BLOCKED}`);

    expect((await sendSms({ to: PHONE, message: MESSAGE, salonId: BLOCKED })).skipped).toBe("provider_disabled");
    expect((await sendSms({ to: PHONE, message: MESSAGE, salonId: OTHER })).success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
