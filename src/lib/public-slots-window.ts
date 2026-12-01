/**
 * Okno dat, dla których wolne terminy pokazujemy publicznie (portal klienta,
 * osoba bez sesji salonu): od dziś do dziś + PUBLIC_SLOTS_MAX_DAYS_AHEAD dni
 * w strefie salonu. Ogranicza pobieranie historii obłożenia i dalekiego
 * grafiku pracownika dzień po dniu. Personel salonu okna nie ma.
 *
 * Moduł jest czysty (bez bazy i Reacta): używa go trasa
 * GET /api/available-slots i wybór daty w portalu.
 */
import { addDaysToDayKey, dayKeyInSalonZone } from "@/lib/salon-clock";

/** Ile dni naprzód (licząc od dziś) osoba bez sesji salonu może sprawdzić terminy. */
export const PUBLIC_SLOTS_MAX_DAYS_AHEAD = 90;

/** Komunikat 400 dla daty spoza okna. */
export const PUBLIC_SLOTS_WINDOW_ERROR = `Wolne terminy można sprawdzić od dziś do ${PUBLIC_SLOTS_MAX_DAYS_AHEAD} dni naprzód`;

/** Pierwszy i ostatni dzień okna (`YYYY-MM-DD`, włącznie) dla chwili `now`. */
export function publicSlotsWindow(now: Date = new Date()): { from: string; to: string } {
  const from = dayKeyInSalonZone(now);
  return { from, to: addDaysToDayKey(from, PUBLIC_SLOTS_MAX_DAYS_AHEAD) };
}

/** Czy dzień `dayKey` (poprawny `YYYY-MM-DD`) mieści się w publicznym oknie. */
export function isWithinPublicSlotsWindow(dayKey: string, now: Date = new Date()): boolean {
  const { from, to } = publicSlotsWindow(now);
  return dayKey >= from && dayKey <= to;
}
