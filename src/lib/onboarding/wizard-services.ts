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
export const MAX_DURATION_MINUTES = 300;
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
  /** Wiersz wpisywany przez salon (nie z gotowej listy): rozwinięty także niezaznaczony. */
  own: boolean;
  /**
   * Wiersz z cennika z generatora, którego czas zmienił się przy
   * przeniesieniu (informacja przy wierszu). Znika, gdy salon sam wybierze czas.
   */
  importNote?: ImportDurationNote;
}

/**
 * Zmiana czasu przy przeniesieniu z generatora cennika: `rounded` —
 * zaokrąglony w górę do 15 min, `capped` — obcięty do 300 min,
 * `missing` — w cenniku bez czasu (czas domyślny).
 */
export type ImportDurationChange = "rounded" | "capped" | "missing";

export interface ImportDurationNote {
  change: ImportDurationChange;
  /** Czas z cennika w minutach; `null` przy `missing`. */
  from: number | null;
}

/** Usługa z cennika już w jednostkach kreatora (`price-list-handoff.ts`). */
export interface ImportedService {
  name: string;
  /** Cena jako tekst pola (normalizacja przy zapisie, `parseWizardPrice`). */
  price: string;
  /** Minuty z `DURATION_OPTIONS`. */
  duration: number;
  importNote?: ImportDurationNote;
}

/**
 * Wiersze drogi „Z Twojego cennika”: wszystkie zaznaczone do zatwierdzenia,
 * poza nazwami, które salon już ma (oznaczone jako zapisane). Wiersze są
 * rozwinięte jak wpisane ręcznie (`own`), żeby salon mógł poprawić cenę
 * i czas albo odznaczyć usługę.
 */
export function rowsFromImport(
  services: readonly ImportedService[],
  existing: ReadonlySet<string> = new Set()
): WizardServiceRow[] {
  return services.slice(0, MAX_SELECTED_SERVICES).map((service, index) => {
    const saved = existing.has(normalizeServiceName(service.name));
    return {
      key: `import-${index}`,
      name: service.name,
      duration: service.duration,
      price: service.price,
      selected: !saved,
      zeroConfirmed: false,
      saved,
      own: true,
      ...(service.importNote ? { importNote: service.importNote } : {}),
    };
  });
}

/**
 * Wiersze z gotowej listy. Pozycje, które salon już ma (`existing`
 * z `existingServiceNames`), oznaczone jako zapisane. Pierwsze
 * `PRESELECTED_TEMPLATE_COUNT` zaznaczone tylko w salonie bez usług: salon,
 * który usługi już ma, przechodzi ekran bez dopisywania nowych (spec,
 * sekcja 4 „Salon ma już usługi”).
 */
export function rowsFromTemplates(
  templates: readonly ServiceTemplate[],
  existing: ReadonlySet<string> = new Set()
): WizardServiceRow[] {
  const preselect = existing.size === 0;
  return templates.map((template, index) => ({
    key: `template-${index}`,
    name: template.name,
    duration: template.duration,
    price: "",
    selected: preselect && index < PRESELECTED_TEMPLATE_COUNT,
    zeroConfirmed: false,
    saved: existing.has(normalizeServiceName(template.name)),
    own: false,
  }));
}

/**
 * Pusty wiersz salonu („Ręcznie”, „+ Dodaj własną usługę”). Niezaznaczony
 * (`selected: false`) to wiersz do wpisania, który nie liczy się do zapisu,
 * dopóki salon czegoś w nim nie wpisze (`withRowEdit`).
 */
export function emptyServiceRow(key: string, selected = true): WizardServiceRow {
  return {
    key,
    name: "",
    duration: DEFAULT_SERVICE_DURATION,
    price: "",
    selected,
    zeroConfirmed: false,
    saved: false,
    own: true,
  };
}

/** Wiersz do wysłania: zaznaczony i jeszcze nie w salonie. */
export function isPendingRow(row: WizardServiceRow): boolean {
  return row.selected && !row.saved;
}

/**
 * Wiersz rozwinięty (nazwa, czas, cena): do wysłania albo wiersz salonu,
 * który nie jest jeszcze zapisany. Reszta zwinięta do linii.
 */
export function isExpandedRow(row: WizardServiceRow): boolean {
  return isPendingRow(row) || (row.own && !row.saved);
}

/**
 * Zmiana w wierszu. Nowa cena kasuje potwierdzenie 0 zł. Pierwszy wpis
 * w pustym, niezaznaczonym wierszu salonu zaznacza go (`canSelect`: limit
 * `MAX_SELECTED_SERVICES` nie jest jeszcze osiągnięty). Wiersza, który
 * salon odznaczył po wpisaniu, wpis nie zaznacza ponownie.
 */
export function withRowEdit(
  row: WizardServiceRow,
  patch: Partial<WizardServiceRow>,
  canSelect: boolean
): WizardServiceRow {
  const next = { ...row, ...patch };
  if (patch.price !== undefined && patch.zeroConfirmed === undefined) next.zeroConfirmed = false;
  // Czas wybrany przez salon zastępuje przeliczony z cennika — informacja znika.
  if (patch.duration !== undefined && patch.importNote === undefined) delete next.importNote;
  const wasBlank = row.name === "" && row.price === "";
  const typed = (patch.name ?? "").trim() !== "" || (patch.price ?? "").trim() !== "";
  if (row.own && !row.saved && !row.selected && patch.selected === undefined && wasBlank && typed && canSelect) {
    next.selected = true;
  }
  return next;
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
