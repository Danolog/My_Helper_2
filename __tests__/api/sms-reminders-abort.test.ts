/**
 * Cron przypomnień SMS 1 h a awaria dostawcy: pierwszy błąd dostawcy, po
 * którym kolejne wiadomości padłyby tak samo (przekroczony czas, sieć, 5xx,
 * 429, problem konta), przerywa partię. Wizyty, do których cron nie doszedł,
 * zostają nieoznaczone i bez wysyłki; wizyta, której wysyłka się zaczęła,
 * zostaje oznaczona także przy przekroczonym czasie (bez ryzyka duplikatu).
 *
 * `sendSms` i wysyłka przez JustSend są PRAWDZIWE; zmockowane są fetch
 * dostawcy, wyjścia rejestru systemowego (wybór i zajęcie wizyty), zapis
 * historii SMS i logger.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  claim: vi.fn(),
  insertValues: vi.fn(),
}));

// Salon testu wysyła SMS-y przez dostawcę (tryb "provider" z listy operatora).
vi.mock("@/lib/sms-provider-salons", async () =>
  (await import("../sms-provider-salons-mock")).smsProviderSalonsAllMock()
);
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

vi.mock("@/lib/server/system", () => ({
  // Lista salonów nie ma znaczenia dla przebiegu: wybór wizyt zwraca `h.rows`.
  findSalonsWithDueReminders: async () => ["00000000-0000-4000-8000-000000000001"],
  findDueSmsReminders: async () => h.rows,
  getPendingCronReminders: async () => [],
  claimCronReminder: (...a: unknown[]) => h.claim(...a),
}));

// Salon z pełnym dostępem: te testy opisują przerwanie partii, nie bramkę salonu.
vi.mock("@/lib/server/salon-delivery-gate", async (orig) => ({
  ...(await orig<typeof import("@/lib/server/salon-delivery-gate")>()),
  smsReminderSalonBlock: async () => null,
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

import { POST } from "@/app/api/cron/sms-reminders/route";
import { logger } from "@/lib/logger";
import { JUSTSEND_TIMEOUT_MS } from "@/lib/sms";
import { TEST_PHONE } from "@/lib/test-phone";
import { createMockRequest, parseResponse } from "./helpers";

const SECRET = "test-cron-secret";
const SALON_ID = "00000000-0000-4000-8000-000000000001";
const mockFetch = vi.fn();

type Result = { appointmentId: string; success: boolean; skipped?: boolean; error?: string };
type Body = {
  success: boolean;
  data: {
    processed: number;
    sent: number;
    skipped: number;
    failed: number;
    aborted: boolean;
    abortReason?: string;
    notAttempted?: number;
    alreadyClaimed: number;
    results: Result[];
  };
};

function cronRequest() {
  return createMockRequest("http://localhost/api/cron/sms-reminders", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}` },
  });
}

/** Wizyta `appt-<n>` z numerem 51200000<n> (albo podanym). */
function row(n: number, phone: string | null = `+4851200000${n}`, salonId = SALON_ID) {
  return {
    appointmentId: `appt-${n}`,
    appointmentStartTime: new Date(Date.now() + 3600_000),
    salonId,
    salonName: "Salon",
    clientId: `client-${n}`,
    clientFirstName: "Zofia",
    clientLastName: "Testowa",
    clientPhone: phone,
    employeeFirstName: "Ewa",
    employeeLastName: "Zadatkowa",
    serviceName: "Strzyzenie",
  };
}

/** Odpowiedź JustSend (czytana przez `text()`). */
function response(status: number, body: unknown = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}

/** Numer odbiorcy z żądania do JustSend (`msisdn`, cyfry z kodem kraju). */
function msisdnOf(init: RequestInit): string {
  return String((JSON.parse(String(init.body)) as { msisdn: string }).msisdn);
}

const claimedIds = () => h.claim.mock.calls.map((c) => c[1]);
const sentTo = () => mockFetch.mock.calls.map((c) => msisdnOf(c[1] as RequestInit));
const byId = (body: Body, id: string) => body.data.results.find((r) => r.appointmentId === id);

/** Dostawca odpowiada `failure` na wiadomość do `failOn`, pozostałym 200. */
function providerFailsOn(failOn: string, failure: () => Promise<unknown>) {
  mockFetch.mockImplementation((_url: string, init: RequestInit) =>
    msisdnOf(init) === failOn ? failure() : Promise.resolve(response(200, { id: "m-1" }))
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = SECRET;
  h.rows = [row(1), row(2), row(3), row(4)];
  h.claim.mockResolvedValue(true);
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
  vi.stubEnv("SMSAPI_TOKEN", "");
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("JUSTSEND_APP_KEY", "test-app-key");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Wspólne sprawdzenie przerwania na wizycie 2 z 4. */
function expectAbortedOnSecond(body: Body, reason: string) {
  expect(body.success).toBe(true);
  expect(body.data).toMatchObject({
    processed: 4,
    sent: 1,
    failed: 1,
    aborted: true,
    abortReason: reason,
    notAttempted: 2,
  });
  // Oznaczone tylko wizyty, których wysyłka się zaczęła — 2 mimo błędu.
  expect(claimedIds()).toEqual(["appt-1", "appt-2"]);
  expect(h.claim).toHaveBeenCalledWith("sms1h", "appt-1");
  // Wizyty 3 i 4: bez oznaczenia i bez wysyłki.
  expect(sentTo()).toEqual(["48512000001", "48512000002"]);
  expect(byId(body, "appt-1")).toMatchObject({ success: true });
  expect(byId(body, "appt-2")).toMatchObject({ success: false, error: "send_failed" });
  expect(byId(body, "appt-3")).toEqual({ appointmentId: "appt-3", success: false, error: "not_attempted" });
  expect(byId(body, "appt-4")).toEqual({ appointmentId: "appt-4", success: false, error: "not_attempted" });

  const aborted = vi.mocked(logger.error).mock.calls.find(([msg]) => String(msg).includes("aborted"));
  expect(aborted, "brak logu przerwania").toBeDefined();
  expect(aborted![1]).toMatchObject({ reason, notAttempted: 2 });
  // Log przerwania bez danych osoby.
  expect(JSON.stringify(aborted)).not.toContain("512000");
  expect(JSON.stringify(aborted)).not.toContain("Zofia");
}

describe("POST /api/cron/sms-reminders — przerwanie partii przy awarii dostawcy", () => {
  it("dostawca zawiesza się na 2. wiadomości → po limicie czasu partia przerwana, 2 oznaczona, 3..N nie", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Wiadomość 2 bez odpowiedzi: żądanie kończy dopiero limit czasu (AbortController).
    mockFetch.mockImplementation((_url: string, init: RequestInit) =>
      msisdnOf(init) === "48512000002"
        ? new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              const error = new Error("This operation was aborted");
              error.name = "AbortError";
              reject(error);
            });
          })
        : Promise.resolve(response(200, { id: "m-1" }))
    );

    const pending = POST(cronRequest());
    await vi.advanceTimersByTimeAsync(JUSTSEND_TIMEOUT_MS);
    const { status, body } = await parseResponse<Body>(await pending);

    expect(status).toBe(200);
    expectAbortedOnSecond(body, "provider_transient");
  });

  it.each([
    ["HTTP 500", () => Promise.resolve(response(500, "Internal Server Error"))],
    ["HTTP 503", () => Promise.resolve(response(503, {}))],
    ["HTTP 429", () => Promise.resolve(response(429, { errorCode: "SMS_RATE_LIMIT_EXCEEDED" }))],
    ["błąd sieci", () => Promise.reject(new Error("connect ECONNRESET"))],
  ] as const)("%s na 2. wiadomości → partia przerwana, 3..N nieoznaczone i niewysłane", async (_n, failure) => {
    providerFailsOn("48512000002", failure);

    const { status, body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(status).toBe(200);
    expectAbortedOnSecond(body, "provider_transient");
  });

  it.each([
    ["HTTP 401 INVALID_APP_KEY", 401, { title: "INVALID_APP_KEY" }],
    ["HTTP 403", 403, { errorCode: "IP_FORBIDDEN" }],
    ["INSUFFICIENT_FUNDS przy 400", 400, { errorCode: "INSUFFICIENT_FUNDS" }],
  ] as const)("problem konta (%s) → partia przerwana jak przy awarii", async (_n, status, payload) => {
    providerFailsOn("48512000002", () => Promise.resolve(response(status, payload)));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expectAbortedOnSecond(body, "provider_account");
  });

  it("HTTP 400 dla jednej wiadomości (błąd tej wiadomości) → partia idzie dalej", async () => {
    providerFailsOn("48512000002", () => Promise.resolve(response(400, { errorCode: "VALIDATION_ERROR" })));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 4, sent: 3, failed: 1, aborted: false, alreadyClaimed: 0 });
    expect(body.data.abortReason).toBeUndefined();
    expect(claimedIds()).toEqual(["appt-1", "appt-2", "appt-3", "appt-4"]);
    expect(mockFetch).toHaveBeenCalledTimes(4);
    expect(byId(body, "appt-2")).toMatchObject({ success: false, error: "send_failed" });
    expect(body.data.results.some((r) => r.error === "not_attempted")).toBe(false);
  });

  it("numer testowy (pominięty) → partia idzie dalej, wizyta oznaczona", async () => {
    h.rows = [row(1), row(2, TEST_PHONE), row(3)];
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 3, sent: 2, skipped: 1, failed: 0, aborted: false });
    expect(claimedIds()).toEqual(["appt-1", "appt-2", "appt-3"]);
    expect(sentTo()).toEqual(["48512000001", "48512000003"]);
    expect(byId(body, "appt-2")).toMatchObject({ success: false, skipped: true });
  });

  it("wizyta zajęta przez równoległy przebieg (zajęcie zmienia 0 wierszy) → bez wysyłki, reszta idzie", async () => {
    h.claim.mockImplementation(async (_kind: string, id: string) => id !== "appt-2");
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 4, sent: 3, failed: 0, aborted: false, alreadyClaimed: 1 });
    expect(sentTo()).toEqual(["48512000001", "48512000003", "48512000004"]);
    expect(byId(body, "appt-2")).toBeUndefined();
    expect(h.insertValues).toHaveBeenCalledTimes(3);
  });

  it("zajęcie rzuca błąd → processing_failed bez wysyłki, partia idzie dalej", async () => {
    h.claim.mockImplementation(async (_kind: string, id: string) => {
      if (id === "appt-1") throw new Error("connect ECONNREFUSED db.example.internal");
      return true;
    });
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 4, sent: 3, failed: 1, aborted: false });
    expect(byId(body, "appt-1")).toEqual({ appointmentId: "appt-1", success: false, error: "processing_failed" });
    expect(sentTo()).not.toContain("48512000001");
    expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
  });

  it("bez telefonu → wizyta oznaczona (nie wraca w kolejnych przebiegach), bez wysyłki, partia idzie", async () => {
    h.rows = [row(1, null), row(2)];
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 2, sent: 1, failed: 1, aborted: false });
    expect(claimedIds()).toEqual(["appt-1", "appt-2"]);
    expect(byId(body, "appt-1")).toMatchObject({ error: "no_phone_number" });
  });

  it("błąd na ostatniej wizycie → przerwanie bez pozycji not_attempted", async () => {
    h.rows = [row(1), row(2)];
    providerFailsOn("48512000002", () => Promise.resolve(response(502, {})));

    const { body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(body.data).toMatchObject({ processed: 2, sent: 1, failed: 1, aborted: true, notAttempted: 0 });
    expect(claimedIds()).toEqual(["appt-1", "appt-2"]);
  });
});

describe("POST /api/cron/sms-reminders — salon zablokowany (SMS_BLOCKED_SALON_IDS)", () => {
  const BLOCKED = "00000000-0000-4000-8000-0000000000aa";

  it("mieszana partia: wizyty zablokowanego salonu pominięte bez oznaczenia, reszta wysłana, partia nie przerwana", async () => {
    vi.stubEnv("SMS_BLOCKED_SALON_IDS", ` ${BLOCKED.toUpperCase()} `);
    h.rows = [row(1, undefined, BLOCKED), row(2), row(3, undefined, BLOCKED), row(4)];
    mockFetch.mockResolvedValue(response(200, { id: "m-1" }));

    const { status, body } = await parseResponse<Body>(await POST(cronRequest()));

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ processed: 4, sent: 2, skipped: 2, failed: 0, aborted: false });
    expect(claimedIds()).toEqual(["appt-2", "appt-4"]);
    expect(sentTo()).toEqual(["48512000002", "48512000004"]);
    expect(byId(body, "appt-1")).toEqual({ appointmentId: "appt-1", success: false, skipped: true });
    expect(byId(body, "appt-3")).toEqual({ appointmentId: "appt-3", success: false, skipped: true });
    expect(h.insertValues).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).toContain("salon_blocked");
    expect(logged).not.toContain("512000001");
  });
});
