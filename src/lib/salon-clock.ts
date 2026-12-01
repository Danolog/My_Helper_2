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
 * zmiany czasu. Godziny, których w salonie nie ma albo są dwa razy (02:00–03:00
 * w dni zmiany czasu), dostają przesunięcie sprzed lub po zmianie — grafik
 * salonu tych godzin nie używa. 1440 (koniec zmiany „24:00”) daje północ
 * następnego dnia.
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
