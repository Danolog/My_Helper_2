/**
 * Ekran 2 kreatora 4.0 — „Kiedy przyjmujesz?” (spec 1.1, sekcja 3). Czyste
 * funkcje bez React i bez zapytań: kolejność dni, lista godzin, tydzień
 * z API, walidacja, „Skopiuj poniedziałek”, osoba z konta i wybór wykonawcy.
 *
 * Kolejność dni: ekran pokazuje pn–nd, API i `Date.getDay()` liczą
 * 0 = niedziela. Jedyne miejsce tej zamiany: `dayOfWeekForRow`.
 */
import { isServiceProviderRole } from "@/lib/employee-roles";
import { DEFAULT_SCHEDULE, type DaySchedule } from "@/lib/work-schedule-defaults";

export const WEEK_DAY_COUNT = 7;

/** Wiersz ekranu (0 = poniedziałek … 6 = niedziela) → dzień API (1 … 6, 0 = niedziela). */
export function dayOfWeekForRow(row: number): number {
  return (row + 1) % WEEK_DAY_COUNT;
}

/** Dni API w kolejności wierszy ekranu: [1, 2, 3, 4, 5, 6, 0]. */
export const SCREEN_DAY_ORDER: readonly number[] = Array.from({ length: WEEK_DAY_COUNT }, (_, row) =>
  dayOfWeekForRow(row)
);

/** Lista godzin co 15 minut, 6:00–22:00 (makieta). */
export const TIME_STEP_MINUTES = 15;
const FIRST_MINUTE = 6 * 60;
const LAST_MINUTE = 22 * 60;

function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export const TIME_OPTIONS: readonly string[] = Array.from(
  { length: (LAST_MINUTE - FIRST_MINUTE) / TIME_STEP_MINUTES + 1 },
  (_, i) => formatMinutes(FIRST_MINUTE + i * TIME_STEP_MINUTES)
);

const TIME_RE = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

/**
 * Godzina w formacie `HH:MM` albo null: `H:MM` → `HH:MM`, kolumna `time`
 * z bazy (`HH:MM:SS`) → `HH:MM`, wartość spoza doby → null.
 */
export function normalizeTime(value: string | null | undefined): string | null {
  const match = TIME_RE.exec((value ?? "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return formatMinutes(hours * 60 + minutes);
}

/**
 * Lista godzin dla jednego pola: stała lista, a gdy zapisany grafik ma
 * godzinę spoza niej (np. 5:30 z panelu) — także ta godzina, na swoim
 * miejscu. Bez tego pole pokazałoby inną godzinę niż zapisana.
 */
export function timeOptionsWith(value: string): readonly string[] {
  if (TIME_OPTIONS.includes(value) || normalizeTime(value) !== value) return TIME_OPTIONS;
  return [...TIME_OPTIONS, value].sort();
}

/** Tydzień ekranu: 7 dni w kolejności wierszy (pn … nd). */
export type WizardWeek = DaySchedule[];

function defaultDay(dayOfWeek: number): DaySchedule {
  const day = DEFAULT_SCHEDULE.find((d) => d.dayOfWeek === dayOfWeek);
  if (!day) throw new Error(`Brak dnia ${dayOfWeek} w DEFAULT_SCHEDULE`);
  return { ...day };
}

/** Domyślny tydzień z `DEFAULT_SCHEDULE` w kolejności ekranu. */
export function defaultWeek(): WizardWeek {
  return SCREEN_DAY_ORDER.map(defaultDay);
}

/** Wiersz `GET /api/work-schedules` (dni wolne nie mają wiersza). */
export interface WorkScheduleRow {
  dayOfWeek: number;
  startTime: string | null;
  endTime: string | null;
}

/**
 * Tydzień z zapisanego grafiku. Brak wierszy → domyślny tydzień (grafik
 * jeszcze nieustawiony). Dzień bez wiersza → wolny (godziny domyślne, żeby
 * po włączeniu dnia pola nie były puste). Godzina, której nie da się
 * odczytać → domyślna.
 */
export function weekFromSchedule(rows: readonly WorkScheduleRow[]): WizardWeek {
  if (rows.length === 0) return defaultWeek();
  return SCREEN_DAY_ORDER.map((dayOfWeek) => {
    const fallback = defaultDay(dayOfWeek);
    const row = rows.find((r) => r.dayOfWeek === dayOfWeek);
    if (!row) return { ...fallback, isDayOff: true };
    return {
      dayOfWeek,
      startTime: normalizeTime(row.startTime) ?? fallback.startTime,
      endTime: normalizeTime(row.endTime) ?? fallback.endTime,
      isDayOff: false,
    };
  });
}

/**
 * „Skopiuj poniedziałek na pozostałe dni pracy”: godziny poniedziałku
 * trafiają do każdego dnia pracującego; dni wolne zostają wolne.
 * Poniedziałek wolny → tydzień bez zmian.
 */
export function copyMondayToWorkdays(week: WizardWeek): WizardWeek {
  const monday = week.find((d) => d.dayOfWeek === 1);
  if (!monday || monday.isDayOff) return week;
  return week.map((day) =>
    day.isDayOff || day.dayOfWeek === 1
      ? day
      : { ...day, startTime: monday.startTime, endTime: monday.endTime }
  );
}

export interface WeekProblems {
  /** Dni pracujące z końcem nie później niż początek (dzień API). */
  endNotAfterStart: number[];
  /** Żaden dzień nie jest pracujący. */
  noWorkingDay: boolean;
}

/** Co najmniej 1 dzień pracujący; w dniu pracującym „do” później niż „od”. */
export function checkWeek(week: WizardWeek): WeekProblems {
  const working = week.filter((d) => !d.isDayOff);
  return {
    endNotAfterStart: working.filter((d) => d.endTime <= d.startTime).map((d) => d.dayOfWeek),
    noWorkingDay: working.length === 0,
  };
}

/** Treść `schedules` dla `POST /api/work-schedules`: zawsze 7 dni. */
export function schedulesPayload(week: WizardWeek): DaySchedule[] {
  return week.map(({ dayOfWeek, startTime, endTime, isDayOff }) => ({ dayOfWeek, startTime, endTime, isDayOff }));
}

export interface AccountNameParts {
  firstName: string;
  lastName: string;
  /** Imię i nazwisko z konta wystarczają (co najmniej dwa słowa). */
  complete: boolean;
}

/** Imię konta: pierwsze słowo → imię, reszta → nazwisko. */
export function splitAccountName(name: string | null | undefined): AccountNameParts {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const firstName = words[0] ?? "";
  const lastName = words.slice(1).join(" ");
  return { firstName, lastName, complete: firstName !== "" && lastName !== "" };
}

/** Pracownik z `GET /api/employees` (pola potrzebne kreatorowi). */
export interface WizardEmployee {
  id: string;
  firstName: string;
  lastName: string;
  role: string | null;
  isActive: boolean | null;
  userId?: string | null;
}

/**
 * Wykonawca, któremu kreator ustawia godziny: aktywny pracownik z rolą
 * spoza `NON_PROVIDER_ROLES` (nie recepcja). Najpierw osoba z kontem
 * zalogowanej właścicielki, potem pierwszy wykonawca. Brak → null (kreator
 * założy nowego).
 */
export function pickWizardProvider(
  employees: readonly WizardEmployee[],
  accountUserId: string | null | undefined
): WizardEmployee | null {
  const providers = employees.filter((e) => e.isActive !== false && isServiceProviderRole(e.role));
  return providers.find((e) => accountUserId && e.userId === accountUserId) ?? providers[0] ?? null;
}
