/**
 * Godziny pracy salonu na wizytówce w portalu klienta, wyliczane z grafików
 * pracowników (`work_schedules`) — salon nie ma osobnego pola na godziny.
 *
 * Zasady (decyzja COO):
 * - liczą się wyłącznie grafiki aktywnych pracowników;
 * - dzień = najwcześniejszy start – najpóźniejszy koniec ze wszystkich zmian
 *   tego dnia; przerwy między zmianami nie są pokazywane;
 * - salon bez żadnego grafiku → pusta lista (sekcja ukryta, bez „zamknięte”);
 * - dzień bez zmian, gdy salon ma grafiki w inne dni → dzień zamknięty.
 *
 * Moduł jest czysty (bez bazy i Reacta): używa go trasa
 * GET /api/salons/[id] i komponent wizytówki.
 */

/** Strefa salonów — ta sama, której używają przypomnienia i zadatki. */
export const SALON_TIME_ZONE = "Europe/Warsaw";

/** Wpis grafiku potrzebny do agregacji — bez identyfikatorów pracownika. */
export interface WorkScheduleEntry {
  /** Konwencja schematu i Date.getDay(): 0 = niedziela, 1 = poniedziałek, …, 6 = sobota. */
  dayOfWeek: number;
  /** "HH:MM" (dopuszczalne też "H:MM" i sekundy "HH:MM:SS"). */
  startTime: string;
  endTime: string;
  employeeActive: boolean;
}

/** Zagregowany dzień tygodnia. `opensAt`/`closesAt` = null → salon zamknięty. */
export interface WorkingDay {
  dayOfWeek: number;
  opensAt: string | null;
  closesAt: string | null;
}

/** Kolejność wyświetlania: od poniedziałku do niedzieli (polska konwencja). */
export const WEEK_ORDER_FROM_MONDAY = [1, 2, 3, 4, 5, 6, 0] as const;

const DAY_LABELS: Readonly<Record<number, string>> = {
  0: "Niedziela",
  1: "Poniedziałek",
  2: "Wtorek",
  3: "Środa",
  4: "Czwartek",
  5: "Piątek",
  6: "Sobota",
};

const MINUTES_PER_HOUR = 60;
/** Koniec doby „24:00” jest dozwolony jako koniec zmiany. */
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const TIME_PATTERN = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

export function dayLabel(dayOfWeek: number): string {
  return DAY_LABELS[dayOfWeek] ?? "";
}

/**
 * "09:00" → 540. Nieczytelna godzina → null (wpis pomijany, nie psuje dnia).
 * Wspólne z kontrolą terminu wizyty w grafiku (`@/lib/work-schedule-fit`).
 */
export function scheduleTimeToMinutes(time: string): number | null {
  const match = TIME_PATTERN.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes >= MINUTES_PER_HOUR) return null;
  const total = hours * MINUTES_PER_HOUR + minutes;
  return total <= MINUTES_PER_DAY ? total : null;
}

function fromMinutes(total: number): string {
  const hours = Math.floor(total / MINUTES_PER_HOUR);
  const minutes = total % MINUTES_PER_HOUR;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/**
 * Grafiki zespołu → 7 dni od poniedziałku albo pusta lista, gdy salon nie ma
 * żadnego użytecznego grafiku. Pomijane są wpisy nieaktywnych pracowników,
 * dni spoza 0–6, nieczytelne godziny i zmiany kończące się nie później niż
 * się zaczynają (grafik nie ma zmian przez północ).
 */
export function aggregateSalonWorkingHours(entries: readonly WorkScheduleEntry[]): WorkingDay[] {
  const spanByDay = new Map<number, { start: number; end: number }>();

  for (const entry of entries) {
    if (!entry.employeeActive) continue;
    if (!Number.isInteger(entry.dayOfWeek) || !(entry.dayOfWeek in DAY_LABELS)) continue;
    const start = scheduleTimeToMinutes(entry.startTime);
    const end = scheduleTimeToMinutes(entry.endTime);
    if (start === null || end === null || end <= start) continue;

    const span = spanByDay.get(entry.dayOfWeek);
    if (span) {
      span.start = Math.min(span.start, start);
      span.end = Math.max(span.end, end);
    } else {
      spanByDay.set(entry.dayOfWeek, { start, end });
    }
  }

  if (spanByDay.size === 0) return [];

  return WEEK_ORDER_FROM_MONDAY.map((dayOfWeek) => {
    const span = spanByDay.get(dayOfWeek);
    return span
      ? { dayOfWeek, opensAt: fromMinutes(span.start), closesAt: fromMinutes(span.end) }
      : { dayOfWeek, opensAt: null, closesAt: null };
  });
}

/** Godzina do wyświetlenia po polsku: "09:00" → "9:00". */
export function formatHour(time: string): string {
  return time.replace(/^0(\d:)/, "$1");
}

const WEEKDAY_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: SALON_TIME_ZONE, weekday: "short" });
const SHORT_WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Dzień tygodnia (konwencja getDay) w strefie salonu, a nie przeglądarki —
 * klientka za granicą widzi jako „dziś” dzień, który trwa w salonie.
 */
export function weekdayInSalonZone(date: Date): number {
  return SHORT_WEEKDAY_INDEX[WEEKDAY_FORMAT.format(date)] ?? date.getDay();
}

const CLOCK_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: SALON_TIME_ZONE,
  hourCycle: "h23",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});
const MS_PER_SECOND = 1000;
const SECONDS_PER_DAY = 24 * 60 * 60;
/** Zapas po północy, by odczyt po timerze na pewno trafił w nowy dzień. */
const MIDNIGHT_MARGIN_MS = MS_PER_SECOND;

/**
 * Ile ms do najbliższej północy w strefie salonu (z małym zapasem). Liczy dobę
 * jako 24 h, więc w noc zmiany czasu (23 h wiosną, 25 h jesienią) wynik myli się
 * o godzinę. Funkcja tego nie koryguje — wywołujący musi ograniczyć opóźnienie
 * (np. do godziny) i przeliczać je po każdym odpaleniu timera.
 */
export function msUntilSalonMidnight(now: Date): number {
  const parts = Object.fromEntries(CLOCK_FORMAT.formatToParts(now).map((p) => [p.type, Number(p.value)]));
  const secondsIntoDay = (parts.hour ?? 0) * 3600 + (parts.minute ?? 0) * 60 + (parts.second ?? 0);
  const msIntoSecond = now.getMilliseconds();
  return (SECONDS_PER_DAY - secondsIntoDay) * MS_PER_SECOND - msIntoSecond + MIDNIGHT_MARGIN_MS;
}
