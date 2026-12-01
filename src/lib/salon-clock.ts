/**
 * Zegar salonu: dzień kalendarzowy, minuty od północy i początek doby liczone
 * w strefie salonu (Europe/Warsaw), niezależnie od strefy procesu. Serwer
 * (Cloud Run, Vercel) działa w UTC, a grafik pracowników i godziny slotów to
 * czas warszawski — `Date#getHours()` po stronie serwera dałby godzinę UTC.
 *
 * Moduł jest czysty (bez bazy i Reacta). Dzień przekazujemy jako napis
 * `YYYY-MM-DD` („klucz dnia”), porównywalny leksykograficznie.
 */
import { SALON_TIME_ZONE } from "@/lib/salon-working-hours";

const MINUTES_PER_HOUR = 60;
const MS_PER_MINUTE = 60_000;
const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const CLOCK_PARTS_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: SALON_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

interface SalonClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function salonClockParts(date: Date): SalonClockParts {
  const parts = Object.fromEntries(
    CLOCK_PARTS_FORMAT.formatToParts(date).map((p) => [p.type, Number(p.value)])
  );
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 0,
    day: parts.day ?? 0,
    // Część silników ICU zapisuje północ jako „24” mimo h23.
    hour: (parts.hour ?? 0) % 24,
    minute: parts.minute ?? 0,
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Rozbiór klucza dnia; null dla złego formatu i dat nieistniejących (np. 2026-02-31). */
function parseDayKey(dayKey: string): { year: number; month: number; day: number } | null {
  const match = DAY_KEY_PATTERN.exec(dayKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function requireDayKey(dayKey: string): { year: number; month: number; day: number } {
  const parsed = parseDayKey(dayKey);
  if (!parsed) throw new RangeError(`Niepoprawny dzień: ${dayKey}`);
  return parsed;
}

/** Czy napis to istniejący dzień w formacie `YYYY-MM-DD`. */
export function isValidDayKey(value: string): boolean {
  return parseDayKey(value) !== null;
}

/** Dzień kalendarzowy chwili `date` w strefie salonu jako `YYYY-MM-DD`. */
export function dayKeyInSalonZone(date: Date): string {
  const p = salonClockParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/**
 * Rok i miesiąc (1–12) chwili `date` w kalendarzu salonu. Zamiast
 * `getFullYear()/getMonth()` procesu: na serwerze w UTC 1. dnia miesiąca
 * między 00:00 a 01:00/02:00 czasu salonu dałyby jeszcze miesiąc poprzedni
 * (a 1 stycznia — poprzedni rok).
 */
export function salonYearMonth(date: Date): { year: number; month: number } {
  const p = salonClockParts(date);
  return { year: p.year, month: p.month };
}

/** Minuty od północy (0–1439) chwili `date` na zegarze salonu. */
export function minutesOfDayInSalonZone(date: Date): number {
  const p = salonClockParts(date);
  return p.hour * MINUTES_PER_HOUR + p.minute;
}

/** Dzień `days` dni po (albo przed, gdy ujemne) `dayKey`. */
export function addDaysToDayKey(dayKey: string, days: number): string {
  const { year, month, day } = requireDayKey(dayKey);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/**
 * Ten sam dzień miesiąca `months` miesięcy później (albo wcześniej, gdy
 * ujemne). Dzień, którego w docelowym miesiącu nie ma, przycina się do jego
 * ostatniego dnia (31.05 − 3 mies. → 28.02), zamiast przelewać się na marzec.
 */
export function addMonthsToDayKey(dayKey: string, months: number): string {
  const { year, month, day } = requireDayKey(dayKey);
  const firstOfTarget = new Date(Date.UTC(year, month - 1 + months, 1));
  const targetYear = firstOfTarget.getUTCFullYear();
  const targetMonth = firstOfTarget.getUTCMonth();
  const daysInTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${targetYear}-${pad2(targetMonth + 1)}-${pad2(Math.min(day, daysInTarget))}`;
}

/** Dzień tygodnia klucza dnia (konwencja getDay: 0 = niedziela). Nie zależy od strefy. */
export function weekdayOfDayKey(dayKey: string): number {
  const { year, month, day } = requireDayKey(dayKey);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Doba ma 1440 minut; 1440 („24:00”) to północ dnia następnego. */
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

/**
 * Chwila, w której zegar salonu w dniu `dayKey` pokazuje `minutes` minut od
 * północy (np. 540 → 09:00 czasu salonu). Do zamiany godzin grafiku na chwile
 * po stronie serwera: `salonDayStart(d) + minuty` myli się o godzinę w dni
 * zmiany czasu dla godzin po 02:00.
 *
 * Przesunięcie strefy liczymy z zegara salonu w pobliżu szukanej chwili; druga
 * iteracja poprawia wynik, gdy pierwsze zgadnięcie wypadło po drugiej stronie
 * zmiany czasu. Godziny 02:00–03:00 w dni zmiany czasu (grafik salonu ich nie
 * używa) rozstrzygamy stale:
 * - godzina, której nie ma (29.03, 02:30), przesuwa się do przodu o godzinę
 *   (03:30 CEST), jak `disambiguation: "compatible"` w Temporal;
 * - godzina podwójna (25.10, 02:30) dostaje późniejsze wystąpienie (CET,
 *   01:30Z) — Temporal i java.time wybrałyby wcześniejsze.
 * 1440 (koniec zmiany „24:00”) daje północ następnego dnia.
 */
export function salonWallClockToInstant(dayKey: string, minutes: number): Date {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MINUTES_PER_DAY) {
    throw new RangeError(`Niepoprawna liczba minut: ${minutes}`);
  }
  const { year, month, day } = requireDayKey(dayKey);
  const wallClockAsUtc = Date.UTC(year, month - 1, day, 0, minutes);

  const offsetAt = (instant: number): number => {
    const p = salonClockParts(new Date(instant));
    const zoned = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    return zoned - Math.floor(instant / MS_PER_MINUTE) * MS_PER_MINUTE;
  };

  let instant = wallClockAsUtc - offsetAt(wallClockAsUtc);
  const corrected = wallClockAsUtc - offsetAt(instant);
  if (corrected !== instant) instant = corrected;
  return new Date(instant);
}

/**
 * Chwila, w której w salonie zaczyna się dzień `dayKey` (00:00 czasu salonu).
 * Zmiana czasu w Polsce jest o 2:00/3:00, więc północ zawsze istnieje.
 */
export function salonDayStart(dayKey: string): Date {
  return salonWallClockToInstant(dayKey, 0);
}

/**
 * Ostatnia milisekunda dnia `dayKey` w salonie — koniec zakresu „włącznie”
 * (`lte`). Doba ma 23 h albo 25 h w dni zmiany czasu, więc liczymy od północy
 * następnego dnia, a nie `setHours(23, 59, 59, 999)` w strefie procesu.
 */
export function salonDayEnd(dayKey: string): Date {
  return new Date(salonDayStart(addDaysToDayKey(dayKey, 1)).getTime() - 1);
}

/** Poniedziałek tygodnia (polska konwencja), w którym leży `dayKey`. */
export function mondayOfDayKey(dayKey: string): string {
  const weekday = weekdayOfDayKey(dayKey);
  const daysSinceMonday = weekday === 0 ? 6 : weekday - 1;
  return addDaysToDayKey(dayKey, -daysSinceMonday);
}

/**
 * Pierwszy dzień miesiąca (`YYYY-MM-01`), który w salonie trwa w chwili
 * `date`, przesunięty o `monthOffset` miesięcy (np. -1 → poprzedni miesiąc).
 */
export function salonMonthStartDayKey(date: Date, monthOffset = 0): string {
  const { year, month } = requireDayKey(dayKeyInSalonZone(date));
  const shifted = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-01`;
}

/** Północ salonu w pierwszym dniu miesiąca z {@link salonMonthStartDayKey}. */
export function salonMonthStart(date: Date, monthOffset = 0): Date {
  return salonDayStart(salonMonthStartDayKey(date, monthOffset));
}

/**
 * Początek zakresu z parametru `dateFrom`. Dzień z formularza (`YYYY-MM-DD`)
 * to północ salonu — `new Date("2026-07-07")` dałoby północ UTC, czyli 02:00
 * w Warszawie. Inna postać (pełna data z godziną) zostaje dokładną chwilą, a
 * napis nieczytelny daje Invalid Date jak dotąd (trasy walidują go wcześniej).
 */
export function salonRangeStart(value: string): Date {
  return isValidDayKey(value) ? salonDayStart(value) : new Date(value);
}

/**
 * Koniec zakresu „włącznie” z parametru `dateTo`: ostatnia milisekunda dnia
 * salonu. Dla pełnej daty z godziną — koniec dnia salonu, w którym ta chwila
 * wypada; napis nieczytelny → Invalid Date jak dotąd.
 */
export function salonRangeEnd(value: string): Date {
  if (isValidDayKey(value)) return salonDayEnd(value);
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return instant;
  return salonDayEnd(dayKeyInSalonZone(instant));
}

/** Język tekstów dla klienta i salonu (SMS, push, e-mail, AI). */
const SALON_LOCALE = "pl-PL";

/** Opcje formatu daty bez strefy: strefę zawsze dokłada helper. */
export type SalonDateFormatOptions = Omit<Intl.DateTimeFormatOptions, "timeZone" | "timeZoneName">;

/**
 * Data chwili `date` do tekstu (SMS, push, e-mail, prompt AI) na zegarze
 * salonu. Zamiast `toLocaleDateString("pl-PL", …)` bez `timeZone`: na
 * serwerze w UTC wizyta 00:30 w Warszawie dostałaby datę dnia poprzedniego.
 * Bez opcji — domyślny format `pl-PL` (np. „7.07.2026”).
 */
export function formatSalonDate(date: Date, options: SalonDateFormatOptions = {}): string {
  return date.toLocaleDateString(SALON_LOCALE, { ...options, timeZone: SALON_TIME_ZONE });
}

/**
 * Godzina `HH:MM` chwili `date` na zegarze salonu (wizyta 10:00 w Warszawie
 * → „10:00” także na serwerze w UTC, latem i zimą).
 */
export function formatSalonTime(date: Date): string {
  return date.toLocaleTimeString(SALON_LOCALE, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: SALON_TIME_ZONE,
  });
}

/**
 * Data i godzina chwili `date` na zegarze salonu; bez opcji — domyślny format
 * `toLocaleString("pl-PL")` (np. „7.07.2026, 10:00:00”).
 */
export function formatSalonDateTime(date: Date, options: SalonDateFormatOptions = {}): string {
  return date.toLocaleString(SALON_LOCALE, { ...options, timeZone: SALON_TIME_ZONE });
}
