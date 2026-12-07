import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Use vi.hoisted for mock variables
const {
  mockWebpushSendNotification,
  _mockDbDeleteWhere,
  mockDbReturning,
  mockDbValues,
  mockDbInsertInto,
  mockDbDelete,
  mockDbSelectWhere,
  mockDbSelectFrom,
  mockDbSelect,
} = vi.hoisted(() => {
  const mockWebpushSendNotification = vi.fn();
  const mockDbReturning = vi.fn();
  const mockDbValues = vi.fn().mockReturnValue({ returning: mockDbReturning });
  const mockDbInsertInto = vi.fn().mockReturnValue({ values: mockDbValues });
  const _mockDbDeleteWhere = vi.fn().mockResolvedValue(undefined);
  const mockDbDelete = vi.fn().mockReturnValue({ where: _mockDbDeleteWhere });
  const mockDbSelectWhere = vi.fn();
  const mockDbSelectFrom = vi.fn().mockReturnValue({ where: mockDbSelectWhere });
  const mockDbSelect = vi.fn().mockReturnValue({ from: mockDbSelectFrom });
  return {
    mockWebpushSendNotification,
    mockDbReturning,
    mockDbValues,
    mockDbInsertInto,
    _mockDbDeleteWhere,
    mockDbDelete,
    mockDbSelectWhere,
    mockDbSelectFrom,
    mockDbSelect,
  };
});

// Mock web-push module
vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: (...args: unknown[]) => mockWebpushSendNotification(...args),
  },
}));

// Mock database
vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    insert: (...args: unknown[]) => mockDbInsertInto(...args),
    delete: (...args: unknown[]) => mockDbDelete(...args),
  },
}));

// #193 P5a-1: subskrypcje idą przez wyjścia rejestru systemowego, zapis
// notyfikacji przez forSalon(salonId).raw. Mocki delegują do mocków `db`
// powyżej, więc asercje na odczycie i zapisie zostają bez zmian; kasowanie
// jest jednym wywołaniem na listę id użytkownika (3d-KOREKTA).
vi.mock("@/lib/server/system", () => ({
  getPushSubscriptionsForUser: (userId: string) =>
    mockDbSelect().from("push_subscriptions").where({ type: "eq", args: ["pushSubscriptions.userId", userId] }),
  deleteUndeliverablePushSubscriptions: async (userId: string, ids: string[]) => {
    if (ids.length === 0) return 0;
    await mockDbDelete("push_subscriptions").where({ type: "userIdAndIdIn", userId, ids });
    return ids.length;
  },
}));
vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return {
    forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }),
  };
});

// Mock drizzle-orm
vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
}));

// Mock schema
vi.mock("@/lib/schema", () => ({
  notifications: "notifications_table",
  pushSubscriptions: {
    userId: "pushSubscriptions.userId",
    id: "pushSubscriptions.id",
  },
}));

// Bramka salonu (moduł push, tryb tylko do odczytu): `gate.block` to wynik dla każdego salonu.
const gate = vi.hoisted(() => ({
  block: null as "module_disabled" | "read_only" | null,
  calls: [] as string[],
}));
vi.mock("@/lib/server/salon-delivery-gate", () => ({
  pushSalonBlock: async (salonId: string) => {
    gate.calls.push(salonId);
    return gate.block;
  },
}));

// Push odmrożony 07.12 (decyzja właściciela) — w rejestrze bez `hardOff`.
// `pushThaw.on = true` wymusza moduł odmrożony niezależnie od rejestru (testy
// wysyłki). Blokada przy ponownym zamrożeniu jest sprawdzana niżej przez
// przywrócenie `hardOff` we wpisie prawdziwego rejestru.
const pushThaw = vi.hoisted(() => ({ on: false }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "pushNotifications" && pushThaw.on ? false : actual.isModuleFrozen(key),
  };
});

import {
  PUSH_MODULE_DISABLED_ERROR,
  PUSH_SALON_READ_ONLY_ERROR,
  sendPushNotification,
  sendAppointmentReminderPush,
  sendAppointmentReminder24hPush,
} from "@/lib/push";
import { MODULES } from "@/lib/features";
import { PUSH_SEND_DEADLINE_MS, PUSH_SEND_TIMEOUT_MS } from "@/lib/push-subscription";
import {
  VALID_AUTH,
  VALID_ENDPOINTS,
  VALID_P256DH,
} from "../fixtures/push-subscriptions";

const SUB_ROW_1 = { endpoint: VALID_ENDPOINTS.chromeFcm, p256dh: VALID_P256DH, auth: VALID_AUTH };
const SUB_ROW_2 = { endpoint: VALID_ENDPOINTS.firefox, p256dh: VALID_P256DH, auth: VALID_AUTH };

describe("sendPushNotification (push.ts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushThaw.on = true;
    gate.block = null;
    gate.calls = [];
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    mockDbInsertInto.mockReturnValue({ values: mockDbValues });
    mockDbValues.mockReturnValue({ returning: mockDbReturning });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("should return failure when no subscriptions found", async () => {
    mockDbSelectWhere.mockResolvedValue([]);

    const result = await sendPushNotification("user-1", {
      title: "Test",
      body: "Test body",
      salonId: "salon-1",
    });

    expect(result.success).toBe(false);
    expect(result.sent).toBe(0);
    expect(result.error).toContain("No subscriptions");
  });

  it("should send to all subscriptions and count successes", async () => {
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-1", ...SUB_ROW_1 },
      { id: "sub-2", ...SUB_ROW_2 },
    ]);
    mockWebpushSendNotification.mockResolvedValue({});
    mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);

    const result = await sendPushNotification("user-1", {
      title: "Test",
      body: "Body",
      salonId: "salon-1",
    });

    expect(result.success).toBe(true);
    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);
    expect(result.notificationId).toBe("notif-1");
  });

  it("should handle mixed success and failure", async () => {
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-1", ...SUB_ROW_1 },
      { id: "sub-2", ...SUB_ROW_2 },
    ]);
    mockWebpushSendNotification
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce({ statusCode: 500 });
    mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);

    const result = await sendPushNotification("user-1", {
      title: "Test",
      body: "Body",
      salonId: "salon-1",
    });

    expect(result.success).toBe(true);
    expect(result.sent).toBe(1);
    expect(result.failed).toBe(1);
  });

  it("should remove expired subscriptions (410)", async () => {
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-1", ...SUB_ROW_1 },
    ]);
    mockWebpushSendNotification.mockRejectedValue({ statusCode: 410 });
    mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);

    await sendPushNotification("user-1", {
      title: "Test",
      body: "Body",
      salonId: "salon-1",
    });

    expect(mockDbDelete).toHaveBeenCalled();
  });

  it("should handle top-level exception gracefully", async () => {
    mockDbSelectWhere.mockRejectedValue(new Error("DB failure"));
    // Mock the fallback insert too
    mockDbInsertInto.mockReturnValue({
      values: vi.fn().mockReturnValue({
        returning: vi.fn().mockResolvedValue([]),
      }),
    });

    const result = await sendPushNotification("user-1", {
      title: "Test",
      body: "Body",
      salonId: "salon-1",
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe("DB failure");
  });
});

describe("sendPushNotification — obrona w głębi (wiersze sprzed allowlisty)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    mockDbInsertInto.mockReturnValue({ values: mockDbValues });
    mockDbValues.mockReturnValue({ returning: mockDbReturning });
    mockDbDelete.mockReturnValue({ where: _mockDbDeleteWhere });
    _mockDbDeleteWhere.mockResolvedValue(undefined);
    mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);
  });

  it.each([
    ["metadane chmury", "http://169.254.169.254/computeMetadata/v1/"],
    ["obcy host", "https://evil.example/fcm/send/abc"],
    ["sufiks doklejony do FCM", "https://fcm.googleapis.com.evil.example/fcm/send/abc"],
    ["port", "https://fcm.googleapis.com:8443/fcm/send/abc"],
  ])("pomija i usuwa zapisany endpoint: %s", async (_name, endpoint) => {
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-bad", endpoint, p256dh: VALID_P256DH, auth: VALID_AUTH },
      { id: "sub-ok", ...SUB_ROW_1 },
    ]);
    mockWebpushSendNotification.mockResolvedValue({});

    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: "salon-1" });

    expect(mockWebpushSendNotification).toHaveBeenCalledTimes(1);
    expect(mockWebpushSendNotification.mock.calls[0]?.[0]).toMatchObject({ endpoint: SUB_ROW_1.endpoint });
    for (const call of mockWebpushSendNotification.mock.calls) {
      expect((call[0] as { endpoint: string }).endpoint).not.toBe(endpoint);
    }
    expect(mockDbDelete).toHaveBeenCalledTimes(1);
    expect(_mockDbDeleteWhere).toHaveBeenCalledWith({ type: "userIdAndIdIn", userId: "user-1", ids: ["sub-bad"] });
    expect(result).toMatchObject({ success: true, sent: 1, failed: 1 });
  });

  it("pomija wiersz z nieprawidłowymi kluczami", async () => {
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-bad", endpoint: VALID_ENDPOINTS.chromeFcm, p256dh: "key1", auth: "auth1" },
    ]);

    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: "salon-1" });

    expect(mockWebpushSendNotification).not.toHaveBeenCalled();
    expect(mockDbDelete).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: false, sent: 0, failed: 1 });
  });

  it("przekazuje timeout gniazda do web-push", async () => {
    mockDbSelectWhere.mockResolvedValue([{ id: "sub-1", ...SUB_ROW_1 }]);
    mockWebpushSendNotification.mockResolvedValue({});

    await sendPushNotification("user-1", { title: "T", body: "B", salonId: "salon-1" });

    expect(mockWebpushSendNotification.mock.calls[0]?.[2]).toMatchObject({ timeout: PUSH_SEND_TIMEOUT_MS });
  });

  it("wiszący endpoint nie blokuje pozostałych: równolegle i z twardym terminem", async () => {
    vi.useFakeTimers();
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-hang", ...SUB_ROW_1 },
      { id: "sub-ok", ...SUB_ROW_2 },
    ]);
    mockWebpushSendNotification.mockImplementation((sub: { endpoint: string }) =>
      sub.endpoint === SUB_ROW_1.endpoint ? new Promise(() => {}) : Promise.resolve({})
    );

    const pending = sendPushNotification("user-1", { title: "T", body: "B", salonId: "salon-1" });
    await vi.advanceTimersByTimeAsync(0);
    // Druga wysyłka ruszyła, choć pierwsza wisi (nie sekwencyjnie)
    expect(mockWebpushSendNotification).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(PUSH_SEND_DEADLINE_MS);
    const result = await pending;
    expect(result).toMatchObject({ success: true, sent: 1, failed: 1 });
    // timeout to nie 404/410 — subskrypcji nie usuwamy
    expect(mockDbDelete).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("salonId null: wysyłka bez rekordu notifications", async () => {
    mockDbSelectWhere.mockResolvedValue([{ id: "sub-1", ...SUB_ROW_1 }]);
    mockWebpushSendNotification.mockResolvedValue({});

    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: null });

    expect(result).toMatchObject({ success: true, sent: 1, failed: 0 });
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });
});

describe("sendAppointmentReminderPush", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushThaw.on = true;
    gate.block = null;
    gate.calls = [];
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    mockDbSelectWhere.mockResolvedValue([]);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("should call sendPushNotification and return result", async () => {
    const result = await sendAppointmentReminderPush({
      userId: "user-1",
      clientName: "Jan",
      serviceName: "Strzyzenie",
      employeeName: "Anna",
      appointmentDate: new Date("2024-01-15T14:00:00"),
      salonName: "Salon Uroda",
      salonId: "salon-1",
      clientId: "client-1",
      appointmentId: "appt-1",
    });

    expect(result).toBeDefined();
    // No subscriptions so it returns failure
    expect(result.success).toBe(false);
  });
});

describe("sendAppointmentReminder24hPush", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushThaw.on = true;
    gate.block = null;
    gate.calls = [];
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    mockDbSelectWhere.mockResolvedValue([]);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("should call sendPushNotification and return result", async () => {
    const result = await sendAppointmentReminder24hPush({
      userId: "user-1",
      clientName: "Jan",
      serviceName: "Strzyzenie",
      employeeName: "Anna",
      appointmentDate: new Date("2024-01-16T14:00:00"),
      salonName: "Salon Uroda",
      salonId: "salon-1",
      clientId: "client-1",
      appointmentId: "appt-1",
    });

    expect(result).toBeDefined();
    expect(result.success).toBe(false);
  });
});

describe("push odmrożony (prawdziwy rejestr)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushThaw.on = false;
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    // Subskrypcja z allowlisty usług push (inaczej nie dostałaby żądania).
    mockDbSelectWhere.mockResolvedValue([{ id: "sub-1", ...SUB_ROW_1 }]);
    mockWebpushSendNotification.mockResolvedValue({});
  });

  it("bez wymuszenia odmrożenia sendPushNotification wysyła na subskrypcję użytkownika", async () => {
    const entry = MODULES.find((m) => m.key === "pushNotifications");
    expect(entry?.hardOff).toBeFalsy();

    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: null });

    expect(mockWebpushSendNotification).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: true, sent: 1, failed: 0 });
  });
});

describe("push zamrożony (hardOff przywrócony w prawdziwym rejestrze)", () => {
  // Symulacja ponownego zamrożenia: `hardOff` we wpisie push, po teście stan wraca.
  let hardOffBefore: boolean | undefined;

  afterEach(() => {
    const entry = MODULES.find((m) => m.key === "pushNotifications") as { hardOff?: boolean | undefined };
    entry.hardOff = hardOffBefore;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    pushThaw.on = false;
    const entry = MODULES.find((m) => m.key === "pushNotifications") as { hardOff?: boolean | undefined };
    hardOffBefore = entry.hardOff;
    entry.hardOff = true;
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    // Użytkownik MA subskrypcję — gdyby blokada nie zadziałała, push by wyszedł.
    mockDbSelectWhere.mockResolvedValue([
      { id: "sub-1", userId: "user-1", endpoint: "https://push.example/1", p256dh: "k", auth: "a" },
    ]);
    mockWebpushSendNotification.mockResolvedValue({});
  });

  it("sendPushNotification nic nie wysyła, nie czyta subskrypcji i nie zapisuje powiadomienia", async () => {
    const result = await sendPushNotification("user-1", {
      title: "Zwolnil sie termin!",
      body: "Test",
      salonId: "salon-1",
    });

    expect(result).toEqual({
      success: false,
      sent: 0,
      failed: 0,
      error: "Push notifications are disabled",
    });
    expect(mockWebpushSendNotification).not.toHaveBeenCalled();
    expect(mockDbSelect).not.toHaveBeenCalled();
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });

  it("przypomnienia push 1 h i 24 h też nic nie wysyłają", async () => {
    const params = {
      userId: "user-1",
      clientName: "Anna",
      serviceName: "Strzyzenie",
      employeeName: "Ewa",
      salonName: "Salon",
      appointmentDate: new Date("2026-11-20T10:00:00Z"),
      salonId: "salon-1",
      clientId: "client-1",
      appointmentId: "appt-1",
    };

    expect((await sendAppointmentReminderPush(params)).success).toBe(false);
    expect((await sendAppointmentReminder24hPush(params)).success).toBe(false);
    expect(mockWebpushSendNotification).not.toHaveBeenCalled();
  });

  it("wynik ma ten sam kształt co „brak subskrypcji” — wywołujący (lista oczekujących) działa dalej", async () => {
    const frozen = await sendPushNotification("user-1", { title: "T", body: "B", salonId: "s" });

    pushThaw.on = true;
    mockDbSelectWhere.mockResolvedValue([]);
    const noSubscriptions = await sendPushNotification("user-1", { title: "T", body: "B", salonId: "s" });

    expect(Object.keys(frozen).sort()).toEqual(Object.keys(noSubscriptions).sort());
    expect(frozen.success).toBe(noSubscriptions.success);
    expect(frozen.sent).toBe(0);
  });
});

describe("przypomnienia push: data i godzina na zegarze salonu przy procesie w UTC", () => {
  const PARAMS = {
    userId: "user-1",
    clientName: "Jan",
    serviceName: "Strzyzenie",
    employeeName: "Anna",
    salonName: "Salon Uroda",
    salonId: "salon-1",
    clientId: "client-1",
    appointmentId: "appt-1",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("TZ", "UTC");
    pushThaw.on = true;
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    mockDbInsertInto.mockReturnValue({ values: mockDbValues });
    mockDbValues.mockReturnValue({ returning: mockDbReturning });
    mockDbSelectWhere.mockResolvedValue([{ id: "sub-1", ...SUB_ROW_1 }]);
    mockWebpushSendNotification.mockResolvedValue({});
    mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Treść push przekazana do web-push (drugi argument to JSON ładunku). */
  function sentBody(): string {
    const payload = mockWebpushSendNotification.mock.calls[0]?.[1];
    return (JSON.parse(String(payload)) as { body: string }).body;
  }

  it.each([
    ["lato (CEST)", "2026-07-07T08:00:00Z"],
    ["zima (CET)", "2026-01-13T09:00:00Z"],
    ["29.03.2026, zmiana na czas letni", "2026-03-29T08:00:00Z"],
    ["25.10.2026, zmiana na czas zimowy", "2026-10-25T09:00:00Z"],
  ])("1 h przed, %s: wizyta 10:00 w Warszawie → „o 10:00”", async (_label, iso) => {
    // Proces naprawdę w UTC: godzina procesu to nie 10.
    expect(new Date(iso).getHours()).toBe(new Date(iso).getUTCHours());

    const result = await sendAppointmentReminderPush({ ...PARAMS, appointmentDate: new Date(iso) });

    expect(result.success).toBe(true);
    expect(sentBody()).toBe(
      'Jan, za godzine masz wizyte "Strzyzenie" u Anna w Salon Uroda o 10:00. Do zobaczenia!'
    );
  });

  it.each([
    ["lato (CEST)", "2026-07-07T08:00:00Z", "wtorek, 7 lipca o 10:00"],
    ["zima (CET)", "2026-01-13T09:00:00Z", "wtorek, 13 stycznia o 10:00"],
    ["29.03.2026, zmiana na czas letni", "2026-03-29T08:00:00Z", "niedziela, 29 marca o 10:00"],
    ["25.10.2026, zmiana na czas zimowy", "2026-10-25T09:00:00Z", "niedziela, 25 października o 10:00"],
    ["granica doby: 00:30 w Warszawie, w UTC jeszcze 7 lipca", "2026-07-07T22:30:00Z", "środa, 8 lipca o 00:30"],
    ["23:30 w Warszawie, ten sam dzień", "2026-07-07T21:30:00Z", "wtorek, 7 lipca o 23:30"],
  ])("24 h przed, %s", async (_label, iso, expected) => {
    const result = await sendAppointmentReminder24hPush({ ...PARAMS, appointmentDate: new Date(iso) });

    expect(result.success).toBe(true);
    expect(sentBody()).toBe(
      `Jan, jutro masz wizyte "Strzyzenie" u Anna w Salon Uroda - ${expected}. Do zobaczenia!`
    );
  });
});

describe("sendPushNotification — bramka salonu (moduł push, tryb tylko do odczytu)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushThaw.on = true;
    gate.block = null;
    gate.calls = [];
    mockDbSelect.mockReturnValue({ from: mockDbSelectFrom });
    mockDbSelectFrom.mockReturnValue({ where: mockDbSelectWhere });
    mockDbInsertInto.mockReturnValue({ values: mockDbValues });
    mockDbValues.mockReturnValue({ returning: mockDbReturning });
    // Użytkownik MA subskrypcję — gdyby bramka nie zadziałała, push by wyszedł.
    mockDbSelectWhere.mockResolvedValue([{ id: "sub-1", ...SUB_ROW_1 }]);
    mockWebpushSendNotification.mockResolvedValue({});
    mockDbReturning.mockResolvedValue([{ id: "notif-1" }]);
  });

  it("salon przepuszczony: bramka sprawdzona dla salonu wiadomości, push wychodzi i jest zapisany", async () => {
    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: "salon-1" });

    expect(gate.calls).toEqual(["salon-1"]);
    expect(mockWebpushSendNotification).toHaveBeenCalledTimes(1);
    expect(mockDbInsertInto).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ success: true, sent: 1, failed: 0, notificationId: "notif-1" });
  });

  it.each([
    ["moduł push wyłączony", "module_disabled", PUSH_MODULE_DISABLED_ERROR],
    ["salon tylko do odczytu", "read_only", PUSH_SALON_READ_ONLY_ERROR],
  ] as const)("%s: nic nie wychodzi, subskrypcje nieczytane, bez wpisu w notifications", async (_n, block, error) => {
    gate.block = block;

    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: "salon-1" });

    expect(result).toEqual({ success: false, sent: 0, failed: 0, error });
    expect(mockWebpushSendNotification).not.toHaveBeenCalled();
    expect(mockDbSelect).not.toHaveBeenCalled();
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });

  it.each([
    ["1 h", sendAppointmentReminderPush],
    ["24 h", sendAppointmentReminder24hPush],
  ] as const)("przypomnienie %s salonu z wyłączonym modułem nie wychodzi", async (_n, send) => {
    gate.block = "module_disabled";

    const result = await send({
      userId: "user-1",
      clientName: "Jan",
      serviceName: "Strzyzenie",
      employeeName: "Anna",
      appointmentDate: new Date("2026-07-07T08:00:00Z"),
      salonName: "Salon Uroda",
      salonId: "salon-2",
      clientId: "client-1",
      appointmentId: "appt-1",
    });

    expect(gate.calls).toEqual(["salon-2"]);
    expect(result).toMatchObject({ success: false, error: PUSH_MODULE_DISABLED_ERROR });
    expect(mockWebpushSendNotification).not.toHaveBeenCalled();
  });

  it("brak salonId: bramka niesprawdzana (nie ma salonu), push wychodzi bez wpisu", async () => {
    gate.block = "module_disabled";

    const result = await sendPushNotification("user-1", { title: "T", body: "B", salonId: null });

    expect(gate.calls).toEqual([]);
    expect(result).toMatchObject({ success: true, sent: 1 });
    expect(mockDbInsertInto).not.toHaveBeenCalled();
  });
});
