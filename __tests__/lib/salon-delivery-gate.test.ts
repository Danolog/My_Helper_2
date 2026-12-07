/**
 * Bramka salonu dla powiadomień (`src/lib/server/salon-delivery-gate.ts`): moduł push salonu,
 * tryb SMS salonu i tryb tylko do odczytu. Zmockowane są odczyt modułów (`getSalonModules`),
 * odczyt dostępu (`readSalonWriteAccess`), tryb SMS (`isSalonOnProviderSms`) i logger.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  pushModule: true,
  accessMode: "full" as "full" | "read_only",
  modulesCalls: [] as string[],
  accessCalls: [] as string[],
  /** Wynik `isSalonOnProviderSms`: true, false albo błąd odczytu. */
  providerSms: true as boolean | Error,
  providerCalls: [] as string[],
}));

vi.mock("@/lib/sms-provider-mode", () => ({
  isSalonOnProviderSms: async (salonId: string) => {
    h.providerCalls.push(salonId);
    if (h.providerSms instanceof Error) throw h.providerSms;
    return h.providerSms;
  },
}));

vi.mock("@/lib/server/modules", () => ({
  getSalonModules: async (salonId: string) => {
    h.modulesCalls.push(salonId);
    return { pushNotifications: h.pushModule };
  },
}));
vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: async (salonId: string) => {
    h.accessCalls.push(salonId);
    return { mode: h.accessMode, state: h.accessMode === "full" ? "active" : "expired" };
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "@/lib/logger";
import { pushSalonBlock, smsReminderSalonBlock, splitSalonsForReminders } from "@/lib/server/salon-delivery-gate";

beforeEach(() => {
  vi.clearAllMocks();
  h.pushModule = true;
  h.accessMode = "full";
  h.modulesCalls = [];
  h.accessCalls = [];
  h.providerSms = true;
  h.providerCalls = [];
});

describe("pushSalonBlock", () => {
  it("moduł włączony i pełny dostęp → null", async () => {
    expect(await pushSalonBlock("s-1")).toBeNull();
    expect(h.modulesCalls).toEqual(["s-1"]);
    expect(h.accessCalls).toEqual(["s-1"]);
  });

  it("moduł wyłączony → module_disabled, dostęp nieczytany", async () => {
    h.pushModule = false;
    expect(await pushSalonBlock("s-1")).toBe("module_disabled");
    expect(h.accessCalls).toEqual([]);
  });

  it("moduł włączony, salon tylko do odczytu → read_only", async () => {
    h.accessMode = "read_only";
    expect(await pushSalonBlock("s-1")).toBe("read_only");
  });

  it("tryb SMS nie dotyczy push: salon bez trybu provider nadal dostaje push", async () => {
    h.providerSms = false;
    expect(await pushSalonBlock("s-1")).toBeNull();
    expect(h.providerCalls).toEqual([]);
  });
});

describe("smsReminderSalonBlock", () => {
  it("tryb provider (z listy operatora) i pełny dostęp → null, moduł push nieczytany", async () => {
    expect(await smsReminderSalonBlock("s-1")).toBeNull();
    expect(h.providerCalls).toEqual(["s-1"]);
    expect(h.modulesCalls).toEqual([]);
  });

  it("salon nie w trybie provider (phone, off, spoza listy) → sms_mode, dostęp nieczytany", async () => {
    h.providerSms = false;
    expect(await smsReminderSalonBlock("s-1")).toBe("sms_mode");
    expect(h.accessCalls).toEqual([]);
  });

  it("tryb provider, tylko do odczytu → read_only", async () => {
    h.accessMode = "read_only";
    expect(await smsReminderSalonBlock("s-1")).toBe("read_only");
  });

  it("błąd odczytu trybu → wyjątek; splitSalonsForReminders pomija salon (fail-closed)", async () => {
    h.providerSms = new Error("odczyt trybu");
    await expect(smsReminderSalonBlock("s-1")).rejects.toThrow("odczyt trybu");

    const result = await splitSalonsForReminders("sms1h", ["s-1"], smsReminderSalonBlock);
    expect(result).toEqual({ allowedSalonIds: [], skippedSalons: 1 });
  });

  it("splitSalonsForReminders z prawdziwą bramką: salony bez trybu provider pominięte z powodem sms_mode", async () => {
    const providerSalons = new Set(["s-1", "s-3"]);
    const block = async (id: string) => {
      h.providerSms = providerSalons.has(id);
      return smsReminderSalonBlock(id);
    };

    const result = await splitSalonsForReminders("sms1h", ["s-1", "s-2", "s-3"], block);

    expect(result).toEqual({ allowedSalonIds: ["s-1", "s-3"], skippedSalons: 1 });
    expect(logger.info).toHaveBeenCalledWith("Reminders skipped for salon", {
      reminder: "sms1h",
      salonId: "s-2",
      reason: "sms_mode",
    });
  });
});

describe("splitSalonsForReminders", () => {
  it("dzieli salony wg bramki, zachowuje kolejność, loguje pominięte z powodem", async () => {
    const block = async (id: string) => (id === "s-2" ? ("module_disabled" as const) : id === "s-3" ? ("read_only" as const) : null);

    const result = await splitSalonsForReminders("push1h", ["s-1", "s-2", "s-3", "s-4"], block);

    expect(result).toEqual({ allowedSalonIds: ["s-1", "s-4"], skippedSalons: 2 });
    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith("Reminders skipped for salon", { reminder: "push1h", salonId: "s-2", reason: "module_disabled" });
    expect(logger.info).toHaveBeenCalledWith("Reminders skipped for salon", { reminder: "push1h", salonId: "s-3", reason: "read_only" });
  });

  it("wyjątek bramki dla jednego salonu → ten salon pominięty, reszta przebiegu idzie dalej", async () => {
    const block = async (id: string) => {
      if (id === "s-2") throw new Error("odczyt dostępu");
      return null;
    };

    const result = await splitSalonsForReminders("sms1h", ["s-1", "s-2", "s-3"], block);

    expect(result).toEqual({ allowedSalonIds: ["s-1", "s-3"], skippedSalons: 1 });
    expect(logger.error).toHaveBeenCalledWith(
      "Reminder salon gate check failed",
      expect.objectContaining({ reminder: "sms1h", salonId: "s-2" })
    );
    expect(logger.info).toHaveBeenCalledWith("Reminders skipped for salon", {
      reminder: "sms1h",
      salonId: "s-2",
      reason: "gate_check_failed",
    });
  });

  it("pusta lista → pusta lista bez wywołań bramki", async () => {
    const block = vi.fn(async () => null);
    expect(await splitSalonsForReminders("sms1h", [], block)).toEqual({ allowedSalonIds: [], skippedSalons: 0 });
    expect(block).not.toHaveBeenCalled();
  });
});
