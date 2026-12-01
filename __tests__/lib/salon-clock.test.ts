/**
 * Zegar salonu (Europe/Warsaw) przy procesie w UTC: dzień, minuty, początek doby
 * (także w dni zmiany czasu) i arytmetyka kluczy dnia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDaysToDayKey,
  dayKeyInSalonZone,
  isValidDayKey,
  minutesOfDayInSalonZone,
  salonDayStart,
  weekdayOfDayKey,
} from "@/lib/salon-clock";

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("dayKeyInSalonZone / minutesOfDayInSalonZone", () => {
  it("proces w UTC: 08:00Z latem to 10:00 w Warszawie", () => {
    expect(new Date("2026-07-07T08:00:00Z").getHours()).toBe(8);
    expect(minutesOfDayInSalonZone(new Date("2026-07-07T08:00:00Z"))).toBe(600);
    expect(dayKeyInSalonZone(new Date("2026-07-07T08:00:00Z"))).toBe("2026-07-07");
  });

  it("zimą przesunięcie +01:00", () => {
    expect(minutesOfDayInSalonZone(new Date("2026-01-13T09:00:00Z"))).toBe(600);
  });

  it("22:30Z to już następny dzień w Warszawie, 00:30", () => {
    const d = new Date("2026-07-06T22:30:00Z");
    expect(dayKeyInSalonZone(d)).toBe("2026-07-07");
    expect(minutesOfDayInSalonZone(d)).toBe(30);
  });

  it("północ w Warszawie to minuta 0", () => {
    expect(minutesOfDayInSalonZone(new Date("2026-07-06T22:00:00Z"))).toBe(0);
  });
});

describe("salonDayStart", () => {
  it.each([
    ["2026-07-07", "2026-07-06T22:00:00.000Z"],
    ["2026-01-13", "2026-01-12T23:00:00.000Z"],
    // Dzień zmiany czasu na letni (29.03.2026) zaczyna się jeszcze w CET.
    ["2026-03-29", "2026-03-28T23:00:00.000Z"],
    ["2026-03-30", "2026-03-29T22:00:00.000Z"],
    // Dzień zmiany czasu na zimowy (25.10.2026) zaczyna się jeszcze w CEST.
    ["2026-10-25", "2026-10-24T22:00:00.000Z"],
    ["2026-10-26", "2026-10-25T23:00:00.000Z"],
  ])("%s zaczyna się o %s", (dayKey, iso) => {
    expect(salonDayStart(dayKey).toISOString()).toBe(iso);
  });

  it("zły dzień → RangeError", () => {
    expect(() => salonDayStart("2026-02-31")).toThrow(RangeError);
  });
});

describe("klucze dnia", () => {
  it.each(["2026-07-07", "2028-02-29"])("%s jest poprawny", (key) => {
    expect(isValidDayKey(key)).toBe(true);
  });

  it.each(["2026-02-31", "2026-7-7", "2026-07-07T00:00", "", "nie-data", "2027-02-29"])(
    "%j jest niepoprawny",
    (key) => {
      expect(isValidDayKey(key)).toBe(false);
    }
  );

  it("addDaysToDayKey przechodzi przez koniec miesiąca i roku", () => {
    expect(addDaysToDayKey("2026-12-01", 90)).toBe("2027-03-01");
    expect(addDaysToDayKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDayKey("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("weekdayOfDayKey nie zależy od strefy procesu", () => {
    expect(weekdayOfDayKey("2026-07-07")).toBe(2); // wtorek
    expect(weekdayOfDayKey("2026-07-05")).toBe(0); // niedziela
  });

  it("zły klucz w arytmetyce → RangeError", () => {
    expect(() => addDaysToDayKey("x", 1)).toThrow(RangeError);
    expect(() => weekdayOfDayKey("2026-13-01")).toThrow(RangeError);
  });
});
