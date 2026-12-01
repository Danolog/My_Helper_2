/**
 * Termin wizyty wobec grafiku pracownika na zegarze salonu (Europe/Warsaw)
 * przy procesie w UTC (jak Cloud Run): godziny zmiany, dzień wolny, kilka zmian
 * dnia, dni zmiany czasu, wizyta przez północ, pracownik bez grafiku.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkWorkScheduleFit,
  EMPLOYEE_DAY_OFF_MESSAGE,
  workScheduleConflictMessage,
  type WorkShift,
} from "@/lib/work-schedule-fit";

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const TUESDAY = 2;
const SUNDAY = 0;
const shift = (dayOfWeek: number, startTime: string, endTime: string): WorkShift => ({ dayOfWeek, startTime, endTime });
const fit = (shifts: WorkShift[], start: string, end: string) => checkWorkScheduleFit(shifts, new Date(start), new Date(end));

describe("checkWorkScheduleFit — zwykły dzień (2026-12-01, wtorek, Warszawa = UTC+1)", () => {
  const tuesday = [shift(TUESDAY, "09:00", "17:00")];

  it("proces w UTC: getHours daje godzinę UTC, sprawdzenie liczy czas salonu", () => {
    expect(new Date("2026-12-01T16:00:00Z").getHours()).toBe(16);
    // 16:00Z–17:00Z = 17:00–18:00 w Warszawie: poza zmianą 9–17
    expect(fit(tuesday, "2026-12-01T16:00:00Z", "2026-12-01T17:00:00Z").fits).toBe(false);
  });

  it.each([
    ["początek zmiany 9:00–10:00", "2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z"],
    ["koniec równo z końcem zmiany 16:00–17:00", "2026-12-01T15:00:00Z", "2026-12-01T16:00:00Z"],
    ["cała zmiana", "2026-12-01T08:00:00Z", "2026-12-01T16:00:00Z"],
  ])("w grafiku: %s", (_n, start, end) => {
    expect(fit(tuesday, start, end)).toEqual({ fits: true });
  });

  it.each([
    ["przed zmianą 8:30–9:30", "2026-12-01T07:30:00Z", "2026-12-01T08:30:00Z"],
    ["po zmianie 16:30–17:30", "2026-12-01T15:30:00Z", "2026-12-01T16:30:00Z"],
    ["start minutę przed zmianą", "2026-12-01T07:59:00Z", "2026-12-01T08:59:00Z"],
    ["koniec 30 s po końcu zmiany", "2026-12-01T15:00:00Z", "2026-12-01T16:00:30Z"],
  ])("poza godzinami: %s", (_n, start, end) => {
    expect(fit(tuesday, start, end)).toEqual({
      fits: false,
      reason: "outside_hours",
      shifts: [{ startTime: "09:00", endTime: "17:00" }],
    });
  });

  it("dzień bez zmiany (środa) → dzień wolny", () => {
    expect(fit(tuesday, "2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z")).toEqual({ fits: false, reason: "day_off" });
  });

  it("23:30Z w poniedziałek to już wtorek 0:30 w Warszawie — dzień liczony na zegarze salonu", () => {
    const allNight = [shift(TUESDAY, "00:00", "24:00")];
    expect(fit(allNight, "2026-11-30T23:30:00Z", "2026-12-01T00:30:00Z")).toEqual({ fits: true });
  });

  it("pracownik bez żadnego grafiku → bez ograniczeń", () => {
    expect(fit([], "2026-12-01T02:00:00Z", "2026-12-01T03:00:00Z")).toEqual({ fits: true });
  });

  it("nieczytelny wpis tego dnia nie otwiera dnia (dzień wolny)", () => {
    expect(fit([shift(TUESDAY, "9", "17:00"), shift(1, "09:00", "17:00")], "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z"))
      .toEqual({ fits: false, reason: "day_off" });
  });
});

describe("checkWorkScheduleFit — kilka zmian dnia", () => {
  const split = [shift(TUESDAY, "14:00", "18:00"), shift(TUESDAY, "09:00", "12:00")];

  it("wizyta w drugiej zmianie → mieści się", () => {
    // 13:00Z = 14:00 w Warszawie
    expect(fit(split, "2026-12-01T13:00:00Z", "2026-12-01T14:00:00Z")).toEqual({ fits: true });
  });

  it("wizyta przez przerwę między zmianami → poza godzinami, zmiany od najwcześniejszej", () => {
    expect(fit(split, "2026-12-01T10:30:00Z", "2026-12-01T13:30:00Z")).toEqual({
      fits: false,
      reason: "outside_hours",
      shifts: [
        { startTime: "09:00", endTime: "12:00" },
        { startTime: "14:00", endTime: "18:00" },
      ],
    });
  });
});

describe("checkWorkScheduleFit — dni zmiany czasu (niedziele)", () => {
  const sunday = [shift(SUNDAY, "09:00", "17:00")];

  it("2026-03-29 (CEST od 3:00, UTC+2): 07:00Z = 9:00 → w grafiku", () => {
    expect(fit(sunday, "2026-03-29T07:00:00Z", "2026-03-29T08:00:00Z")).toEqual({ fits: true });
  });

  it("2026-03-29: 15:00Z = 17:00 → poza godzinami", () => {
    expect(fit(sunday, "2026-03-29T15:00:00Z", "2026-03-29T16:00:00Z").fits).toBe(false);
  });

  it("2026-10-25 (CET od 3:00, UTC+1): 08:00Z = 9:00 → w grafiku", () => {
    expect(fit(sunday, "2026-10-25T08:00:00Z", "2026-10-25T09:00:00Z")).toEqual({ fits: true });
  });

  it("2026-10-25: 07:00Z = 8:00 → poza godzinami (przesunięcie letnie dałoby 9:00)", () => {
    expect(fit(sunday, "2026-10-25T07:00:00Z", "2026-10-25T08:00:00Z").fits).toBe(false);
  });
});

describe("checkWorkScheduleFit — północ", () => {
  const lateShift = [shift(TUESDAY, "18:00", "24:00")];

  it("koniec równo o północy salonu mieści się w zmianie do 24:00", () => {
    // 22:00Z–23:00Z = 23:00–24:00 w Warszawie
    expect(fit(lateShift, "2026-12-01T22:00:00Z", "2026-12-01T23:00:00Z")).toEqual({ fits: true });
  });

  it("wizyta przez północ → poza godzinami", () => {
    expect(fit(lateShift, "2026-12-01T22:30:00Z", "2026-12-01T23:30:00Z").fits).toBe(false);
  });
});

describe("workScheduleConflictMessage", () => {
  it("dzień wolny", () => {
    expect(workScheduleConflictMessage({ fits: false, reason: "day_off" })).toBe(
      `${EMPLOYEE_DAY_OFF_MESSAGE}. Wybierz inny dzień`
    );
  });

  it("godziny zmian po polsku, bez zera wiodącego", () => {
    expect(
      workScheduleConflictMessage({
        fits: false,
        reason: "outside_hours",
        shifts: [
          { startTime: "09:00", endTime: "12:00" },
          { startTime: "14:00", endTime: "18:00" },
        ],
      })
    ).toBe("Termin wykracza poza godziny pracy pracownika (9:00–12:00, 14:00–18:00). Wybierz inną godzinę");
  });
});
