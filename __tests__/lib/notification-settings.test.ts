import { describe, it, expect, vi, beforeEach } from "vitest";

// #193 P5a-1: biblioteka czyta przez forSalon(salonId).raw — brama deleguje
// do zmockowanego `db`, więc asercje zostają bez zmian.
vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return {
    forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }),
  };
});

// Use vi.hoisted for mock variables
const { mockDbLimit, mockDbWhere, mockDbFrom, mockDbSelect } = vi.hoisted(() => {
  const mockDbLimit = vi.fn();
  const mockDbWhere = vi.fn().mockReturnValue({ limit: mockDbLimit });
  const mockDbFrom = vi.fn().mockReturnValue({ where: mockDbWhere });
  const mockDbSelect = vi.fn().mockReturnValue({ from: mockDbFrom });
  return { mockDbLimit, mockDbWhere, mockDbFrom, mockDbSelect };
});

// Mock the database module
vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
  },
}));

// Mock drizzle-orm functions
vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
}));

// Mock schema to provide salons table reference
vi.mock("@/lib/schema", () => ({
  salons: {
    id: "salons.id",
    settingsJson: "salons.settingsJson",
  },
}));

import {
  DEFAULT_NOTIFICATION_TYPE_SETTINGS,
  getNotificationTypeSettings,
  getSmsMode,
} from "@/lib/notification-settings";

describe("DEFAULT_NOTIFICATION_TYPE_SETTINGS", () => {
  it("should have all notification types enabled by default", () => {
    expect(DEFAULT_NOTIFICATION_TYPE_SETTINGS.smsReminders).toBe(true);
    expect(DEFAULT_NOTIFICATION_TYPE_SETTINGS.pushReminders).toBe(true);
    expect(DEFAULT_NOTIFICATION_TYPE_SETTINGS.birthdayNotifications).toBe(true);
    expect(DEFAULT_NOTIFICATION_TYPE_SETTINGS.weMissYouNotifications).toBe(true);
    expect(DEFAULT_NOTIFICATION_TYPE_SETTINGS.paymentConfirmations).toBe(true);
  });
});

describe("getNotificationTypeSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReturnValue({ from: mockDbFrom });
    mockDbFrom.mockReturnValue({ where: mockDbWhere });
    mockDbWhere.mockReturnValue({ limit: mockDbLimit });
  });

  it("should return defaults when salon has no custom settings", async () => {
    mockDbLimit.mockResolvedValue([{ settingsJson: null }]);

    const settings = await getNotificationTypeSettings("salon-123");
    expect(settings).toEqual(DEFAULT_NOTIFICATION_TYPE_SETTINGS);
  });

  it("should return defaults when salon is not found", async () => {
    mockDbLimit.mockResolvedValue([]);

    const settings = await getNotificationTypeSettings("nonexistent-salon");
    expect(settings).toEqual(DEFAULT_NOTIFICATION_TYPE_SETTINGS);
  });

  it("should merge custom settings with defaults", async () => {
    mockDbLimit.mockResolvedValue([
      {
        settingsJson: {
          notificationTypes: {
            smsReminders: false,
            birthdayNotifications: false,
          },
        },
      },
    ]);

    const settings = await getNotificationTypeSettings("salon-123");
    expect(settings.smsReminders).toBe(false);
    expect(settings.birthdayNotifications).toBe(false);
    expect(settings.pushReminders).toBe(true);
    expect(settings.weMissYouNotifications).toBe(true);
    expect(settings.paymentConfirmations).toBe(true);
  });

  it("should return defaults on database error", async () => {
    mockDbLimit.mockRejectedValue(new Error("DB connection failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const settings = await getNotificationTypeSettings("salon-123");
    expect(settings).toEqual(DEFAULT_NOTIFICATION_TYPE_SETTINGS);
  });

  it("should handle settingsJson without notificationTypes key", async () => {
    mockDbLimit.mockResolvedValue([
      {
        settingsJson: {
          someOtherSetting: "value",
        },
      },
    ]);

    const settings = await getNotificationTypeSettings("salon-123");
    expect(settings).toEqual(DEFAULT_NOTIFICATION_TYPE_SETTINGS);
  });
});

describe("getSmsMode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbSelect.mockReturnValue({ from: mockDbFrom });
    mockDbFrom.mockReturnValue({ where: mockDbWhere });
    mockDbWhere.mockReturnValue({ limit: mockDbLimit });
  });

  it("zwraca zapisany tryb \"phone\" (osobny klucz, niezależny od notificationTypes)", async () => {
    mockDbLimit.mockResolvedValue([
      { settingsJson: { smsMode: "phone", notificationTypes: { smsReminders: false } } },
    ]);

    expect(await getSmsMode("salon-123")).toBe("phone");
    expect(mockDbWhere).toHaveBeenCalledWith({ type: "eq", args: ["salons.id", "salon-123"] });
  });

  it("zwraca zapisany tryb \"provider\" (wysyłka automatyczna przez MyHelper)", async () => {
    mockDbLimit.mockResolvedValue([{ settingsJson: { smsMode: "provider" } }]);

    expect(await getSmsMode("salon-123")).toBe("provider");
  });

  // Brak zapisanego trybu (nowy salon) → domyślny "phone" (decyzja 30.11).
  it.each([
    ["brak klucza", { notificationTypes: { smsReminders: true } }],
    ["settingsJson null", null],
  ])("%s → \"phone\" (tryb domyślny)", async (_, settingsJson) => {
    mockDbLimit.mockResolvedValue([{ settingsJson }]);

    expect(await getSmsMode("salon-123")).toBe("phone");
  });

  it.each([
    ["nieznana wartość", { smsMode: "sms" }],
    ["jawne null", { smsMode: null }],
    ["zapisane \"off\"", { smsMode: "off" }],
  ])("%s → \"off\"", async (_, settingsJson) => {
    mockDbLimit.mockResolvedValue([{ settingsJson }]);

    expect(await getSmsMode("salon-123")).toBe("off");
  });

  it("salon nie istnieje → \"off\"", async () => {
    mockDbLimit.mockResolvedValue([]);

    expect(await getSmsMode("nonexistent-salon")).toBe("off");
  });

  it("błąd bazy → \"off\" (bez przycisków SMS przy niepewnym odczycie)", async () => {
    mockDbLimit.mockRejectedValue(new Error("DB connection failed"));

    expect(await getSmsMode("salon-123")).toBe("off");
  });
});
