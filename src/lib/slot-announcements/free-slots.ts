/**
 * Wolne terminy salonu w najbliższych dniach — dane paska „Wolne dziś i jutro”
 * na stronie salonu i ekranu „Ogłoś okienko” w panelu.
 *
 * Dla każdego pracownika i dnia liczymy wolne godziny tą samą regułą co
 * rezerwacja online (`buildDaySlots`, `src/lib/day-slots.ts`): siatka co
 * 15 minut w godzinach zmiany, bez godzin przeszłych na zegarze salonu i bez
 * kolizji z wizytami i nieobecnościami. Dzień bez zmiany = pracownik nie
 * pracuje (jak w GET /api/available-slots). Godzina jest wolna w salonie, gdy
 * jest wolna u co najmniej jednego pracownika; link do niej wskazuje
 * pierwszego takiego pracownika (kolejność z wejścia).
 *
 * Moduł jest czysty (bez bazy i Reacta): dane czyta
 * `src/lib/server/free-slots.ts`.
 */
import { buildDaySlots, busyRangeOnDay, scheduleTimeMinutes } from "@/lib/day-slots";
import { addDaysToDayKey, dayKeyInSalonZone, weekdayOfDayKey } from "@/lib/salon-clock";

/** Pasek na stronie salonu: dziś i jutro. */
export const PUBLIC_BAR_DAYS = 2;

/** Ekran „Ogłoś okienko”: dziś, jutro i pojutrze. */
export const ANNOUNCEMENT_DAYS = 3;

/** Ile godzin na dzień pokazuje pasek na stronie salonu (najwcześniejsze). */
export const PUBLIC_BAR_MAX_SLOTS_PER_DAY = 6;

export interface EmployeeShift {
  /** Konwencja getDay: 0 = niedziela. */
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface BusyInterval {
  startTime: Date;
  endTime: Date;
}

export interface EmployeeAvailability {
  id: string;
  /**
   * Długość wizyty w minutach u tego pracownika: wybranej usługi albo — przy
   * „dowolnej, która się zmieści” — najkrótszej z jego usług.
   */
  duration: number;
  shifts: readonly EmployeeShift[];
  /** Wizyty (bez odwołanych) i nieobecności tego pracownika w badanych dniach. */
  busy: readonly BusyInterval[];
}

export interface FreeSlot {
  /** "HH:MM" na zegarze salonu. */
  time: string;
  /** Pierwszy pracownik, u którego ta godzina jest wolna. */
  employeeId: string;
}

export interface FreeDay {
  /** `YYYY-MM-DD` w strefie salonu. */
  date: string;
  slots: FreeSlot[];
}

/** Kolejne dni od dziś (strefa salonu), `count` sztuk. */
export function upcomingDayKeys(count: number, now: Date = new Date()): string[] {
  const today = dayKeyInSalonZone(now);
  return Array.from({ length: count }, (_, i) => addDaysToDayKey(today, i));
}

/**
 * Zmiana pracownika w danym dniu tygodnia. Przy kilku wpisach na jeden dzień
 * bierzemy najwcześniejszy — panel zapisuje jedną zmianę na dzień, więc
 * w praktyce to ten sam wpis, który czyta rezerwacja.
 */
function shiftForWeekday(shifts: readonly EmployeeShift[], weekday: number): EmployeeShift | null {
  let found: EmployeeShift | null = null;
  for (const shift of shifts) {
    if (shift.dayOfWeek !== weekday) continue;
    if (!found || scheduleTimeMinutes(shift.startTime) < scheduleTimeMinutes(found.startTime)) found = shift;
  }
  return found;
}

export interface FreeSlotsInput {
  days: readonly string[];
  employees: readonly EmployeeAvailability[];
  now?: Date;
}

/** Wolne godziny salonu dzień po dniu, od najwcześniejszej. */
export function computeFreeDays({ days, employees, now = new Date() }: FreeSlotsInput): FreeDay[] {
  return days.map((date) => {
    const weekday = weekdayOfDayKey(date);
    const byTime = new Map<string, string>();
    for (const employee of employees) {
      const { duration } = employee;
      if (!Number.isFinite(duration) || duration <= 0) continue;
      const shift = shiftForWeekday(employee.shifts, weekday);
      if (!shift) continue;
      const busy = employee.busy.map((b) => busyRangeOnDay(date, b.startTime, b.endTime));
      for (const slot of buildDaySlots({ dayKey: date, duration, shift, busy, now })) {
        if (slot.available && !byTime.has(slot.time)) byTime.set(slot.time, employee.id);
      }
    }
    const slots = [...byTime.entries()]
      .map(([time, employeeId]) => ({ time, employeeId }))
      .sort((a, b) => a.time.localeCompare(b.time));
    return { date, slots };
  });
}

/** Pasek: najwyżej `limit` najwcześniejszych godzin na dzień. */
export function limitSlotsPerDay(days: readonly FreeDay[], limit: number): FreeDay[] {
  return days.map((day) => ({ date: day.date, slots: day.slots.slice(0, limit) }));
}

/** Czy w którymkolwiek dniu jest wolna godzina (inaczej pasek znika). */
export function hasAnyFreeSlot(days: readonly FreeDay[]): boolean {
  return days.some((day) => day.slots.length > 0);
}
