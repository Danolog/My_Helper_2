// @vitest-environment node
/**
 * Strażnik statyczny: kod serwera (`src/app/api/**`, `src/lib/**`) nie liczy
 * godzin ani dni zegarem procesu. Serwer (Cloud Run) działa w UTC, a godziny
 * i dni salonu to czas Europe/Warsaw — `getHours/setHours/getDay/getDate/
 * setDate` i `new Date(rok, miesiąc, dzień)` dają wynik przesunięty o 1–2 h
 * albo o dzień przy granicy doby. Zamiast nich: `@/lib/salon-clock`
 * (`dayKeyInSalonZone`, `salonDayStart/End`, `salonRangeStart/End`,
 * `salonMonthStart`, `weekdayOfDayKey`…).
 *
 * Wyjątki (BASELINE) to miejsca świadomie zostawione, każde z uzasadnieniem.
 * Liczba wystąpień w pliku jest zapadką: więcej = nowe naruszenie, mniej =
 * nieaktualny wyjątek do obniżenia albo usunięcia.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["src/app/api", "src/lib"];

/**
 * Metoda zegara procesu albo konstruktor `new Date(a, b, …)` z co najmniej
 * dwoma argumentami (rok, miesiąc, dzień w strefie procesu). Pierwszy argument
 * może zawierać jedno wywołanie z nawiasami, np. `new Date(now.getFullYear(), …)`;
 * `new Date(Date.UTC(y, m, d))` i `new Date(iso)` nie pasują.
 */
const PROCESS_CLOCK =
  /\.(getHours|setHours|getDay|getDate|setDate)\(|new Date\(\s*[^()"'`,]+(?:\([^()]*\))?[^()"'`,]*,/g;

interface BaselineEntry {
  count: number;
  reason: string;
}

const ROLLING_WINDOW =
  "okno kroczące N dni od teraz (setDate ± N na chwili now), nie granica dnia kalendarzowego; w UTC to dokładnie N × 24 h";

const BASELINE: Record<string, BaselineEntry> = {
  "src/app/api/ai/business/analytics/route.ts": { count: 4, reason: ROLLING_WINDOW },
  "src/app/api/ai/business/review-alerts/route.ts": { count: 2, reason: ROLLING_WINDOW },
  "src/app/api/ai/usage/route.ts": { count: 2, reason: ROLLING_WINDOW },
  "src/app/api/notifications/we-miss-you/route.ts": { count: 4, reason: ROLLING_WINDOW },
  "src/app/api/register-subscription/route.ts": {
    count: 2,
    reason: "koniec triala = chwila rejestracji + 14 dni (okno kroczące), nie granica dnia salonu",
  },
  "src/lib/ai/business/alerts.ts": { count: 10, reason: ROLLING_WINDOW },
  "src/lib/ai/business/chat.ts": { count: 2, reason: ROLLING_WINDOW },
  "src/lib/ai/business/suggestions.ts": { count: 6, reason: ROLLING_WINDOW },
  "src/app/api/payments/route.ts": {
    count: 4,
    reason:
      "dług: koniec zakresu dat listy płatności w strefie procesu (dateTo + 1 dzień); ścieżka płatności — osobne zadanie z recenzją płatności, nie ten PR",
  },
  "src/app/api/subscriptions/payments/route.ts": {
    count: 2,
    reason:
      "dług: koniec zakresu dat historii płatności subskrypcji w strefie procesu; ścieżka płatności — osobne zadanie z recenzją płatności",
  },
  "src/app/api/reports/monthly-comparison/route.ts": {
    count: 2,
    reason:
      "dług: granice porównywanych miesięcy w strefie procesu (razem z kubełkami getMonth w yearly-comparison) — osobne zadanie, poza listą tego PR",
  },
  "src/app/api/reports/yearly-comparison/route.ts": {
    count: 2,
    reason:
      "dług: granice roku w strefie procesu i miesiąc wizyty z getMonth — osobne zadanie, poza listą tego PR",
  },
  "src/app/api/promotions/check-happy-hours/route.ts": {
    count: 1,
    reason:
      "dzień tygodnia z `new Date(dateKey + \"T…\")` — parsowanie i odczyt w tej samej strefie, wynik poprawny",
  },
  "src/lib/schedule-utils.ts": {
    count: 1,
    reason:
      "dzień tygodnia z `new Date(date + \"T00:00:00\")` — parsowanie i odczyt w tej samej strefie, wynik poprawny",
  },
  "src/lib/salon-working-hours.ts": {
    count: 1,
    reason: "awaryjny powrót, gdy Intl zwróci nieznany skrót dnia (w praktyce nieosiągalny)",
  },
  "src/lib/date-utils.ts": {
    count: 11,
    reason:
      "kod przeglądarki: importują go tylko komponenty kalendarza panelu (src/app/dashboard/calendar, src/components/calendar), liczy w strefie użytkownika",
  },
  "src/lib/server/system/seed.ts": {
    count: 2,
    reason: "dane przykładowe seeda (godziny wizyt demo), nie logika salonu",
  },
};

/** Komentarze wycinamy z zachowaniem numerów linii; `//` po `:` (URL) zostaje. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

export function countProcessClockCalls(src: string): number {
  return [...stripComments(src).matchAll(PROCESS_CLOCK)].length;
}

export function findProcessClockViolations(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    const found = countProcessClockCalls(src);
    const allowed = BASELINE[file]?.count ?? 0;
    if (found > allowed) {
      out.push(`${file}: ${found} wywołań zegara procesu (dozwolone ${allowed}) — użyj @/lib/salon-clock`);
    }
  }
  return out;
}

function walk(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return walk(rel);
    return /\.(ts|tsx)$/.test(e.name) ? [rel] : [];
  });
}

function readSources(): Record<string, string> {
  const files = SCANNED_DIRS.flatMap(walk);
  return Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]));
}

describe("strażnik: kod serwera bez zegara procesu (getHours/setHours/getDay/getDate/setDate/new Date(y,m,d))", () => {
  const sources = readSources();

  it("skan widzi pliki serwera (strażnik nie sprawdza pustki)", () => {
    expect(Object.keys(sources)).toContain("src/lib/salon-clock.ts");
    expect(Object.keys(sources).some((f) => f.startsWith("src/app/api/"))).toBe(true);
  });

  it("repo: zero nowych naruszeń", () => {
    expect(findProcessClockViolations(sources)).toEqual([]);
  });

  it("wyjątki są aktualne: liczba wystąpień równa wpisowi (mniej = obniż albo usuń wyjątek)", () => {
    const stale = Object.entries(BASELINE)
      .filter(([file, entry]) => countProcessClockCalls(sources[file] ?? "") !== entry.count)
      .map(([file, entry]) => `${file}: wpis ${entry.count}, w kodzie ${countProcessClockCalls(sources[file] ?? "")}`);
    expect(stale).toEqual([]);
  });

  it("każdy wyjątek ma uzasadnienie", () => {
    for (const [file, entry] of Object.entries(BASELINE)) {
      expect(entry.reason.length, file).toBeGreaterThan(20);
      expect(entry.count, file).toBeGreaterThan(0);
    }
  });
});

describe("strażnik zegara procesu — test kontrolny (podrzucone naruszenia są łapane)", () => {
  it.each([
    ["endDate.setHours(23, 59, 59, 999);"],
    ["const h = d.getHours();"],
    ["const dow = startDate.getDay();"],
    ["const day = today.getDate();"],
    ["weekStart.setDate(weekStart.getDate() + 1);"],
    ["const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);"],
    ["const start = new Date(year, month - 1, 1, 0, 0, 0, 0);"],
  ])("%s", (line) => {
    const v = findProcessClockViolations({ "src/app/api/x/route.ts": `const a = 1;\n${line}\n` });
    expect(v).toHaveLength(1);
    expect(v[0]).toContain("src/app/api/x/route.ts");
  });

  it("nowe wystąpienie w pliku z wyjątkiem przekracza zapadkę", () => {
    const file = "src/lib/date-utils.ts";
    const src = readSources()[file]!;
    expect(findProcessClockViolations({ [file]: src })).toEqual([]);
    expect(findProcessClockViolations({ [file]: `${src}\nconst x = new Date().getHours();\n` })).toHaveLength(1);
  });

  it.each([
    ["new Date(Date.UTC(year, month - 1, day))"],
    ["new Date(`${dayKey}T00:00:00Z`)"],
    ["new Date(start.getTime() + 60_000)"],
    ["new Date(value)"],
    ["d.getUTCDay(); d.setUTCDate(1); d.getUTCHours();"],
    ["// komentarz: d.getHours()"],
    ["/* blok: new Date(y, m, d) */"],
    ['const url = "https://example.invalid"; // d.getDay()'],
  ])("nie łapie: %s", (code) => {
    expect(countProcessClockCalls(code)).toBe(0);
  });
});
