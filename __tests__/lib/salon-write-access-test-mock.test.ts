/**
 * Atrapa `@/lib/salon-write-access` z plików setup (`__tests__/salon-write-access-full-mock.ts`)
 * ma komplet eksportów prawdziwego modułu. Brakujący eksport atrapy nie psuje importu, tylko
 * rzuca przy wywołaniu: bramka salonu crona przypomnień SMS (`smsReminderSalonBlock` →
 * `readSalonWriteAccess`) kończyła wtedy cały przebieg odpowiedzią 500 w testach pg.
 */
import { describe, expect, it, vi } from "vitest";

// Salon w trybie SMS "provider": ten plik sprawdza atrapę dostępu, nie tryb SMS.
vi.mock("@/lib/sms-provider-mode", () => ({ isSalonOnProviderSms: async () => true }));
import { planScopeFor } from "@/lib/plan-access";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { smsReminderSalonBlock } from "@/lib/server/salon-delivery-gate";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FULL_PRO_SALON_ACCESS, FULL_SALON_ACCESS, salonWriteAccessFullMock } from "../salon-write-access-full-mock";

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

  it("setup testów pg: salon w pełnym dostępie na planie Pro (zakres pro przy włączonych planach)", async () => {
    const mock = salonWriteAccessFullMock(FULL_PRO_SALON_ACCESS);
    const access = await mock.readSalonWriteAccess("salon-1");
    expect(access).toEqual({ state: "active", mode: "full", planSlug: "pro", until: null, pilot: false });
    expect(planScopeFor(access, true)).toBe("pro");
    // Domyślna atrapa (testy jednostkowe) bez planu: zakres Basic przy włączonych planach.
    expect(planScopeFor(FULL_SALON_ACCESS, true)).toBe("basic");
    const pgSetup = readFileSync(join(process.cwd(), "__tests__/pg/setup-salon-write-access.ts"), "utf8");
    expect(pgSetup).toContain("salonWriteAccessFullMock(FULL_PRO_SALON_ACCESS)");
  });

  it("bramka przypomnień SMS na atrapie z setupu przepuszcza salon zamiast rzucać", async () => {
    await expect(smsReminderSalonBlock("salon-1")).resolves.toBeNull();
  });
});
