/**
 * Kalkulator pustych terminów i nieprzyjść — rachunek bez stanu, liczony
 * w przeglądarce. Nic stąd nie trafia na serwer.
 *
 * Model: stanowisko pracuje określoną liczbę godzin w tygodniu, a jedna wizyta
 * trwa średnio tyle samo minut, więc tygodniowo stanowisko ma
 * `godziny × 60 / czas wizyty` terminów. Część z nich zostaje pusta (nikt się
 * nie zapisał), a z zarezerwowanych część przepada, bo klient nie przychodzi.
 * Odsetek nieprzyjść liczymy od terminów zarezerwowanych, nie od wszystkich:
 * dzięki temu suma strat nigdy nie przekracza liczby terminów.
 */
import { z } from "zod";

/** Tygodnie w roku i miesiące — miesiąc to średnio 52 / 12 ≈ 4,33 tygodnia. */
export const WEEKS_PER_YEAR = 52;
export const MONTHS_PER_YEAR = 12;

/** Spacja niełamliwa: kwota i „zł” nie rozjeżdżają się na dwie linie. */
export const NBSP = String.fromCharCode(0xa0);

/** Granice pól — chronią przed literówką (np. 4000 stanowisk), nie przed realiami salonu. */
export const EMPTY_SLOTS_LIMITS = {
  stations: { min: 1, max: 50 },
  hoursPerWeek: { min: 1, max: 100 },
  visitMinutes: { min: 5, max: 600 },
  averagePrice: { min: 1, max: 10_000 },
  percent: { min: 0, max: 100 },
} as const;

/**
 * Polski zapis liczby nieujemnej: przecinek albo kropka dziesiętna, spacje
 * (także niełamliwe) w tysiącach. `null` dla pustego pola i każdego innego
 * zapisu (minus, litery, dwa separatory).
 */
export function parseDecimalInput(raw: string): number | null {
  const normalized = raw.replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function numberField(label: string, { min, max }: { min: number; max: number }, integer = false) {
  return z.string().transform((raw, ctx) => {
    const value = parseDecimalInput(raw);
    if (value === null) {
      ctx.addIssue({ code: "custom", message: `${label}: wpisz liczbę.` });
      return z.NEVER;
    }
    if (integer && !Number.isInteger(value)) {
      ctx.addIssue({ code: "custom", message: `${label}: wpisz liczbę całkowitą.` });
      return z.NEVER;
    }
    if (value < min || value > max) {
      ctx.addIssue({ code: "custom", message: `${label}: od ${min} do ${max}.` });
      return z.NEVER;
    }
    return value;
  });
}

/** Pola formularza jako napisy (tak, jak przychodzą z `<input>`). */
export const emptySlotsInputSchema = z.object({
  stations: numberField("Liczba stanowisk", EMPTY_SLOTS_LIMITS.stations, true),
  hoursPerWeek: numberField("Godziny pracy w tygodniu", EMPTY_SLOTS_LIMITS.hoursPerWeek),
  visitMinutes: numberField("Średni czas wizyty", EMPTY_SLOTS_LIMITS.visitMinutes),
  averagePrice: numberField("Średnia cena wizyty", EMPTY_SLOTS_LIMITS.averagePrice),
  emptyPercent: numberField("Odsetek pustych terminów", EMPTY_SLOTS_LIMITS.percent),
  noShowPercent: numberField("Odsetek nieprzyjść", EMPTY_SLOTS_LIMITS.percent),
});

export type EmptySlotsFormValues = z.input<typeof emptySlotsInputSchema>;
export type EmptySlotsInput = z.output<typeof emptySlotsInputSchema>;
export type EmptySlotsField = keyof EmptySlotsInput;

export interface EmptySlotsResult {
  /** Terminy wszystkich stanowisk w tygodniu. */
  slotsPerWeek: number;
  /** Terminy, na które nikt się nie zapisał. */
  emptySlotsPerWeek: number;
  /** Zarezerwowane wizyty, na które klient nie przyszedł. */
  noShowsPerWeek: number;
  /** Puste terminy + nieprzyjścia. */
  lostVisitsPerWeek: number;
  /** Utracony przychód w złotych, zaokrąglony do pełnych złotych. */
  lostPerMonth: number;
  lostPerYear: number;
}

/** Rachunek dla poprawnych danych (po walidacji schematem). */
export function calculateEmptySlotsLoss(input: EmptySlotsInput): EmptySlotsResult {
  const slotsPerWeek = (input.stations * input.hoursPerWeek * 60) / input.visitMinutes;
  const emptySlotsPerWeek = (slotsPerWeek * input.emptyPercent) / 100;
  const bookedPerWeek = slotsPerWeek - emptySlotsPerWeek;
  const noShowsPerWeek = (bookedPerWeek * input.noShowPercent) / 100;
  const lostVisitsPerWeek = emptySlotsPerWeek + noShowsPerWeek;
  // Rok liczymy z dokładnej wartości, a miesiąc jako 1/12 roku — oba
  // zaokrąglenia z tej samej liczby, więc 12 × miesiąc ≈ rok bez dryfu.
  const lostPerYearExact = lostVisitsPerWeek * input.averagePrice * WEEKS_PER_YEAR;
  return {
    slotsPerWeek,
    emptySlotsPerWeek,
    noShowsPerWeek,
    lostVisitsPerWeek,
    lostPerMonth: Math.round(lostPerYearExact / MONTHS_PER_YEAR),
    lostPerYear: Math.round(lostPerYearExact),
  };
}

export type EmptySlotsEvaluation =
  | { ok: true; input: EmptySlotsInput; result: EmptySlotsResult }
  | { ok: false; errors: Partial<Record<EmptySlotsField, string>> };

/** Walidacja i rachunek w jednym kroku; dla każdego pola pierwszy komunikat błędu. */
export function evaluateEmptySlots(values: EmptySlotsFormValues): EmptySlotsEvaluation {
  const parsed = emptySlotsInputSchema.safeParse(values);
  if (!parsed.success) {
    const errors: Partial<Record<EmptySlotsField, string>> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as EmptySlotsField | undefined;
      if (key && !errors[key]) errors[key] = issue.message;
    }
    return { ok: false, errors };
  }
  return { ok: true, input: parsed.data, result: calculateEmptySlotsLoss(parsed.data) };
}

/** Kwota w pełnych złotych: „12 345 zł” (spacje niełamliwe). */
export function formatPln(value: number): string {
  const grouped = Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return `${grouped}${NBSP}zł`;
}

/** Liczba z co najwyżej jednym miejscem po przecinku, bez zbędnego „,0”. */
export function formatOneDecimal(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? rounded.toString() : rounded.toFixed(1).replace(".", ",");
}
