/**
 * Oznaczenie pilotażu salonu przez administratora platformy
 * (`POST /api/admin/salon-pilot`, okno w `/admin/plany`). Salon pilotażowy
 * ma w okresie próbnym zakres Pro i pełne AI planu Pro (`planScopeFor`,
 * `aiPlanSlugFor`).
 *
 * Warunki pilotażu salon akceptuje odpowiedzią na e-mail z zaproszeniem;
 * administrator włącza oznaczenie dopiero po tej akceptacji i podaje jej
 * dzień — zapisuje się na wierszu subskrypcji razem z tym, kto i kiedy
 * włączył pilotaż (dowód podstawy warunków).
 *
 * Moduł czysty (bez bazy i Reacta): ten sam schemat i te same daty w trasie
 * i w oknie przeglądarki.
 */
import { z } from "zod";
import {
  TRIAL_EXTENSION_REASON_MAX,
  TRIAL_EXTENSION_REASON_MIN,
  TRIAL_EXTENSION_REASON_PII_MESSAGE,
  reasonLooksPersonal,
} from "@/lib/admin-trial-extension";
import { addDaysToDayKey, addMonthsToDayKey, dayKeyInSalonZone, isValidDayKey, salonDayEnd } from "@/lib/salon-clock";

/** Czas pilotażu w miesiącach kalendarzowych (decyzja właściciela z 10.12.2026). */
export const PILOT_DURATION_MONTHS = 2;

/**
 * Najstarsza dopuszczalna data akceptacji: tyle dni wstecz od dziś. Chroni
 * przed literówką w roku; starsza akceptacja to powód, by zapytać salon ponownie.
 */
export const PILOT_ACCEPTANCE_MAX_AGE_DAYS = 60;

/**
 * Ostatni dzień pilotażu włączonego w chwili `now` (klucz dnia w strefie
 * salonu): dziś + `PILOT_DURATION_MONTHS` miesięcy kalendarzowych; dzień,
 * którego w docelowym miesiącu nie ma, przycina się do ostatniego.
 */
export function pilotLastDay(now: Date): string {
  return addMonthsToDayKey(dayKeyInSalonZone(now), PILOT_DURATION_MONTHS);
}

/**
 * Koniec pilotażu (`pilotEndsAt`) dla włączenia w chwili `now`: ostatnia
 * milisekunda `pilotLastDay` w Warszawie. Liczy serwer, administrator nie
 * podaje daty (jedna reguła, bez literówek).
 */
export function pilotEndsAtFrom(now: Date): Date {
  return salonDayEnd(pilotLastDay(now));
}

/** Zakres dni akceptacji w chwili `now`: od dziś − `PILOT_ACCEPTANCE_MAX_AGE_DAYS` do dziś (włącznie). */
export function pilotAcceptanceDayBounds(now: Date): { min: string; max: string } {
  const today = dayKeyInSalonZone(now);
  return { min: addDaysToDayKey(today, -PILOT_ACCEPTANCE_MAX_AGE_DAYS), max: today };
}

const reasonSchema = z
  .string({ message: "Podaj powód" })
  .trim()
  .min(TRIAL_EXTENSION_REASON_MIN, `Powód musi mieć co najmniej ${TRIAL_EXTENSION_REASON_MIN} znaki`)
  .max(TRIAL_EXTENSION_REASON_MAX, `Powód może mieć najwyżej ${TRIAL_EXTENSION_REASON_MAX} znaków`)
  .refine((r) => !reasonLooksPersonal(r), TRIAL_EXTENSION_REASON_PII_MESSAGE);

const salonIdSchema = z.uuid("Nieprawidłowy identyfikator salonu");

/**
 * Pola formularza włączenia w chwili `now` (okno w przeglądarce sprawdza je
 * bez identyfikatora salonu): `acceptedOn` to dzień (`YYYY-MM-DD`, strefa
 * salonu) odpowiedzi salonu akceptującej warunki pilotażu — nie z przyszłości
 * i nie starszy niż `PILOT_ACCEPTANCE_MAX_AGE_DAYS` dni — oraz powód.
 */
export function pilotEnableFieldsSchema(now: Date) {
  const { min, max } = pilotAcceptanceDayBounds(now);
  return z.object({
    acceptedOn: z
      .string({ message: "Podaj dzień akceptacji warunków pilotażu przez salon" })
      .refine(isValidDayKey, "Nieprawidłowa data (oczekiwany format RRRR-MM-DD)")
      // Klucze dnia porównują się leksykograficznie.
      .refine((day) => !isValidDayKey(day) || day <= max, "Data akceptacji nie może być z przyszłości")
      .refine(
        (day) => !isValidDayKey(day) || day >= min,
        `Akceptacja starsza niż ${PILOT_ACCEPTANCE_MAX_AGE_DAYS} dni: poproś salon o ponowne potwierdzenie`
      ),
    reason: reasonSchema,
  });
}

/** Pola formularza wyłączenia: sam powód. */
export const pilotDisableFieldsSchema = z.object({ reason: reasonSchema });

/**
 * Schemat ciała żądania w chwili `now`:
 * - włączenie `{ salonId, enabled: true, acceptedOn, reason }` (`pilotEnableFieldsSchema`);
 * - wyłączenie `{ salonId, enabled: false, reason }`.
 */
export function adminSalonPilotSchema(now: Date) {
  return z.discriminatedUnion("enabled", [
    pilotEnableFieldsSchema(now).extend({ salonId: salonIdSchema, enabled: z.literal(true) }),
    pilotDisableFieldsSchema.extend({ salonId: salonIdSchema, enabled: z.literal(false) }),
  ]);
}

export type AdminSalonPilotInput = z.infer<ReturnType<typeof adminSalonPilotSchema>>;
