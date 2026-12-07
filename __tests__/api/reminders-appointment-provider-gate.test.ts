/**
 * POST /api/reminders/appointment (przypomnienia na dobę przed wizytą) przy
 * bramce SMS_PROVIDER_ENABLED (decyzja 30.11: 0 SMS w cenie planu, salon
 * wysyła SMS-y ze swojego telefonu).
 *
 * Wyłączony dostawca to NIE obsłużenie przypomnienia: `reminder_sent_at` musi
 * zostać pusty, bo na nim opiera się lista „SMS do wysłania” w trybie "phone".
 * Numer testowy (#75) nadal jest obsłużeniem — wizyta zostaje oznaczona.
 *
 * `sendSms` jest prawdziwy; zmockowane są wyjścia systemowe (odczyt
 * i oznaczenie wizyt), baza zapisu powiadomień, logger i fetch dostawcy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { dueRows, markSent, insertValues } = vi.hoisted(() => ({
  dueRows: { current: [] as unknown[] },
  markSent: vi.fn(async (_ids: string[]) => undefined),
  insertValues: vi.fn(),
}));

// Salon testu wysyła SMS-y przez dostawcę (tryb "provider" z listy operatora).
vi.mock("@/lib/sms-provider-salons", async () =>
  (await import("../sms-provider-salons-mock")).smsProviderSalonsAllMock()
);
vi.mock("@/lib/server/system", () => ({
  findDueAppointmentReminders: vi.fn(async () => dueRows.current),
  markAppointmentRemindersSent: (ids: string[]) => markSent(ids),
}));

vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return {
    forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }),
  };
});

vi.mock("@/lib/db", () => ({
  db: {
    insert: () => ({
      values: (v: unknown) => {
        insertValues(v);
        return { returning: () => Promise.resolve([{ id: "notif-1" }]) };
      },
    }),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "@/app/api/reminders/appointment/route";
import { TEST_PHONE } from "@/lib/test-phone";
import { createMockRequest, parseResponse } from "./helpers";

const SECRET = "test-cron-secret";
const URL_ = "http://localhost/api/reminders/appointment";
const mockFetch = vi.fn();

function row(id: string, clientPhone: string, salonId = "00000000-0000-4000-8000-000000000001") {
  return {
    appointmentId: id,
    startTime: new Date(Date.now() + 6 * 3600_000),
    salonId,
    clientId: `client-${id}`,
    clientFirstName: "Jan",
    clientLastName: "Kowalski",
    clientPhone,
    salonName: "Salon",
    serviceName: "Strzyzenie",
    employeeFirstName: "Anna",
    employeeLastName: "Nowak",
  };
}

async function runCron() {
  return parseResponse<{ success: boolean; data: Record<string, unknown> }>(
    await POST(createMockRequest(URL_, { method: "POST", headers: { authorization: `Bearer ${SECRET}` } }))
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dueRows.current = [row("appt-1", "+48512345678")];
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("SMSAPI_TOKEN", "test-token");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ count: 1, list: [{ id: "msg-1" }] }),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/reminders/appointment — bramka SMS_PROVIDER_ENABLED", () => {
  it("wyłączony dostawca: 200, skipped, zero SMSAPI, reminder_sent_at NIE ustawiany", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", undefined);

    const { status, body } = await runCron();

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ processed: 1, sent: 0, skipped: 1, failed: 0 });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(insertValues).not.toHaveBeenCalled();
    // Pusta lista = brak UPDATE (markAppointmentRemindersSent wychodzi od razu).
    expect(markSent).toHaveBeenCalledTimes(1);
    expect(markSent).toHaveBeenCalledWith([]);
  });

  it("wyłączony dostawca, numer testowy w tym samym przebiegu: oznaczony tylko numer testowy", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "");
    dueRows.current = [row("appt-1", "+48512345678"), row("appt-test", TEST_PHONE)];

    await runCron();

    // Bramka dostawcy jest przed numerem — obie wizyty pominięte przez bramkę,
    // żadna nie oznaczona (numer testowy też nie dostałby SMS z dostawcy).
    expect(markSent).toHaveBeenCalledWith([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("włączony dostawca: SMS przez SMSAPI i wizyta oznaczona", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");

    const { status, body } = await runCron();

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ processed: 1, sent: 1, skipped: 0, failed: 0 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(markSent).toHaveBeenCalledWith(["appt-1"]);
  });

  it("włączony dostawca, numer testowy: pominięty i oznaczony jako obsłużony (#75)", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
    dueRows.current = [row("appt-test", TEST_PHONE)];

    const { body } = await runCron();

    expect(body.data).toMatchObject({ processed: 1, sent: 0, skipped: 1 });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(markSent).toHaveBeenCalledWith(["appt-test"]);
  });
});

describe("POST /api/reminders/appointment — salon zablokowany (SMS_BLOCKED_SALON_IDS)", () => {
  const BLOCKED = "00000000-0000-4000-8000-0000000000aa";

  it("zablokowany salon: bez SMS i bez oznaczenia; inny salon w tym samym przebiegu wysłany i oznaczony", async () => {
    vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", BLOCKED);
    dueRows.current = [row("appt-blocked", "+48512345678", BLOCKED), row("appt-1", "+48512345679")];

    const { status, body } = await runCron();

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ processed: 2, sent: 1, skipped: 1, failed: 0 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(markSent).toHaveBeenCalledWith(["appt-1"]);
  });
});
