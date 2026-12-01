/**
 * Czy termin wizyty mieści się w grafiku pracownika (`work_schedules`).
 *
 * Grafik to godziny ściennego zegara salonu („09:00”–„17:00” w dniu tygodnia),
 * więc termin czytamy na zegarze salonu (Europe/Warsaw, `@/lib/salon-clock`),
 * a nie procesu — serwer działa w UTC. Dla pracownika z grafikiem te same
 * zasady co w wolnych terminach (GET /api/available-slots): dzień bez zmiany
 * = dzień wolny, cała wizyta [start, end) w godzinach jednej zmiany tego dnia.
 *
 * Pracownik bez żadnego wpisu grafiku nie ma ograniczeń — tak jak siatka
 * kalendarza (`canMoveAppointmentTo`) i zapis nowej wizyty: salon, który nie
 * ustawił grafików, dalej przenosi wizyty. Tu zasady różnią się od
 * available-slots, które taki dzień traktuje jako wolny.
 *
 * Moduł jest czysty (bez bazy i Reacta). Nieobecności (`time_blocks`) sprawdza
 * trasa osobno (`overlapsRange`, komunikat z `@/lib/time-block-conflict`).
 */
import {
  addDaysToDayKey,
  dayKeyInSalonZone,
  minutesOfDayInSalonZone,
  salonDayStart,
  weekdayOfDayKey,
} from "@/lib/salon-clock";
import { formatHour, scheduleTimeToMinutes } from "@/lib/salon-working-hours";

/** Odpowiedź dla dnia bez zmiany — ten sam tekst w wolnych terminach i przy przeniesieniu. */
export const EMPLOYEE_DAY_OFF_MESSAGE = "Pracownik nie pracuje w tym dniu";

const MINUTES_PER_DAY = 24 * 60;
const MS_PER_MINUTE = 60_000;

/** Wpis grafiku pracownika w kształcie wiersza `work_schedules`. */
export interface WorkShift {
  /** Konwencja getDay: 0 = niedziela. */
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export type WorkScheduleFit =
  | { fits: true }
  | { fits: false; reason: "day_off" }
  /** `shifts` — zmiany tego dnia, do komunikatu (od najwcześniejszej). */
  | { fits: false; reason: "outside_hours"; shifts: readonly { startTime: string; endTime: string }[] };

/** Termin poza grafikiem: dzień wolny albo poza godzinami zmian. */
export type WorkScheduleConflict = Exclude<WorkScheduleFit, { fits: true }>;

interface ParsedShift {
  startTime: string;
  endTime: string;
  start: number;
  end: number;
}

/**
 * Koniec wizyty w minutach od północy dnia `dayKey` na zegarze salonu.
 * Północ następnego dnia = 1440 (koniec doby). Koniec jeszcze później
 * (wizyta przez północ) = nieskończoność: grafik nie ma zmian przez północ.
 * Niepełna minuta zaokrąglona w górę, żeby 17:00:30 nie mieściło się w „do 17:00”.
 */
function endMinutesOnDay(end: Date, dayKey: string): number {
  if (dayKeyInSalonZone(end) === dayKey) {
    const partialMinute = end.getTime() % MS_PER_MINUTE !== 0 ? 1 : 0;
    return minutesOfDayInSalonZone(end) + partialMinute;
  }
  return end.getTime() === salonDayStart(addDaysToDayKey(dayKey, 1)).getTime()
    ? MINUTES_PER_DAY
    : Number.POSITIVE_INFINITY;
}

/** Zmiany dnia tygodnia z czytelnymi godzinami (koniec po początku), od najwcześniejszej. */
function shiftsOfDay(shifts: readonly WorkShift[], weekday: number): ParsedShift[] {
  const parsed: ParsedShift[] = [];
  for (const shift of shifts) {
    if (shift.dayOfWeek !== weekday) continue;
    const start = scheduleTimeToMinutes(shift.startTime);
    const end = scheduleTimeToMinutes(shift.endTime);
    if (start === null || end === null || end <= start) continue;
    parsed.push({ startTime: shift.startTime, endTime: shift.endTime, start, end });
  }
  return parsed.sort((a, b) => a.start - b.start);
}

/**
 * Wynik sprawdzenia terminu [start, end) wobec wszystkich wpisów grafiku
 * jednego pracownika (wszystkie dni tygodnia — pusty grafik = brak ograniczeń).
 */
export function checkWorkScheduleFit(shifts: readonly WorkShift[], start: Date, end: Date): WorkScheduleFit {
  if (shifts.length === 0) return { fits: true };

  const dayKey = dayKeyInSalonZone(start);
  const dayShifts = shiftsOfDay(shifts, weekdayOfDayKey(dayKey));
  if (dayShifts.length === 0) return { fits: false, reason: "day_off" };

  const startMinutes = minutesOfDayInSalonZone(start);
  const endMinutes = endMinutesOnDay(end, dayKey);
  if (dayShifts.some((s) => s.start <= startMinutes && endMinutes <= s.end)) return { fits: true };

  return {
    fits: false,
    reason: "outside_hours",
    shifts: dayShifts.map(({ startTime, endTime }) => ({ startTime, endTime })),
  };
}

/** Polski komunikat dla panelu przy terminie poza grafikiem. */
export function workScheduleConflictMessage(fit: WorkScheduleConflict): string {
  if (fit.reason === "day_off") return `${EMPLOYEE_DAY_OFF_MESSAGE}. Wybierz inny dzień`;
  const hours = fit.shifts.map((s) => `${formatHour(s.startTime)}–${formatHour(s.endTime)}`).join(", ");
  return `Termin wykracza poza godziny pracy pracownika (${hours}). Wybierz inną godzinę`;
}
