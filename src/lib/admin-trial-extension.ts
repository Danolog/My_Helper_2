/**
 * Przedłużenie okresu próbnego salonu przez administratora platformy
 * (`POST /api/admin/salon-trial`, okno w `/admin/plany`). Decyzja z 10.12:
 * salony bety dostają bezpłatny okres na podstawie porozumienia e-mailem,
 * regulamin bez zmian.
 *
 * Moduł czysty (bez bazy i Reacta): ten sam schemat i te same granice dat
 * w trasie i w oknie przeglądarki.
 *
 * Data przychodzi jako dzień kalendarzowy `YYYY-MM-DD` w strefie salonu
 * (Europe/Warsaw) — ostatni dzień okresu próbnego, włącznie. Zapisywany
 * `trialEndsAt` to ostatnia milisekunda tego dnia w Warszawie
 * (`salonDayEnd`), więc ekrany salonu i panelu pokazują wybraną datę.
 */
import { z } from "zod";
import { addDaysToDayKey, dayKeyInSalonZone, isValidDayKey, salonDayEnd } from "@/lib/salon-clock";

/** Najdalszy ostatni dzień okresu próbnego: tyle dni od dziś (czas salonu). */
export const TRIAL_EXTENSION_MAX_DAYS = 90;

export const TRIAL_EXTENSION_REASON_MIN = 3;
export const TRIAL_EXTENSION_REASON_MAX = 200;

export const TRIAL_EXTENSION_REASON_PII_MESSAGE =
  "Powód nie może zawierać adresu e-mail ani numeru telefonu";

/** Zakres dni do wyboru w chwili `now`: od dziś do dziś + `TRIAL_EXTENSION_MAX_DAYS` (klucze dnia, włącznie). */
export function trialExtensionDayBounds(now: Date): { min: string; max: string } {
  const today = dayKeyInSalonZone(now);
  return { min: today, max: addDaysToDayKey(today, TRIAL_EXTENSION_MAX_DAYS) };
}

/** Koniec okresu próbnego (`trialEndsAt`) dla ostatniego dnia `dayKey` (włącznie). */
export function trialEndsAtForDay(dayKey: string): Date {
  return salonDayEnd(dayKey);
}

/**
 * Powód trafia do śladu w logu — bez danych osobowych. Odrzucamy to, co
 * da się rozpoznać maszynowo: znak `@` (adres e-mail) i co najmniej 7 cyfr
 * z rzędu po usunięciu spacji, kresek i nawiasów (numer telefonu).
 * Imienia ani nazwiska nie rozpoznamy — o tym mówi podpis pola.
 */
export function reasonLooksPersonal(reason: string): boolean {
  if (reason.includes("@")) return true;
  return /\d{7,}/.test(reason.replace(/[\s\-().+]/g, ""));
}

/** Schemat ciała żądania w chwili `now` (granice dat zależą od dnia). */
export function adminTrialExtensionSchema(now: Date) {
  const { min, max } = trialExtensionDayBounds(now);
  return z.object({
    salonId: z.uuid("Nieprawidłowy identyfikator salonu"),
    trialEndsOn: z
      .string({ message: "Podaj datę końca okresu próbnego" })
      .refine(isValidDayKey, "Nieprawidłowa data (oczekiwany format RRRR-MM-DD)")
      // Klucze dnia porównują się leksykograficznie.
      .refine((day) => !isValidDayKey(day) || day >= min, "Data nie może być wcześniejsza niż dziś")
      .refine(
        (day) => !isValidDayKey(day) || day <= max,
        `Okres próbny można przedłużyć najwyżej o ${TRIAL_EXTENSION_MAX_DAYS} dni od dziś`
      ),
    reason: z
      .string({ message: "Podaj powód przedłużenia" })
      .trim()
      .min(TRIAL_EXTENSION_REASON_MIN, `Powód musi mieć co najmniej ${TRIAL_EXTENSION_REASON_MIN} znaki`)
      .max(TRIAL_EXTENSION_REASON_MAX, `Powód może mieć najwyżej ${TRIAL_EXTENSION_REASON_MAX} znaków`)
      .refine((r) => !reasonLooksPersonal(r), TRIAL_EXTENSION_REASON_PII_MESSAGE),
  });
}
