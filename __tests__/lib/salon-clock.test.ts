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
  salonWallClockToInstant,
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

describe("salonWallClockToInstant", () => {
  it.each([
    // Lato (+02:00) i zima (+01:00).
    ["2026-07-07", 540, "2026-07-07T07:00:00.000Z"],
    ["2026-01-13", 540, "2026-01-13T08:00:00.000Z"],
    // 29.03.2026: do 02:00 CET, od 03:00 CEST.
    ["2026-03-29", 90, "2026-03-29T00:30:00.000Z"],
    ["2026-03-29", 210, "2026-03-29T01:30:00.000Z"],
    ["2026-03-29", 540, "2026-03-29T07:00:00.000Z"],
    ["2026-03-29", 1020, "2026-03-29T15:00:00.000Z"],
    // 25.10.2026: do 03:00 CEST, potem 02:00 CET.
    ["2026-10-25", 60, "2026-10-24T23:00:00.000Z"],
    ["2026-10-25", 540, "2026-10-25T08:00:00.000Z"],
    ["2026-10-25", 1020, "2026-10-25T16:00:00.000Z"],
    // Granica doby: 23:30 i 00:30 w Warszawie; 00:30 to w UTC jeszcze poprzednia data.
    ["2026-07-06", 1410, "2026-07-06T21:30:00.000Z"],
    ["2026-07-07", 30, "2026-07-06T22:30:00.000Z"],
    // Koniec zmiany „24:00” → północ następnego dnia salonu.
    ["2026-07-07", 1440, "2026-07-07T22:00:00.000Z"],
    ["2026-03-29", 1440, "2026-03-29T22:00:00.000Z"],
  ])("%s, minuta %i → %s", (dayKey, minutes, iso) => {
    const instant = salonWallClockToInstant(dayKey, minutes);
    expect(instant.toISOString()).toBe(iso);
  });

  it("wynik wraca na ten sam zegar salonu (poza godziną zmiany czasu)", () => {
    for (const dayKey of ["2026-03-29", "2026-10-25", "2026-07-07"]) {
      for (const minutes of [0, 60, 180, 540, 1020, 1410]) {
        const instant = salonWallClockToInstant(dayKey, minutes);
        expect(dayKeyInSalonZone(instant)).toBe(dayKey);
        expect(minutesOfDayInSalonZone(instant)).toBe(minutes);
      }
    }
  });

  it("skrót salonDayStart + minuty myli się w dzień zmiany czasu, funkcja nie", () => {
    const naive = new Date(salonDayStart("2026-03-29").getTime() + 540 * 60_000);
    expect(minutesOfDayInSalonZone(naive)).toBe(600);
    expect(minutesOfDayInSalonZone(salonWallClockToInstant("2026-03-29", 540))).toBe(540);
  });

  it("godzina, której nie ma (02:30 w dniu zmiany na czas letni), wypada tuż obok", () => {
    const instant = salonWallClockToInstant("2026-03-29", 150);
    expect(dayKeyInSalonZone(instant)).toBe("2026-03-29");
    expect([90, 210]).toContain(minutesOfDayInSalonZone(instant));
  });

  it.each([-1, 1441, 1.5, Number.NaN])("minuty %s → RangeError", (minutes) => {
    expect(() => salonWallClockToInstant("2026-07-07", minutes)).toThrow(RangeError);
  });

  it("zły dzień → RangeError", () => {
    expect(() => salonWallClockToInstant("2026-02-30", 540)).toThrow(RangeError);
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
