/**
 * Tryb SMS "provider" (wysyłka automatyczna przez MyHelper): lista operatora
 * SMS_PROVIDER_SALON_IDS (`@/lib/sms-provider-salons`), dostępność i tryb działania
 * (`@/lib/sms-provider-mode`) oraz bramka w `sendSms` — dostawca tylko dla salonu
 * z listy w trybie "provider". Zmockowane: odczyt trybu (`getSmsMode`), zapis historii
 * SMS, fetch dostawcy i logger.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Zapisany tryb salonu zwracany przez getSmsMode (błąd odczytu daje tam "off"). */
  mode: "provider" as "off" | "phone" | "provider",
  modeCalls: [] as string[],
  insertValues: vi.fn(),
}));

vi.mock("@/lib/notification-settings", () => ({
  getSmsMode: async (salonId: string) => {
    h.modeCalls.push(salonId);
    return h.mode;
  },
}));

// Historia SMS (`notifications`) przez bramę salonu: zapis bez bazy.
vi.mock("@/lib/server/repository", () => {
  const tx = {
    insert: () => ({
      values: (v: unknown) => {
        h.insertValues(v);
        return { returning: () => Promise.resolve([{ id: "notif-1" }]) };
      },
    }),
  };
  return { forSalon: (salonId: string) => ({ salonId, raw: (fn: (t: unknown) => unknown) => fn(tx) }) };
});

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "@/lib/logger";
import {
  SMS_PROVIDER_DISABLED_ERROR,
  sendAppointmentReminder24hSms,
  sendAppointmentReminderSms,
  sendAppointmentRescheduledSms,
  sendBookingConfirmationSms,
  sendSms,
  type SmsResult,
} from "@/lib/sms";
import {
  getEffectiveSmsMode,
  isSalonOnProviderSms,
  isSmsProviderAvailableForSalon,
} from "@/lib/sms-provider-mode";
import { isSmsProviderSalonListed, salonSendsViaProvider } from "@/lib/sms-provider-salons";

const LISTED = "00000000-0000-4000-8000-0000000000aa";
const LISTED_2 = "00000000-0000-4000-8000-0000000000bb";
const OTHER = "00000000-0000-4000-8000-0000000000cc";
const PHONE = "+48512345678";

const mockFetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.mode = "provider";
  h.modeCalls = [];
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m-1" }) });
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubEnv("SMSAPI_TOKEN", "");
  vi.stubEnv("JUSTSEND_APP_KEY", "test-app-key");
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("SMS_BLOCKED_SALON_IDS", "");
  vi.stubEnv("SMS_PROVIDER_SALON_IDS", LISTED);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("isSmsProviderSalonListed (SMS_PROVIDER_SALON_IDS)", () => {
  it.each([
    ["brak zmiennej", undefined],
    ["pusta", ""],
    ["same spacje i przecinki", " , ,"],
  ])("%s → nikt", (_n, raw) => {
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", raw);
    expect(isSmsProviderSalonListed(LISTED)).toBe(false);
  });

  it("kilka salonów ze spacjami i wielkimi literami; salon spoza listy → false", () => {
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", ` ${LISTED.toUpperCase()} , ${LISTED_2}`);
    expect(isSmsProviderSalonListed(LISTED)).toBe(true);
    expect(isSmsProviderSalonListed(LISTED_2.toUpperCase())).toBe(true);
    expect(isSmsProviderSalonListed(OTHER)).toBe(false);
  });

  it("niepoprawne wpisy pominięte, ostrzeżenie z liczbą bez treści, raz na wartość", () => {
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", `tajny-wpis,${LISTED_2}`);
    expect(isSmsProviderSalonListed(LISTED_2)).toBe(true);
    expect(isSmsProviderSalonListed("tajny-wpis")).toBe(false);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith("SMS_PROVIDER_SALON_IDS: niepoprawne wpisy pominięte", { invalid: 1 });
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain("tajny-wpis");
  });
});

describe("salonSendsViaProvider", () => {
  it("salon z listy w trybie provider → true", async () => {
    expect(await salonSendsViaProvider(LISTED)).toBe(true);
  });

  it.each(["phone", "off"] as const)("salon z listy w trybie %s → false", async (mode) => {
    h.mode = mode;
    expect(await salonSendsViaProvider(LISTED)).toBe(false);
  });

  it("salon spoza listy → false bez odczytu trybu z bazy", async () => {
    expect(await salonSendsViaProvider(OTHER)).toBe(false);
    expect(h.modeCalls).toEqual([]);
  });
});

describe("isSmsProviderAvailableForSalon", () => {
  it("wysyłka włączona, salon z listy, niezablokowany → true", () => {
    expect(isSmsProviderAvailableForSalon(LISTED)).toBe(true);
  });

  it.each([
    ["wysyłka przez dostawcę wyłączona", { SMS_PROVIDER_ENABLED: "" }],
    ["flaga inna niż dokładnie 1", { SMS_PROVIDER_ENABLED: "true" }],
    ["salon spoza listy", { SMS_PROVIDER_SALON_IDS: OTHER }],
    ["salon zablokowany przez operatora", { SMS_BLOCKED_SALON_IDS: LISTED }],
  ])("%s → false", (_n, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    expect(isSmsProviderAvailableForSalon(LISTED)).toBe(false);
  });
});

describe("isSalonOnProviderSms (bramka crona)", () => {
  it("dostępna wysyłka i tryb provider → true", async () => {
    expect(await isSalonOnProviderSms(LISTED)).toBe(true);
  });

  it("tryb phone → false", async () => {
    h.mode = "phone";
    expect(await isSalonOnProviderSms(LISTED)).toBe(false);
  });

  it("błąd odczytu trybu (getSmsMode daje off) → false", async () => {
    h.mode = "off";
    expect(await isSalonOnProviderSms(LISTED)).toBe(false);
  });

  it.each([
    ["wysyłka wyłączona", { SMS_PROVIDER_ENABLED: "" }],
    ["salon zablokowany", { SMS_BLOCKED_SALON_IDS: LISTED }],
    ["salon spoza listy", { SMS_PROVIDER_SALON_IDS: "" }],
  ])("%s → false bez odczytu trybu", async (_n, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    expect(await isSalonOnProviderSms(LISTED)).toBe(false);
    expect(h.modeCalls).toEqual([]);
  });
});

describe("getEffectiveSmsMode (przyciski SMS i lista „SMS do wysłania”)", () => {
  it("provider z dostępną wysyłką → provider", async () => {
    expect(await getEffectiveSmsMode(LISTED)).toBe("provider");
  });

  it("zapisany provider, salon spoza listy → phone (przyciski z telefonu)", async () => {
    expect(await getEffectiveSmsMode(OTHER)).toBe("phone");
  });

  it("zapisany provider, wysyłka wyłączona → phone", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "");
    expect(await getEffectiveSmsMode(LISTED)).toBe("phone");
  });

  it.each(["phone", "off"] as const)("zapisany %s → bez zmian", async (mode) => {
    h.mode = mode;
    expect(await getEffectiveSmsMode(LISTED)).toBe(mode);
  });
});

describe("sendSms — dostawca tylko dla salonu w trybie provider z listy", () => {
  const send = (salonId: string) => sendSms({ to: PHONE, message: "Przypomnienie: wizyta jutro", salonId });

  it("salon z listy w trybie provider → SMS do dostawcy i wiersz historii", async () => {
    const res = await send(LISTED);

    expect(res.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(h.insertValues).toHaveBeenCalledTimes(1);
  });

  it.each(["phone", "off"] as const)(
    "salon w trybie %s → provider_disabled, bez dostawcy i bez historii (wołający nie oznacza wizyty)",
    async (mode) => {
      h.mode = mode;
      const res = await send(LISTED);

      expect(res).toEqual({ success: false, error: SMS_PROVIDER_DISABLED_ERROR, skipped: "provider_disabled" });
      expect(mockFetch).not.toHaveBeenCalled();
      expect(h.insertValues).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith("SMS skipped: salon not on provider SMS", {
        salonId: LISTED,
        reason: "sms_mode",
      });
    }
  );

  it("salon w trybie provider spoza listy → provider_disabled bez odczytu trybu", async () => {
    const res = await send(OTHER);

    expect(res.skipped).toBe("provider_disabled");
    expect(mockFetch).not.toHaveBeenCalled();
    expect(h.modeCalls).toEqual([]);
  });

  // Każda automatyczna wiadomość do klienta salonu idzie przez sendSms, więc ta sama bramka.
  const appointmentDate = new Date("2026-12-08T09:00:00Z");
  const base = { clientPhone: PHONE, clientName: "Zofia Nowak", salonName: "Salon", clientId: "c-1" };
  const paths: [string, (salonId: string) => Promise<SmsResult>][] = [
    [
      "przypomnienie 1 h (cron)",
      (salonId) =>
        sendAppointmentReminderSms({ ...base, serviceName: "x", employeeName: "Ewa", appointmentDate, salonId }),
    ],
    [
      "przypomnienie 24 h (/api/reminders/appointment)",
      (salonId) =>
        sendAppointmentReminder24hSms({ ...base, serviceName: "x", employeeName: "Ewa", appointmentDate, salonId }),
    ],
    [
      "potwierdzenie rezerwacji",
      (salonId) =>
        sendBookingConfirmationSms({ ...base, serviceName: "x", employeeName: "Ewa", appointmentDate, salonId }),
    ],
    [
      "przeniesienie wizyty",
      (salonId) =>
        sendAppointmentRescheduledSms({
          clientPhone: PHONE,
          salonName: "Salon",
          newStartTime: appointmentDate,
          salonId,
          clientId: "c-1",
        }),
    ],
  ];

  it.each(paths)("%s: salon w trybie phone → bez dostawcy", async (_n, sendPath) => {
    h.mode = "phone";
    const res = await sendPath(LISTED);

    expect(res.skipped).toBe("provider_disabled");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each(paths)("%s: salon w trybie provider z listy → przez dostawcę", async (_n, sendPath) => {
    const res = await sendPath(LISTED);

    expect(res.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("log pominięcia bez numeru i treści", async () => {
    h.mode = "phone";
    await send(LISTED);

    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).not.toContain("512345678");
    expect(logged).not.toContain("Przypomnienie");
  });
});
