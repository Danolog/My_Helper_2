/**
 * Wolne terminy salonu w najbliższych dniach (pasek „Wolne dziś i jutro”,
 * „Ogłoś okienko”): `src/lib/slot-announcements/free-slots.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  ANNOUNCEMENT_DAYS,
  computeFreeDays,
  hasAnyFreeSlot,
  limitSlotsPerDay,
  PUBLIC_BAR_DAYS,
  upcomingDayKeys,
  type EmployeeAvailability,
} from "@/lib/slot-announcements/free-slots";

// Sobota 2026-12-05, 06:00 w Warszawie (05:00Z). 2026-12-06 to niedziela.
const NOW = new Date("2026-12-05T05:00:00Z");
const SAT = "2026-12-05";
const SUN = "2026-12-06";

function employee(id: string, overrides: Partial<EmployeeAvailability> = {}): EmployeeAvailability {
  return {
    id,
    duration: 60,
    // 6 = sobota, 0 = niedziela
    shifts: [
      { dayOfWeek: 6, startTime: "09:00", endTime: "11:00" },
      { dayOfWeek: 0, startTime: "10:00", endTime: "12:00" },
    ],
    busy: [],
    ...overrides,
  };
}

describe("upcomingDayKeys", () => {
  it("dziś i kolejne dni w strefie salonu", () => {
    expect(PUBLIC_BAR_DAYS).toBe(2);
    expect(ANNOUNCEMENT_DAYS).toBe(3);
    expect(upcomingDayKeys(3, NOW)).toEqual([SAT, SUN, "2026-12-07"]);
  });

  it("przełom dnia: 23:30Z to już następny dzień w Warszawie", () => {
    expect(upcomingDayKeys(2, new Date("2026-12-05T23:30:00Z"))).toEqual([SUN, "2026-12-07"]);
  });

  it("przełom dnia latem (UTC+2): 22:30Z to następny dzień", () => {
    expect(upcomingDayKeys(1, new Date("2026-07-10T22:30:00Z"))).toEqual(["2026-07-11"]);
  });
});

describe("computeFreeDays", () => {
  it("wolne godziny pracownika dzień po dniu (siatka 15 min, wizyta się mieści)", () => {
    const days = computeFreeDays({ days: [SAT, SUN], employees: [employee("e1")], now: NOW });
    expect(days).toEqual([
      {
        date: SAT,
        slots: ["09:00", "09:15", "09:30", "09:45", "10:00"].map((time) => ({ time, employeeId: "e1" })),
      },
      {
        date: SUN,
        slots: ["10:00", "10:15", "10:30", "10:45", "11:00"].map((time) => ({ time, employeeId: "e1" })),
      },
    ]);
  });

  it("wizyty i nieobecności zajmują godziny (kolizja półotwarta)", () => {
    // Sobota 09:00–10:00 w Warszawie = 08:00–09:00Z.
    const busy = [{ startTime: new Date("2026-12-05T08:00:00Z"), endTime: new Date("2026-12-05T09:00:00Z") }];
    const [sat] = computeFreeDays({ days: [SAT], employees: [employee("e1", { busy })], now: NOW });
    expect(sat!.slots.map((s) => s.time)).toEqual(["10:00"]);
  });

  it("dzień bez zmiany = pracownik nie pracuje", () => {
    const [mon] = computeFreeDays({ days: ["2026-12-07"], employees: [employee("e1")], now: NOW });
    expect(mon).toEqual({ date: "2026-12-07", slots: [] });
  });

  it("dziś: godziny przeszłe na zegarze salonu znikają", () => {
    // 09:40 w Warszawie.
    const now = new Date("2026-12-05T08:40:00Z");
    const [sat] = computeFreeDays({ days: [SAT], employees: [employee("e1")], now });
    expect(sat!.slots.map((s) => s.time)).toEqual(["09:45", "10:00"]);
  });

  it("brak wolnych: grafik pełny — puste dni i hasAnyFreeSlot = false", () => {
    const busy = [{ startTime: new Date("2026-12-04T00:00:00Z"), endTime: new Date("2026-12-08T00:00:00Z") }];
    const days = computeFreeDays({ days: [SAT, SUN], employees: [employee("e1", { busy })], now: NOW });
    expect(days.every((d) => d.slots.length === 0)).toBe(true);
    expect(hasAnyFreeSlot(days)).toBe(false);
  });

  it("brak pracowników: puste dni", () => {
    expect(computeFreeDays({ days: [SAT], employees: [], now: NOW })).toEqual([{ date: SAT, slots: [] }]);
  });

  it("godzina wolna u dowolnego pracownika; link wskazuje pierwszego wolnego", () => {
    // e1 zajęty 09:00–10:00 (08:00–09:00Z), e2 pracuje tylko 09:00–10:00.
    const busyE1 = [{ startTime: new Date("2026-12-05T08:00:00Z"), endTime: new Date("2026-12-05T09:00:00Z") }];
    const e2 = employee("e2", { shifts: [{ dayOfWeek: 6, startTime: "09:00", endTime: "10:00" }] });
    const [sat] = computeFreeDays({ days: [SAT], employees: [employee("e1", { busy: busyE1 }), e2], now: NOW });
    expect(sat!.slots).toEqual([
      { time: "09:00", employeeId: "e2" },
      { time: "10:00", employeeId: "e1" },
    ]);
  });

  it("długość wizyty u pracownika decyduje, co się mieści", () => {
    const [sat] = computeFreeDays({ days: [SAT], employees: [employee("e1", { duration: 120 })], now: NOW });
    expect(sat!.slots.map((s) => s.time)).toEqual(["09:00"]);
  });

  it("niepoprawna długość (0) — pracownik pominięty", () => {
    const [sat] = computeFreeDays({ days: [SAT], employees: [employee("e1", { duration: 0 })], now: NOW });
    expect(sat!.slots).toEqual([]);
  });

  it("kilka zmian jednego dnia: brana najwcześniejsza", () => {
    const e = employee("e1", {
      shifts: [
        { dayOfWeek: 6, startTime: "15:00", endTime: "16:00" },
        { dayOfWeek: 6, startTime: "09:00", endTime: "10:00" },
      ],
    });
    const [sat] = computeFreeDays({ days: [SAT], employees: [e], now: NOW });
    expect(sat!.slots.map((s) => s.time)).toEqual(["09:00"]);
  });
});

describe("limitSlotsPerDay", () => {
  it("zostawia najwcześniejsze godziny", () => {
    const days = computeFreeDays({ days: [SAT], employees: [employee("e1")], now: NOW });
    expect(limitSlotsPerDay(days, 2)[0]!.slots.map((s) => s.time)).toEqual(["09:00", "09:15"]);
    expect(hasAnyFreeSlot(days)).toBe(true);
  });
});
