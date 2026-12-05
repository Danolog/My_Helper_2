/**
 * Domyślny tydzień pracy i nazwy dni — jedno źródło dla grafiku w panelu
 * (`employees/[id]/schedule`) i ekranu „Godziny” kreatora. Indeks dnia jak
 * w API i `Date.getDay()`: 0 = niedziela … 6 = sobota.
 */

export const DAY_NAMES = [
  "Niedziela",
  "Poniedziałek",
  "Wtorek",
  "Środa",
  "Czwartek",
  "Piątek",
  "Sobota",
];

export interface DaySchedule {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isDayOff: boolean;
}

/** Pn–pt 9–17, sobota 9–14, niedziela wolna. */
export const DEFAULT_SCHEDULE: DaySchedule[] = [
  { dayOfWeek: 0, startTime: "09:00", endTime: "17:00", isDayOff: true },
  { dayOfWeek: 1, startTime: "09:00", endTime: "17:00", isDayOff: false },
  { dayOfWeek: 2, startTime: "09:00", endTime: "17:00", isDayOff: false },
  { dayOfWeek: 3, startTime: "09:00", endTime: "17:00", isDayOff: false },
  { dayOfWeek: 4, startTime: "09:00", endTime: "17:00", isDayOff: false },
  { dayOfWeek: 5, startTime: "09:00", endTime: "17:00", isDayOff: false },
  { dayOfWeek: 6, startTime: "09:00", endTime: "14:00", isDayOff: false },
];
