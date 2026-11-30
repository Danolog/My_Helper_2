/**
 * Reguły szybkiego dodawania wspólne dla siatki dnia i tygodnia (recenzja PR #580):
 * przeszłe sloty, godziny pracy i lista pracowników, którzy mają slot wolny.
 */
import { describe, it, expect } from "vitest";
import {
  getFreeEmployeeIds,
  isSlotPast,
  isWithinWorkingHours,
} from "@/components/calendar/slot-availability";
import type { CalendarEvent, TimeBlock, WorkSchedule } from "@/types/calendar";

const at = (iso: string) => new Date(iso);

function schedule(employeeId: string, dayOfWeek: number, startTime: string, endTime: string): WorkSchedule {
  return { id: `ws-${employeeId}-${dayOfWeek}`, employeeId, dayOfWeek, startTime, endTime, createdAt: new Date() };
}

function event(
  employeeId: string,
  startIso: string,
  endIso: string,
  status: CalendarEvent["appointment"]["status"] = "scheduled"
): CalendarEvent {
  const start = at(startIso);
  const end = at(endIso);
  return {
    id: `ev-${employeeId}-${startIso}`,
    title: "Strzyżenie",
    start,
    end,
    employeeId,
    employeeColor: "#3b82f6",
    appointment: {
      id: "apt",
      salonId: "salon-1",
      clientId: "client-1",
      employeeId,
      serviceId: "service-1",
      startTime: start,
      endTime: end,
      status,
      notes: null,
      depositAmount: null,
      depositPaid: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      client: null,
    },
  };
}

function block(employeeId: string, startIso: string, endIso: string): TimeBlock {
  return {
    id: "b",
    employeeId,
    startTime: at(startIso),
    endTime: at(endIso),
    blockType: "break",
    reason: null,
    createdAt: new Date(),
  };
}

describe("isSlotPast", () => {
  const today = at("2026-03-03T10:40:00");

  it("slot przyszły i bieżący nie są przeszłe", () => {
    expect(isSlotPast(at("2026-03-03T11:00:00"), 30, today, today)).toBe(false);
    expect(isSlotPast(at("2026-03-03T10:30:00"), 30, today, today)).toBe(false);
    expect(isSlotPast(at("2026-03-04T08:00:00"), 30, today, today)).toBe(false);
  });

  it("slot zakończony dziś jest przeszły, także gdy kończy się dokładnie teraz", () => {
    expect(isSlotPast(at("2026-03-03T10:00:00"), 30, today, today)).toBe(true);
    expect(isSlotPast(at("2026-03-03T10:10:00"), 30, today, today)).toBe(true);
    expect(isSlotPast(at("2026-03-03T10:10:00"), 31, today, today)).toBe(false);
  });

  it("dzień wcześniejszy niż dziś jest przeszły, nawet gdy zegar jeszcze go nie minął", () => {
    // useToday() po północy, a odczyt „teraz” starszy: dzień rozstrzyga sam
    const staleNow = at("2026-03-02T23:50:00");
    expect(isSlotPast(at("2026-03-02T23:45:00"), 30, at("2026-03-03T00:00:00"), staleNow)).toBe(true);
  });
});

describe("isWithinWorkingHours", () => {
  const ws = [schedule("e1", 2, "09:00", "17:00")]; // wtorek

  it("bez grafiku: bez ograniczeń", () => {
    expect(isWithinWorkingHours("e2", at("2026-03-03T06:00:00"), ws)).toBe(true);
  });

  it("granice [start, end)", () => {
    expect(isWithinWorkingHours("e1", at("2026-03-03T08:30:00"), ws)).toBe(false);
    expect(isWithinWorkingHours("e1", at("2026-03-03T09:00:00"), ws)).toBe(true);
    expect(isWithinWorkingHours("e1", at("2026-03-03T16:30:00"), ws)).toBe(true);
    expect(isWithinWorkingHours("e1", at("2026-03-03T17:00:00"), ws)).toBe(false);
  });

  it("dzień bez wpisu w grafiku to dzień wolny", () => {
    expect(isWithinWorkingHours("e1", at("2026-03-02T10:00:00"), ws)).toBe(false);
  });
});

describe("getFreeEmployeeIds", () => {
  const base = {
    employeeIds: ["e1", "e2", "e3"],
    slotStart: at("2026-03-03T10:00:00"),
    slotDurationMinutes: 30,
    events: [] as CalendarEvent[],
    timeBlocks: [] as TimeBlock[],
    workSchedules: [] as WorkSchedule[],
  };

  it("wszyscy wolni, w podanej kolejności", () => {
    expect(getFreeEmployeeIds(base)).toEqual(["e1", "e2", "e3"]);
  });

  it("wizyta, blokada i godziny pracy wykluczają tylko swojego pracownika", () => {
    expect(
      getFreeEmployeeIds({
        ...base,
        events: [event("e1", "2026-03-03T09:30:00", "2026-03-03T10:15:00")],
        timeBlocks: [block("e2", "2026-03-03T10:20:00", "2026-03-03T11:00:00")],
        workSchedules: [schedule("e3", 2, "12:00", "20:00")],
      })
    ).toEqual([]);
  });

  it("granice półotwarte: wizyta kończąca się na starcie slotu i blokada od jego końca nie zajmują", () => {
    expect(
      getFreeEmployeeIds({
        ...base,
        events: [event("e1", "2026-03-03T09:00:00", "2026-03-03T10:00:00")],
        timeBlocks: [block("e2", "2026-03-03T10:30:00", "2026-03-03T11:00:00")],
      })
    ).toEqual(["e1", "e2", "e3"]);
  });

  it("anulowana wizyta nie trzyma terminu", () => {
    expect(
      getFreeEmployeeIds({
        ...base,
        employeeIds: ["e1"],
        events: [event("e1", "2026-03-03T10:00:00", "2026-03-03T11:00:00", "cancelled")],
      })
    ).toEqual(["e1"]);
  });

  it("wizyta niepokazanego pracownika nie zajmuje slotu pokazanych", () => {
    expect(
      getFreeEmployeeIds({
        ...base,
        employeeIds: ["e1"],
        events: [event("e9", "2026-03-03T10:00:00", "2026-03-03T11:00:00")],
      })
    ).toEqual(["e1"]);
  });

  it("brak pokazanych pracowników: nikt wolny", () => {
    expect(getFreeEmployeeIds({ ...base, employeeIds: [] })).toEqual([]);
  });
});
