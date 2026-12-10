import { describe, expect, it } from "vitest";
import {
  adminTrialExtensionSchema,
  reasonLooksPersonal,
  trialEndsAtForDay,
  trialExtensionDayBounds,
} from "@/lib/admin-trial-extension";
import { isTrialRunning } from "@/lib/subscription-predicates";

const SALON_ID = "11111111-1111-4111-8111-111111111111";

describe("trialExtensionDayBounds — dzień w strefie salonu", () => {
  it("od dziś do dziś + 90 dni", () => {
    expect(trialExtensionDayBounds(new Date("2026-12-10T12:00:00.000Z"))).toEqual({ min: "2026-12-10", max: "2027-03-10" });
  });

  it("23:30 UTC 31.12 to już 1.01 w Warszawie", () => {
    expect(trialExtensionDayBounds(new Date("2026-12-31T23:30:00.000Z")).min).toBe("2027-01-01");
  });
});

describe("trialEndsAtForDay — ostatnia chwila dnia w Warszawie", () => {
  it.each([
    ["zima (CET)", "2027-02-08", "2027-02-08T22:59:59.999Z"],
    ["lato (CEST)", "2027-06-10", "2027-06-10T21:59:59.999Z"],
  ])("%s", (_n, day, iso) => {
    expect(trialEndsAtForDay(day).toISOString()).toBe(iso);
  });

  it("okres trwa przez cały wybrany dzień i kończy się z jego końcem", () => {
    const end = trialEndsAtForDay("2027-02-08");
    expect(isTrialRunning(end, new Date("2027-02-08T22:59:59.998Z"))).toBe(true);
    expect(isTrialRunning(end, new Date("2027-02-08T23:00:00.000Z"))).toBe(false);
  });
});

describe("reasonLooksPersonal", () => {
  it.each([
    ["beta: porozumienie e-mailem, 60 dni", false],
    ["umowa 2026/12/10", false],
    ["a@b", true],
    ["600 100 200", true],
    ["+48 (600) 100-200", true],
    ["123456", false],
  ])("%s → %s", (reason, expected) => {
    expect(reasonLooksPersonal(reason)).toBe(expected);
  });
});

describe("adminTrialExtensionSchema", () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const parse = (body: unknown) => adminTrialExtensionSchema(now).safeParse(body);

  it("poprawne dane → przycięty powód", () => {
    const r = parse({ salonId: SALON_ID, trialEndsOn: "2027-02-08", reason: "  beta  " });
    expect(r.success && r.data).toEqual({ salonId: SALON_ID, trialEndsOn: "2027-02-08", reason: "beta" });
  });

  it.each(["2026-12-09", "2027-03-11", "2027-02-29", "2027-2-8", ""])("dzień %s → błąd", (trialEndsOn) => {
    expect(parse({ salonId: SALON_ID, trialEndsOn, reason: "beta" }).success).toBe(false);
  });

  it("dodatkowe pola są pomijane (nie trafiają do danych)", () => {
    const r = parse({ salonId: SALON_ID, trialEndsOn: "2027-02-08", reason: "beta", status: "active" });
    expect(r.success && r.data).toEqual({ salonId: SALON_ID, trialEndsOn: "2027-02-08", reason: "beta" });
  });
});
