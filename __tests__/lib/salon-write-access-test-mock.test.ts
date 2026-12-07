/**
 * Atrapa `@/lib/salon-write-access` z plików setup (`__tests__/salon-write-access-full-mock.ts`)
 * ma komplet eksportów prawdziwego modułu. Brakujący eksport atrapy nie psuje importu, tylko
 * rzuca przy wywołaniu: bramka salonu crona przypomnień SMS (`smsReminderSalonBlock` →
 * `readSalonWriteAccess`) kończyła wtedy cały przebieg odpowiedzią 500 w testach pg.
 */
import { describe, expect, it, vi } from "vitest";

// Salon w trybie SMS "provider": ten plik sprawdza atrapę dostępu, nie tryb SMS.
vi.mock("@/lib/sms-provider-mode", () => ({ isSalonOnProviderSms: async () => true }));
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { smsReminderSalonBlock } from "@/lib/server/salon-delivery-gate";
import { FULL_SALON_ACCESS, salonWriteAccessFullMock } from "../salon-write-access-full-mock";

describe("atrapa salon-write-access z setupu", () => {
  it("ma każdy eksport prawdziwego modułu i każdy jest funkcją", async () => {
    const actual = await vi.importActual<typeof import("@/lib/salon-write-access")>("@/lib/salon-write-access");
    const mock = salonWriteAccessFullMock();

    expect(Object.keys(mock).sort()).toEqual(Object.keys(actual).sort());
    for (const value of Object.values(mock)) expect(typeof value).toBe("function");
  });

  it("setup podstawia atrapę: readSalonWriteAccess daje pełny dostęp", async () => {
    expect(await readSalonWriteAccess("salon-1")).toEqual(FULL_SALON_ACCESS);
  });

  it("bramka przypomnień SMS na atrapie z setupu przepuszcza salon zamiast rzucać", async () => {
    await expect(smsReminderSalonBlock("salon-1")).resolves.toBeNull();
  });
});
