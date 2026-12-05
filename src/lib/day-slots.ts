/**
 * Wolne godziny jednego pracownika w jednym dniu — jedna reguła dla
 * GET /api/available-slots (rezerwacja online i panel) oraz okienek
 * (pasek „Wolne dziś i jutro”, ekran „Ogłoś okienko”). Dzięki temu okienko
 * pokazane klientowi jest dokładnie tym terminem, który rezerwacja przyjmie.
 *
 * Zasady:
 * - siatka co `SLOT_INTERVAL_MINUTES` od początku zmiany; wizyta musi się
 *   zmieścić przed końcem zmiany;
 * - zajęte przedziały (wizyty, nieobecności) czytane na zegarze salonu
 *   i przycięte do tego dnia; kolizja półotwarta [start, end) jak przy zapisie;
 * - godziny przeszłe (dziś do „teraz” włącznie, dni wsteczne w całości) nie są
 *   wolne. „Dziś” i „teraz” na zegarze salonu, nie procesu.
 *
 * Moduł jest czysty (bez bazy i Reacta).
 */
import { rangesOverlap } from "@/lib/appointment-overlap";
import { dayKeyInSalonZone, minutesOfDayInSalonZone } from "@/lib/salon-clock";

/** Co ile minut zaczyna się kolejny możliwy termin. */
export const SLOT_INTERVAL_MINUTES = 15;

const MINUTES_PER_DAY = 24 * 60;

/** Przedział w minutach od północy dnia na zegarze salonu, [start, end). */
export interface MinuteRange {
  start: number;
  end: number;
}

export interface DaySlot {
  /** "HH:MM" na zegarze salonu. */
  time: string;
  available: boolean;
}

/** Minuty od północy → "HH:MM". */
export function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

/** "HH:MM" z grafiku → minuty od północy (brak części = 0). */
export function scheduleTimeMinutes(value: string): number {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

/**
 * Chwile [start, end) → minuty dnia `dayKey` na zegarze salonu. Początek przed
 * tym dniem = 0, koniec po nim = koniec doby.
 */
export function busyRangeOnDay(dayKey: string, start: Date, end: Date): MinuteRange {
  return {
    start: dayKeyInSalonZone(start) === dayKey ? minutesOfDayInSalonZone(start) : 0,
    end: dayKeyInSalonZone(end) === dayKey ? minutesOfDayInSalonZone(end) : MINUTES_PER_DAY,
  };
}

export interface DaySlotsInput {
  /** Dzień `YYYY-MM-DD` w strefie salonu. */
  dayKey: string;
  /** Długość wizyty w minutach (dodatnia). */
  duration: number;
  /** Zmiana pracownika tego dnia, "HH:MM". */
  shift: { startTime: string; endTime: string };
  /** Zajęte przedziały tego dnia (`busyRangeOnDay`). */
  busy: readonly MinuteRange[];
  now?: Date;
}

/** Wszystkie terminy siatki tego dnia z informacją, czy są wolne. */
export function buildDaySlots({ dayKey, duration, shift, busy, now = new Date() }: DaySlotsInput): DaySlot[] {
  const workStart = scheduleTimeMinutes(shift.startTime);
  const workEnd = scheduleTimeMinutes(shift.endTime);
  const todayKey = dayKeyInSalonZone(now);
  const isPastDay = dayKey < todayKey;
  const isToday = dayKey === todayKey;
  const nowMinutes = minutesOfDayInSalonZone(now);

  const slots: DaySlot[] = [];
  for (let slotStart = workStart; slotStart + duration <= workEnd; slotStart += SLOT_INTERVAL_MINUTES) {
    const slotEnd = slotStart + duration;
    const isPast = isPastDay || (isToday && slotStart <= nowMinutes);
    const isBlocked = isPast || busy.some((range) => rangesOverlap(slotStart, slotEnd, range.start, range.end));
    slots.push({ time: formatMinutes(slotStart), available: !isBlocked });
  }
  return slots;
}
