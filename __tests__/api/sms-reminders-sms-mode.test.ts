/**
 * Cron przypomnień SMS 1 h a tryb SMS salonu: przez dostawcę wysyła tylko salon w trybie
 * "provider" z listy operatora (SMS_PROVIDER_SALON_IDS). Salon w trybie "phone" (wysyła
 * z telefonu), salon z zapisanym "provider" spoza listy i salon, którego trybu nie dało się
 * odczytać, są pomijani przed wyborem wizyt — bez oznaczenia, więc lista „SMS do wysłania”
 * i przyciski salonu działają dalej, a klient nie dostaje drugiego SMS-a.
 *
 * Prawdziwe: trasa, bramka salonu (`smsReminderSalonBlock`, `splitSalonsForReminders`),
 * `isSalonOnProviderSms`, lista operatora i `sendSms`. Zmockowane: odczyt trybu
 * (`getSmsMode`), wyjścia rejestru systemowego, zapis historii SMS, fetch dostawcy, logger.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Zapisany tryb SMS per salon; brak wpisu = błąd odczytu (getSmsMode daje wtedy "off"). */
  modes: {} as Record<string, "off" | "phone" | "provider">,
  salons: [] as string[],
  allowed: [] as string[][],
  claim: vi.fn(),
  insertValues: vi.fn(),
}));

vi.mock("@/lib/notification-settings", () => ({
  getSmsMode: async (salonId: string) => h.modes[salonId] ?? "off",
}));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

vi.mock("@/lib/server/system", () => ({
  findSalonsWithDueReminders: async () => h.salons,
  // Wybór wizyt tylko z salonów, które przeszły bramkę (jak prawdziwe zapytanie).
  findDueSmsReminders: async (_window: unknown, salonIds: string[]) => {
    h.allowed.push([...salonIds]);
    return salonIds.map((salonId, i) => row(i + 1, salonId));
  },
  getPendingCronReminders: async () => [],
  claimCronReminder: async (...a: unknown[]) => {
    h.claim(...a);
    return true;
  },
}));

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

import { POST } from "@/app/api/cron/sms-reminders/route";
import { logger } from "@/lib/logger";
import { createMockRequest, parseResponse } from "./helpers";

const SECRET = "test-cron-secret";
const PROVIDER = "00000000-0000-4000-8000-0000000000a1";
const PHONE_MODE = "00000000-0000-4000-8000-0000000000a2";
const UNLISTED = "00000000-0000-4000-8000-0000000000a3";
const UNREADABLE = "00000000-0000-4000-8000-0000000000a4";
const mockFetch = vi.fn();

type Body = { success: boolean; data: { processed: number; sent: number; skippedSalons: number } };

function row(n: number, salonId: string) {
  return {
    appointmentId: `appt-${salonId.slice(-2)}`,
    appointmentStartTime: new Date(Date.now() + 3600_000),
    salonId,
    salonName: "Salon",
    clientId: `client-${n}`,
    clientFirstName: "Zofia",
    clientLastName: "Testowa",
    clientPhone: `+4851200000${n}`,
    employeeFirstName: "Ewa",
    employeeLastName: "Nowak",
    serviceName: "Strzyzenie",
  };
}

function cronRequest() {
  return createMockRequest("http://localhost/api/cron/sms-reminders", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.modes = { [PROVIDER]: "provider", [PHONE_MODE]: "phone", [UNLISTED]: "provider" };
  h.salons = [PROVIDER, PHONE_MODE, UNLISTED, UNREADABLE];
  h.allowed = [];
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m-1" }) });
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubEnv("SMSAPI_TOKEN", "");
  vi.stubEnv("JUSTSEND_APP_KEY", "test-app-key");
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("SMS_BLOCKED_SALON_IDS", "");
  // UNREADABLE na liście: pominięty wyłącznie przez błąd odczytu trybu.
  vi.stubEnv("SMS_PROVIDER_SALON_IDS", `${PROVIDER},${PHONE_MODE},${UNREADABLE}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/cron/sms-reminders — tryb SMS salonu", () => {
  it("wysyła tylko salon w trybie provider z listy; phone, spoza listy i nieczytelny pominięte bez oznaczania", async () => {
    const { status, body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(status).toBe(200);
    expect(h.allowed).toEqual([[PROVIDER]]);
    expect(body.data).toMatchObject({ processed: 1, sent: 1, skippedSalons: 3 });
    expect(h.claim.mock.calls.map((c) => c[1])).toEqual(["appt-a1"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    for (const salonId of [PHONE_MODE, UNLISTED, UNREADABLE]) {
      expect(logger.info).toHaveBeenCalledWith("Reminders skipped for salon", {
        reminder: "sms1h",
        salonId,
        reason: "sms_mode",
      });
    }
  });

  it("żaden salon w trybie provider → nic nie wybrane, nic nie oznaczone, nic do dostawcy", async () => {
    h.modes = { [PROVIDER]: "phone", [PHONE_MODE]: "phone", [UNLISTED]: "off" };

    const { status, body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(status).toBe(200);
    expect(h.allowed).toEqual([[]]);
    expect(body.data).toMatchObject({ processed: 0, sent: 0, skippedSalons: 4 });
    expect(h.claim).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("pusta lista operatora → żaden salon nie wysyła, także z zapisanym provider", async () => {
    vi.stubEnv("SMS_PROVIDER_SALON_IDS", "");

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 0, sent: 0, skippedSalons: 4 });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
