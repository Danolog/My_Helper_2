/**
 * Wolne godziny dnia (`src/lib/day-slots.ts`) — wspólna reguła rezerwacji
 * online i okienek: siatka co 15 minut, przeszłość na zegarze salonu,
 * kolizja półotwarta [start, end) i przycięcie zajętości do doby salonu.
 */
import { describe, expect, it } from "vitest";
import { buildDaySlots, busyRangeOnDay, formatMinutes, scheduleTimeMinutes, SLOT_INTERVAL_MINUTES } from "@/lib/day-slots";

const SHIFT = { startTime: "09:00", endTime: "11:00" };
// 2026-12-05 06:00 w Warszawie (CET, UTC+1) — przed zmianą.
const EARLY_MORNING = new Date("2026-12-05T05:00:00Z");

describe("formatMinutes / scheduleTimeMinutes", () => {
  it("zamienia minuty na HH:MM i z powrotem", () => {
    expect(formatMinutes(0)).toBe("00:00");
    expect(formatMinutes(9 * 60 + 5)).toBe("09:05");
    expect(scheduleTimeMinutes("17:30")).toBe(17 * 60 + 30);
    expect(scheduleTimeMinutes("8")).toBe(8 * 60);
  });
});

describe("buildDaySlots", () => {
  it("siatka co 15 minut, wizyta musi się zmieścić przed końcem zmiany", () => {
    const slots = buildDaySlots({ dayKey: "2026-12-06", duration: 60, shift: SHIFT, busy: [], now: EARLY_MORNING });
    expect(SLOT_INTERVAL_MINUTES).toBe(15);
    expect(slots.map((s) => s.time)).toEqual(["09:00", "09:15", "09:30", "09:45", "10:00"]);
    expect(slots.every((s) => s.available)).toBe(true);
  });

  it("kolizja półotwarta: wizyta kończąca się o 10:00 nie blokuje 10:00", () => {
    const slots = buildDaySlots({
      dayKey: "2026-12-06",
      duration: 30,
      shift: SHIFT,
      busy: [{ start: 9 * 60, end: 10 * 60 }],
      now: EARLY_MORNING,
    });
    const free = slots.filter((s) => s.available).map((s) => s.time);
    expect(free).toEqual(["10:00", "10:15", "10:30"]);
  });

  it("dziś: godziny do „teraz” włącznie nie są wolne (zegar salonu)", () => {
    // 09:15 w Warszawie = 08:15Z.
    const now = new Date("2026-12-05T08:15:00Z");
    const slots = buildDaySlots({ dayKey: "2026-12-05", duration: 30, shift: SHIFT, busy: [], now });
    expect(slots.filter((s) => s.available).map((s) => s.time)).toEqual(["09:30", "09:45", "10:00", "10:15", "10:30"]);
  });

  it("dzień wsteczny: nic nie jest wolne", () => {
    const slots = buildDaySlots({ dayKey: "2026-12-04", duration: 30, shift: SHIFT, busy: [], now: EARLY_MORNING });
    expect(slots.some((s) => s.available)).toBe(false);
  });

  it("wizyta dłuższa niż zmiana: brak terminów", () => {
    expect(buildDaySlots({ dayKey: "2026-12-06", duration: 180, shift: SHIFT, busy: [], now: EARLY_MORNING })).toEqual([]);
  });
});

describe("busyRangeOnDay", () => {
  it("chwile w tym samym dniu → minuty na zegarze salonu", () => {
    // 13:00–14:00 w Warszawie zimą = 12:00–13:00Z.
    expect(busyRangeOnDay("2026-12-06", new Date("2026-12-06T12:00:00Z"), new Date("2026-12-06T13:00:00Z"))).toEqual({
      start: 13 * 60,
      end: 14 * 60,
    });
  });

  it("urlop przez kilka dni: przycięty do całej doby", () => {
    expect(busyRangeOnDay("2026-12-06", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-10T00:00:00Z"))).toEqual({
      start: 0,
      end: 24 * 60,
    });
  });

  it("przełom dnia: 23:30Z to już następny dzień w Warszawie", () => {
    // 2026-12-05 23:30Z = 2026-12-06 00:30 w Warszawie.
    const range = busyRangeOnDay("2026-12-06", new Date("2026-12-05T23:30:00Z"), new Date("2026-12-06T00:30:00Z"));
    expect(range).toEqual({ start: 30, end: 90 });
  });
});
