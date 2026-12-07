/**
 * Okna wyboru wizyt przez crony przypomnień (SMS 1h, push 1h, push 24h).
 *
 * Górna granica okna to dokładnie czas przypomnienia (60 min, 24 h przed
 * wizytą), więc przypomnienie wychodzi około pełnej godziny i pełnej doby
 * przed wizytą — nie wcześniej. Przy cronie co 5 min (1h) wychodzi 55–60 min
 * przed, przy cronie co 30 min (24h) 23,5–24 h przed.
 *
 * Dolna granica łapie wizyty umówione później niż czas przypomnienia (np. 40
 * min naprzód): dostają przypomnienie przy najbliższym przebiegu. Wizyta
 * bliżej niż dolna granica przypomnienia już nie dostaje.
 *
 * Obie granice włącznie — zapytanie porównuje `start_time` przez `gte`/`lte`.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export type ReminderWindowKind = "sms1h" | "push1h" | "push24h";

/** Odległość granic okna od chwili przebiegu crona, w milisekundach. */
export const REMINDER_WINDOW_OFFSETS: Readonly<
  Record<ReminderWindowKind, { readonly fromMs: number; readonly toMs: number }>
> = {
  sms1h: { fromMs: 30 * MINUTE_MS, toMs: 60 * MINUTE_MS },
  push1h: { fromMs: 30 * MINUTE_MS, toMs: 60 * MINUTE_MS },
  push24h: { fromMs: 20 * HOUR_MS, toMs: 24 * HOUR_MS },
};

/** Okno początków wizyt do przypomnienia dla przebiegu w chwili `now`. */
export function reminderWindow(kind: ReminderWindowKind, now: Date): { from: Date; to: Date } {
  const { fromMs, toMs } = REMINDER_WINDOW_OFFSETS[kind];
  return {
    from: new Date(now.getTime() + fromMs),
    to: new Date(now.getTime() + toMs),
  };
}
