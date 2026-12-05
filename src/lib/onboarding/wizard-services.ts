/**
 * Ekran 3 kreatora 4.0 — „Co oferujesz?” (spec 1.1, sekcja 3). Czyste
 * funkcje bez React i bez zapytań: normalizacja ceny i nazwy, wiersze
 * z gotowej listy, walidacja wierszy, limit zaznaczonych, pomijanie nazw,
 * które salon już ma, i treść `POST /api/services`.
 *
 * Cena: trasa (`priceField`) robi `Number("120,50")` → `NaN` → 400, więc
 * kreator normalizuje cenę przed wysłaniem. Jedyne miejsce tej zamiany:
 * `parseWizardPrice`.
 */
import { PRESELECTED_TEMPLATE_COUNT, type ServiceTemplate } from "@/lib/onboarding/service-templates";

/** Najwięcej usług wysłanych naraz (limit trasy 60/min, `apiRateLimit`). */
export const MAX_SELECTED_SERVICES = 40;

/** Nazwa usługi: 1–200 znaków. */
export const SERVICE_NAME_MAX_LENGTH = 200;

/** Górna granica ceny — kolumna `numeric(10,2)` (jak `priceField` w trasie). */
export const MAX_SERVICE_PRICE = 99_999_999.99;

/** Czas usługi: lista 15–300 minut co 15. */
export const DURATION_STEP_MINUTES = 15;
const MAX_DURATION_MINUTES = 300;
export const DURATION_OPTIONS: readonly number[] = Array.from(
  { length: MAX_DURATION_MINUTES / DURATION_STEP_MINUTES },
  (_, i) => (i + 1) * DURATION_STEP_MINUTES
);

/** Czas nowego wiersza („Ręcznie”, „+ Dodaj własną usługę”). */
export const DEFAULT_SERVICE_DURATION = 60;

export type PriceParseResult = { ok: true; value: number } | { ok: false; reason: "empty" | "invalid" };

/** Cyfry, opcjonalnie kropka i do dwóch cyfr po niej (po zamianie przecinka). */
const PRICE_RE = /^\d+(?:\.\d{1,2})?$/;

/**
 * Cena wpisana w kreatorze → liczba dla `POST /api/services`.
 * Spacje (także twarde i wąskie — separator tysięcy) usuwane w całości,
 * przecinek dziesiętny → kropka: `"120,50"` → 120.5, `" 80 "` → 80,
 * `"1 200"` → 1200. Pusta → `empty`; litery, znak minus, więcej niż dwa
 * miejsca po przecinku albo kwota ponad `MAX_SERVICE_PRICE` → `invalid`.
 */
export function parseWizardPrice(input: string): PriceParseResult {
  const compact = input.replace(/\s/g, "").replace(",", ".");
  if (compact === "") return { ok: false, reason: "empty" };
  if (!PRICE_RE.test(compact)) return { ok: false, reason: "invalid" };
  const value = Number(compact);
  if (!Number.isFinite(value) || value > MAX_SERVICE_PRICE) return { ok: false, reason: "invalid" };
  return { ok: true, value };
}

/** Nazwa do porównania z usługami salonu: bez wielkości liter i spacji na brzegach. */
export function normalizeServiceName(name: string): string {
  return name.trim().toLocaleLowerCase("pl-PL");
}

/** Zbiór znormalizowanych nazw usług salonu (`GET /api/services`). */
export function existingServiceNames(services: ReadonlyArray<{ name?: unknown }>): Set<string> {
  const names = new Set<string>();
  for (const service of services) {
    if (typeof service.name === "string") names.add(normalizeServiceName(service.name));
  }
  return names;
}

/** Wiersz ekranu 3. */
export interface WizardServiceRow {
  key: string;
  name: string;
  /** Minuty. */
  duration: number;
  /** Cena tak, jak wpisana (normalizacja dopiero przy zapisie). */
  price: string;
  selected: boolean;
  /** 0 zł potwierdzone w wierszu (tekst 3.8). Zmiana ceny je kasuje. */
  zeroConfirmed: boolean;
  /** Usługa jest już w salonie (zapisana teraz albo wcześniej) — nie idzie drugi raz. */
  saved: boolean;
}

/**
 * Wiersze z gotowej listy: pierwsze `PRESELECTED_TEMPLATE_COUNT` zaznaczone,
 * pozycje, które salon już ma (`existing` z `existingServiceNames`),
 * oznaczone jako zapisane.
 */
export function rowsFromTemplates(
  templates: readonly ServiceTemplate[],
  existing: ReadonlySet<string> = new Set()
): WizardServiceRow[] {
  return templates.map((template, index) => ({
    key: `template-${index}`,
    name: template.name,
    duration: template.duration,
    price: "",
    selected: index < PRESELECTED_TEMPLATE_COUNT,
    zeroConfirmed: false,
    saved: existing.has(normalizeServiceName(template.name)),
  }));
}

/** Pusty, zaznaczony wiersz („Ręcznie”, „+ Dodaj własną usługę”). */
export function emptyServiceRow(key: string): WizardServiceRow {
  return {
    key,
    name: "",
    duration: DEFAULT_SERVICE_DURATION,
    price: "",
    selected: true,
    zeroConfirmed: false,
    saved: false,
  };
}

/** Wiersz do wysłania: zaznaczony i jeszcze nie w salonie. */
export function isPendingRow(row: WizardServiceRow): boolean {
  return row.selected && !row.saved;
}

/** Liczba wierszy do wysłania (`Dodaj usługi (N)`). */
export function pendingCount(rows: readonly WizardServiceRow[]): number {
  return rows.filter(isPendingRow).length;
}

/** Czy można zaznaczyć albo dodać kolejny wiersz (limit `MAX_SELECTED_SERVICES`). */
export function canSelectMore(rows: readonly WizardServiceRow[]): boolean {
  return pendingCount(rows) < MAX_SELECTED_SERVICES;
}

export interface RowProblems {
  name?: "required";
  price?: "required" | "invalid" | "zeroUnconfirmed";
}

/**
 * Błędy wiersza do wysłania: nazwa wymagana (po przycięciu); cena wymagana,
 * poprawna (`parseWizardPrice`), 0 zł tylko po potwierdzeniu. Wiersz
 * niezaznaczony albo już zapisany — bez błędów.
 */
export function checkServiceRow(row: WizardServiceRow): RowProblems {
  if (!isPendingRow(row)) return {};
  const problems: RowProblems = {};
  if (row.name.trim() === "") problems.name = "required";
  const price = parseWizardPrice(row.price);
  if (!price.ok) problems.price = price.reason === "empty" ? "required" : "invalid";
  else if (price.value === 0 && !row.zeroConfirmed) problems.price = "zeroUnconfirmed";
  return problems;
}

export interface ServiceRowsCheck {
  /** Błędy według klucza wiersza (tylko wiersze z błędem). */
  problems: Map<string, RowProblems>;
  /** Wiersze bez ceny (licznik 3.7). */
  missingPrice: number;
  /** Pozostałe błędy pól: nazwa, zła cena, niepotwierdzone 0 zł. */
  otherErrors: number;
  /** Wiersze do wysłania. */
  pending: number;
}

export function checkServiceRows(rows: readonly WizardServiceRow[]): ServiceRowsCheck {
  const problems = new Map<string, RowProblems>();
  let missingPrice = 0;
  let otherErrors = 0;
  for (const row of rows) {
    const rowProblems = checkServiceRow(row);
    if (rowProblems.name) otherErrors += 1;
    if (rowProblems.price === "required") missingPrice += 1;
    else if (rowProblems.price) otherErrors += 1;
    if (rowProblems.name || rowProblems.price) problems.set(row.key, rowProblems);
  }
  return { problems, missingPrice, otherErrors, pending: pendingCount(rows) };
}

export interface ServicesToSend {
  /** Wiersze do `POST /api/services`, w kolejności ekranu. */
  send: WizardServiceRow[];
  /** Klucze wierszy pominiętych: salon ma już usługę o tej nazwie albo nazwa powtarza się wyżej na liście. */
  duplicates: string[];
}

/**
 * Wiersze do wysłania bez nazw, które salon już ma (`existing`), i bez
 * powtórzeń nazwy w obrębie jednego zapisu (zostaje pierwszy wiersz).
 */
export function servicesToSend(
  rows: readonly WizardServiceRow[],
  existing: ReadonlySet<string>
): ServicesToSend {
  const seen = new Set(existing);
  const send: WizardServiceRow[] = [];
  const duplicates: string[] = [];
  for (const row of rows) {
    if (!isPendingRow(row)) continue;
    const name = normalizeServiceName(row.name);
    if (seen.has(name)) {
      duplicates.push(row.key);
      continue;
    }
    seen.add(name);
    send.push(row);
  }
  return { send, duplicates };
}

export interface CreateServicePayload {
  salonId: string;
  name: string;
  basePrice: number;
  baseDuration: number;
}

/**
 * Treść `POST /api/services` bez `employeeIds` (trasa przypisze usługę
 * jedynemu wykonawcy). Wiersz musi przejść `checkServiceRow`; zła cena → błąd.
 */
export function createServicePayload(salonId: string, row: WizardServiceRow): CreateServicePayload {
  const price = parseWizardPrice(row.price);
  if (!price.ok) throw new Error(`Nieprawidłowa cena w wierszu ${row.key}`);
  return { salonId, name: row.name.trim(), basePrice: price.value, baseDuration: row.duration };
}
