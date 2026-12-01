import { describe, expect, it } from "vitest";
import {
  aggregateSalonWorkingHours,
  dayLabel,
  formatHour,
  weekdayInSalonZone,
  WEEK_ORDER_FROM_MONDAY,
  type WorkScheduleEntry,
} from "@/lib/salon-working-hours";

function entry(overrides: Partial<WorkScheduleEntry> = {}): WorkScheduleEntry {
  return { dayOfWeek: 1, startTime: "09:00", endTime: "17:00", employeeActive: true, ...overrides };
}

const CLOSED = { opensAt: null, closesAt: null };

describe("aggregateSalonWorkingHours", () => {
  it("brak grafików → pusta lista (sekcja ukryta, bez „zamknięte”)", () => {
    expect(aggregateSalonWorkingHours([])).toEqual([]);
  });

  it("kolejność dni od poniedziałku do niedzieli (dayOfWeek: 0 = niedziela)", () => {
    const days = aggregateSalonWorkingHours([entry({ dayOfWeek: 0 }), entry({ dayOfWeek: 6 })]);
    expect(days.map((d) => d.dayOfWeek)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(days.map((d) => d.dayOfWeek)).toEqual([...WEEK_ORDER_FROM_MONDAY]);
    expect(days.at(-1)).toEqual({ dayOfWeek: 0, opensAt: "09:00", closesAt: "17:00" });
  });

  it("dzień wolny u wszystkich → zamknięty, gdy salon ma grafiki w inne dni", () => {
    const days = aggregateSalonWorkingHours([
      entry({ dayOfWeek: 1 }),
      entry({ dayOfWeek: 3, startTime: "10:00", endTime: "18:00" }),
    ]);
    expect(days).toEqual([
      { dayOfWeek: 1, opensAt: "09:00", closesAt: "17:00" },
      { dayOfWeek: 2, ...CLOSED },
      { dayOfWeek: 3, opensAt: "10:00", closesAt: "18:00" },
      { dayOfWeek: 4, ...CLOSED },
      { dayOfWeek: 5, ...CLOSED },
      { dayOfWeek: 6, ...CLOSED },
      { dayOfWeek: 0, ...CLOSED },
    ]);
  });

  it("pracownik nieaktywny nie otwiera dnia", () => {
    const days = aggregateSalonWorkingHours([
      entry({ dayOfWeek: 1 }),
      entry({ dayOfWeek: 6, employeeActive: false }),
      entry({ dayOfWeek: 1, startTime: "07:00", endTime: "21:00", employeeActive: false }),
    ]);
    expect(days.find((d) => d.dayOfWeek === 6)).toEqual({ dayOfWeek: 6, ...CLOSED });
    expect(days.find((d) => d.dayOfWeek === 1)).toEqual({ dayOfWeek: 1, opensAt: "09:00", closesAt: "17:00" });
  });

  it("same nieaktywne grafiki → jak salon bez grafików", () => {
    expect(aggregateSalonWorkingHours([entry({ employeeActive: false })])).toEqual([]);
  });

  it("nakładające się zmiany → najwcześniejszy start i najpóźniejszy koniec", () => {
    const days = aggregateSalonWorkingHours([
      entry({ startTime: "10:00", endTime: "14:00" }),
      entry({ startTime: "08:30", endTime: "12:00" }),
      entry({ startTime: "13:00", endTime: "19:15" }),
    ]);
    expect(days[0]).toEqual({ dayOfWeek: 1, opensAt: "08:30", closesAt: "19:15" });
  });

  it("przerwa między zmianami niewidoczna: 9–12 i 15–18 → 9–18", () => {
    const days = aggregateSalonWorkingHours([
      entry({ startTime: "09:00", endTime: "12:00" }),
      entry({ startTime: "15:00", endTime: "18:00" }),
    ]);
    expect(days[0]).toEqual({ dayOfWeek: 1, opensAt: "09:00", closesAt: "18:00" });
  });

  it("godziny porównywane jako czas, nie tekst: \"9:00\" przed \"10:00\", sekundy obcięte", () => {
    const days = aggregateSalonWorkingHours([
      entry({ startTime: "10:00", endTime: "16:00" }),
      entry({ startTime: "9:00", endTime: "17:30:00" }),
    ]);
    expect(days[0]).toEqual({ dayOfWeek: 1, opensAt: "09:00", closesAt: "17:30" });
  });

  it("wpisy wadliwe pomijane: zły dzień, nieczytelna godzina, koniec nie po starcie", () => {
    expect(
      aggregateSalonWorkingHours([
        entry({ dayOfWeek: 7 }),
        entry({ dayOfWeek: -1 }),
        entry({ dayOfWeek: 1.5 }),
        entry({ startTime: "rano" }),
        entry({ startTime: "09:75" }),
        entry({ endTime: "25:00" }),
        entry({ startTime: "17:00", endTime: "09:00" }),
        entry({ startTime: "12:00", endTime: "12:00" }),
      ]),
    ).toEqual([]);
  });

  it("koniec doby 24:00 dozwolony", () => {
    const days = aggregateSalonWorkingHours([entry({ startTime: "18:00", endTime: "24:00" })]);
    expect(days[0]).toEqual({ dayOfWeek: 1, opensAt: "18:00", closesAt: "24:00" });
  });
});

describe("pomocnicze funkcje godzin pracy", () => {
  it("dayLabel: polskie nazwy dni", () => {
    expect(WEEK_ORDER_FROM_MONDAY.map(dayLabel)).toEqual([
      "Poniedziałek", "Wtorek", "Środa", "Czwartek", "Piątek", "Sobota", "Niedziela",
    ]);
    expect(dayLabel(9)).toBe("");
  });

  it("formatHour: bez zera wiodącego", () => {
    expect(formatHour("09:00")).toBe("9:00");
    expect(formatHour("10:30")).toBe("10:30");
    expect(formatHour("00:00")).toBe("0:00");
  });

  it("weekdayInSalonZone: dzień w strefie Europe/Warsaw, nie UTC", () => {
    // Niedziela 23:30 UTC = poniedziałek 00:30 w Warszawie (czas zimowy).
    expect(weekdayInSalonZone(new Date("2026-11-29T23:30:00Z"))).toBe(1);
    // Poniedziałek 22:30 UTC = wtorek 00:30 w Warszawie (czas letni, UTC+2).
    expect(weekdayInSalonZone(new Date("2026-06-29T22:30:00Z"))).toBe(2);
    expect(weekdayInSalonZone(new Date("2026-12-06T12:00:00Z"))).toBe(0);
  });
});
