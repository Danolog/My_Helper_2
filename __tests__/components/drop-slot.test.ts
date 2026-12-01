/**
 * Czyste reguły przeciągania wizyty w siatce kalendarza (src/components/calendar/drop-slot.ts):
 * slot górnej krawędzi karty z wysokości kursora i miejsca chwytu oraz odmowa upuszczenia,
 * gdy wizyta po przeniesieniu nie mieści się w grafiku, trafia na blokadę albo w przeszłość.
 */
import type { DragEvent } from "react";
import { describe, it, expect } from "vitest";
import {
  canMoveAppointmentTo,
  getDropSlotIndex,
  getDurationMinutes,
  getGrabSlotOffset,
} from "@/components/calendar/drop-slot";
import type { TimeBlock, WorkSchedule } from "@/types/calendar";

const SLOT_PX = 40;
const SLOT_COUNT = 24; // 8:00–20:00 po 30 min
const COLUMN_TOP = 100; // kolumna zaczyna się 100 px od góry okna (przewinięcie, nagłówek)

function rect(top: number): DOMRect {
  return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

/** Kolumna z dwoma slotami (0 i 5) i kartą wizyty, której górna krawędź leży w slocie cardSlot. */
function makeColumn(cardSlot = 4) {
  const column = document.createElement("div");
  column.getBoundingClientRect = () => rect(COLUMN_TOP);
  for (const index of [0, 5]) {
    const slot = document.createElement("div");
    slot.dataset.slotIndex = String(index);
    column.appendChild(slot);
  }
  const card = document.createElement("div");
  card.setAttribute("draggable", "true");
  card.getBoundingClientRect = () => rect(COLUMN_TOP + cardSlot * SLOT_PX);
  const cardText = document.createElement("span");
  card.appendChild(cardText);
  column.appendChild(card);
  const slotEl = (index: number) => column.querySelector<HTMLElement>(`[data-slot-index="${index}"]`)!;
  return { column, card, cardText, slotEl };
}

function dragEvent(currentTarget: Element, target: EventTarget | null, clientY: number): DragEvent<HTMLElement> {
  return { currentTarget, target, clientY } as unknown as DragEvent<HTMLElement>;
}

describe("getDropSlotIndex — granice", () => {
  const { column, card } = makeColumn();
  const at = (y: number, offset = 0) => getDropSlotIndex(dragEvent(column, card, y), SLOT_PX, SLOT_COUNT, offset);

  it("górna krawędź kolumny to slot 0, piksel wyżej to brak slotu", () => {
    expect(at(COLUMN_TOP)).toBe(0);
    expect(at(COLUMN_TOP - 1)).toBeNull();
  });

  it("granica slotów należy do slotu niżej", () => {
    expect(at(COLUMN_TOP + SLOT_PX - 1)).toBe(0);
    expect(at(COLUMN_TOP + SLOT_PX)).toBe(1);
  });

  it("ostatni slot przyjmuje, dolna krawędź kolumny (slotCount · wysokość) już nie", () => {
    expect(at(COLUMN_TOP + SLOT_COUNT * SLOT_PX - 1)).toBe(SLOT_COUNT - 1);
    expect(at(COLUMN_TOP + SLOT_COUNT * SLOT_PX)).toBeNull();
  });

  it("clientY = NaN (zdarzenie bez kursora) daje brak slotu", () => {
    expect(at(Number.NaN)).toBeNull();
  });

  it("element slotu pod kursorem wygrywa z wysokością kursora", () => {
    const { column: c, slotEl } = makeColumn();
    expect(getDropSlotIndex(dragEvent(c, slotEl(5), 0), SLOT_PX, SLOT_COUNT)).toBe(5);
  });

  it("slot z data-slot-index spoza kolumny jest pomijany (liczy się wysokość kursora)", () => {
    const { column: c } = makeColumn();
    const foreign = document.createElement("div");
    foreign.dataset.slotIndex = "7";
    expect(getDropSlotIndex(dragEvent(c, foreign, COLUMN_TOP + 2 * SLOT_PX), SLOT_PX, SLOT_COUNT)).toBe(2);
  });

  it("odejmuje przesunięcie chwytu w obu gałęziach (wysokość kursora i element slotu)", () => {
    const { column: c, slotEl } = makeColumn();
    expect(at(COLUMN_TOP + 5 * SLOT_PX + 10, 1)).toBe(4);
    expect(getDropSlotIndex(dragEvent(c, slotEl(5), 0), SLOT_PX, SLOT_COUNT, 1)).toBe(4);
  });

  it("przesunięcie chwytu, po którym górna krawędź karty wychodzi nad kolumnę, daje brak slotu", () => {
    expect(at(COLUMN_TOP + 10, 1)).toBeNull();
    expect(at(COLUMN_TOP + SLOT_PX + 10, 1)).toBe(0);
  });
});

describe("getGrabSlotOffset — miejsce chwytu karty", () => {
  it("chwyt w pierwszym slocie karty daje 0", () => {
    const { column, card } = makeColumn(4);
    expect(getGrabSlotOffset(dragEvent(column, card, COLUMN_TOP + 4 * SLOT_PX + 10), SLOT_PX)).toBe(0);
  });

  it("chwyt w drugim slocie karty (dolna połowa wizyty 60 min) daje 1, także przez element w karcie", () => {
    const { column, cardText } = makeColumn(4);
    expect(getGrabSlotOffset(dragEvent(column, cardText, COLUMN_TOP + 5 * SLOT_PX + 10), SLOT_PX)).toBe(1);
  });

  it("karta niewyrównana do slotu (10:15): liczą się sloty, w których leżą kursor i krawędź karty", () => {
    const { column, card } = makeColumn(4);
    card.getBoundingClientRect = () => rect(COLUMN_TOP + 4 * SLOT_PX + 20);
    // Kursor 5 px pod krawędzią karty, ale już w slocie 5
    expect(getGrabSlotOffset(dragEvent(column, card, COLUMN_TOP + 5 * SLOT_PX + 5), SLOT_PX)).toBe(1);
  });

  it("bez karty, z kartą spoza kolumny albo bez clientY daje 0", () => {
    const { column, card, slotEl } = makeColumn(4);
    expect(getGrabSlotOffset(dragEvent(column, slotEl(5), COLUMN_TOP + 5 * SLOT_PX), SLOT_PX)).toBe(0);
    const other = makeColumn(4);
    expect(getGrabSlotOffset(dragEvent(column, other.card, COLUMN_TOP + 5 * SLOT_PX), SLOT_PX)).toBe(0);
    expect(getGrabSlotOffset(dragEvent(column, card, Number.NaN), SLOT_PX)).toBe(0);
  });
});

describe("canMoveAppointmentTo — cała wizyta w grafiku, bez blokad, nie w przeszłości", () => {
  const EMP = "emp-1";
  // Pon–pt 9:00–17:00
  const schedule: WorkSchedule[] = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    id: `ws-${dayOfWeek}`,
    employeeId: EMP,
    dayOfWeek,
    startTime: "09:00",
    endTime: "17:00",
    createdAt: new Date(),
  }));
  const block = (start: string, end: string, employeeId = EMP): TimeBlock => ({
    id: `tb-${start}`,
    employeeId,
    startTime: new Date(start),
    endTime: new Date(end),
    blockType: "break",
    reason: null,
    createdAt: new Date(),
  });
  const NOW = new Date("2026-03-03T07:00:00"); // wtorek rano
  const check = (start: string, durationMinutes = 60, extra: Partial<Parameters<typeof canMoveAppointmentTo>[0]> = {}) =>
    canMoveAppointmentTo({
      employeeId: EMP,
      start: new Date(start),
      durationMinutes,
      workSchedules: schedule,
      timeBlocks: [],
      now: NOW,
      ...extra,
    });

  it("wizyta mieszcząca się w godzinach pracy jest przyjęta (koniec równo z końcem grafiku też)", () => {
    expect(check("2026-03-03T09:00:00")).toBe(true);
    expect(check("2026-03-03T16:00:00")).toBe(true);
  });

  it("wizyta 60 min od ostatniego slotu kończy się po godzinach — odmowa", () => {
    expect(check("2026-03-03T16:30:00")).toBe(false);
    expect(check("2026-03-03T16:30:00", 30)).toBe(true);
  });

  it("start przed początkiem grafiku — odmowa", () => {
    expect(check("2026-03-03T08:30:00")).toBe(false);
  });

  it("dzień wolny (brak wpisu w grafiku na ten dzień tygodnia) — odmowa", () => {
    expect(check("2026-03-08T10:00:00")).toBe(false); // niedziela
  });

  it("pracownik bez grafiku: każda godzina i każdy dzień tygodnia", () => {
    expect(check("2026-03-08T19:30:00", 60, { employeeId: "emp-free" })).toBe(true);
  });

  it("wizyta przechodząca przez północ wychodzi poza grafik", () => {
    const late: WorkSchedule[] = [{ ...schedule[1]!, startTime: "09:00", endTime: "23:59" }];
    expect(check("2026-03-03T23:30:00", 60, { workSchedules: late })).toBe(false);
  });

  it("blokada na drugiej połowie wizyty — odmowa, choć pierwszy slot jest wolny", () => {
    expect(check("2026-03-03T14:00:00", 60, { timeBlocks: [block("2026-03-03T14:30:00", "2026-03-03T15:00:00")] })).toBe(false);
  });

  it("blokada stykająca się z wizytą (koniec = start blokady) nie przeszkadza", () => {
    expect(check("2026-03-03T13:00:00", 60, { timeBlocks: [block("2026-03-03T14:00:00", "2026-03-03T15:00:00")] })).toBe(true);
  });

  it("blokada innego pracownika nie przeszkadza", () => {
    expect(check("2026-03-03T14:00:00", 60, { timeBlocks: [block("2026-03-03T14:00:00", "2026-03-03T15:00:00", "emp-2")] })).toBe(true);
  });

  it("nowy start w przeszłości — odmowa; start równo z teraz jest przyjęty", () => {
    const now = new Date("2026-03-03T12:00:00");
    expect(check("2026-03-03T11:30:00", 60, { now })).toBe(false);
    expect(check("2026-03-02T12:00:00", 60, { now })).toBe(false);
    expect(check("2026-03-03T12:00:00", 60, { now })).toBe(true);
  });

  it("wizyta o zerowej długości jest sprawdzana jak minuta (blokada od jej startu odmawia)", () => {
    expect(check("2026-03-03T14:00:00", 0, { timeBlocks: [block("2026-03-03T14:00:00", "2026-03-03T14:30:00")] })).toBe(false);
  });
});

describe("getDurationMinutes", () => {
  it("liczy minuty z Date i z ISO, a koniec nie po starcie daje 0", () => {
    expect(getDurationMinutes({ start: new Date("2026-03-03T10:00:00"), end: new Date("2026-03-03T11:00:00") })).toBe(60);
    expect(getDurationMinutes({ start: "2026-03-03T10:00:00", end: "2026-03-03T10:45:00" })).toBe(45);
    expect(getDurationMinutes({ start: "2026-03-03T10:00:00", end: "2026-03-03T10:00:00" })).toBe(0);
    expect(getDurationMinutes({ start: "zła data", end: "2026-03-03T10:00:00" })).toBe(0);
  });
});
