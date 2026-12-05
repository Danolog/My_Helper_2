/**
 * Napisy dni i godzin okienek (pasek, ekran „Ogłoś okienko”, grafika) na
 * zegarze salonu — niezależnie od strefy przeglądarki i serwera.
 *
 * Moduł jest czysty (bez bazy i Reacta).
 */
import { addDaysToDayKey, dayKeyInSalonZone, formatSalonDate, salonWallClockToInstant } from "@/lib/salon-clock";

/** Południe dnia: bezpieczna chwila do formatowania daty (bez skrajów doby przy zmianie czasu). */
const NOON_MINUTES = 12 * 60;

/** Np. „sobota, 6 grudnia”. */
export function slotDateLong(dayKey: string): string {
  return formatSalonDate(salonWallClockToInstant(dayKey, NOON_MINUTES), {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/** „Dziś”, „Jutro”, „Pojutrze”, a dalsze dni — nazwa dnia tygodnia z datą. */
export function slotDayLabel(dayKey: string, now: Date = new Date()): string {
  const today = dayKeyInSalonZone(now);
  if (dayKey === today) return "Dziś";
  if (dayKey === addDaysToDayKey(today, 1)) return "Jutro";
  if (dayKey === addDaysToDayKey(today, 2)) return "Pojutrze";
  const long = slotDateLong(dayKey);
  return long.charAt(0).toUpperCase() + long.slice(1);
}

/** Np. „Dziś, 14:00” albo „Jutro, 9:30” — godzina bez zera na początku. */
export function slotShortLabel(dayKey: string, time: string, now: Date = new Date()): string {
  return `${slotDayLabel(dayKey, now)}, ${displayTime(time)}`;
}

/** "09:30" → "9:30" (zapis godziny w polskim tekście). */
export function displayTime(time: string): string {
  return time.replace(/^0(\d)/, "$1");
}
