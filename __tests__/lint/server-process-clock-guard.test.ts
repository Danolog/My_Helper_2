// @vitest-environment node
/**
 * Strażnik statyczny: kod serwera (`src/app/api/**`, `src/lib/**`) nie liczy
 * godzin, dni, miesięcy ani lat zegarem procesu. Serwer (Cloud Run) działa
 * w UTC, a kalendarz salonu to Europe/Warsaw — `getHours/setHours/getDay/
 * getDate/setDate/getMonth/setMonth/getFullYear/setFullYear`,
 * `new Date(rok, miesiąc, dzień)` i cięcie dnia z `toISOString()`
 * (`.split("T")[0]`, `.slice(0, 10)`, `.slice(0, 7)`) dają wynik
 * przesunięty o 1–2 h albo o dzień (miesiąc, rok) przy granicy doby. Zamiast
 * nich: `@/lib/salon-clock` (`dayKeyInSalonZone`, `salonYearMonth`,
 * `salonDayStart/End`, `salonRangeStart/End`, `salonMonthStart`,
 * `weekdayOfDayKey`…).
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
 * Trzy postaci zegara procesu:
 * - metoda lokalna Date (`getUTC*`/`setUTC*` nie pasują);
 * - konstruktor `new Date(a, b, …)` z co najmniej dwoma argumentami (rok,
 *   miesiąc, dzień w strefie procesu). Pierwszy argument może zawierać jedno
 *   wywołanie z nawiasami, np. `new Date(now.getFullYear(), …)`;
 *   `new Date(Date.UTC(y, m, d))` i `new Date(iso)` nie pasują;
 * - dzień albo miesiąc wycięty z `toISOString()` — to data UTC, nie salonu.
 */
const PROCESS_CLOCK = new RegExp(
  [
    /\.(?:getHours|setHours|getDay|getDate|setDate|getMonth|setMonth|getFullYear|setFullYear)\(/.source,
    /new Date\(\s*[^()"'`,]+(?:\([^()]*\))?[^()"'`,]*,/.source,
    /\.toISOString\(\)\s*\.(?:split\(\s*["'`]T["'`]\s*\)\s*\[\s*0\s*\]|(?:slice|substring)\(\s*0\s*,\s*(?:7|10)\s*\))/.source,
  ].join("|"),
  "g"
);

interface BaselineEntry {
  count: number;
  reason: string;
}

const ROLLING_WINDOW =
  "okno kroczące N dni od teraz (setDate ± N na chwili now), nie granica dnia kalendarzowego; w UTC to dokładnie N × 24 h";

const BASELINE: Record<string, BaselineEntry> = {
  "src/app/api/ai/business/analytics/route.ts": { count: 4, reason: ROLLING_WINDOW },
  "src/app/api/ai/business/review-alerts/route.ts": { count: 2, reason: ROLLING_WINDOW },
  "src/app/api/ai/usage/route.ts": {
    count: 6,
    reason:
      "okno kroczące od teraz (setDate −7, setMonth −1, setFullYear −1 na chwili now) dla licznika zużycia AI, nie granica dnia ani miesiąca salonu",
  },
  "src/app/api/notifications/we-miss-you/route.ts": {
    count: 6,
    reason:
      "4 × okno kroczące N dni od teraz (próg nieaktywności); 2 × dług: lastVisitDate i cutoffDate w odpowiedzi cięte z toISOString (data UTC, wizyta 00:00–02:00 pokazuje dzień wcześniej) — moduł zamrożony (clientMarketing), osobne zadanie",
  },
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
  "src/app/api/subscriptions/payments/[id]/receipt/route.ts": {
    count: 2,
    reason:
      "dług: rok i miesiąc w numerze potwierdzenia płatności subskrypcji z getFullYear/getMonth procesu; ścieżka płatności — osobny PR z Ethanem",
  },
  "src/app/api/reports/services-popularity/route.ts": {
    count: 1,
    reason:
      "dług: kubełek miesiąca trendu usługi z toISOString().slice(0, 7) (miesiąc UTC) — osobne zadanie, poza zakresem tego PR",
  },
  "src/lib/ai/search.ts": {
    count: 1,
    reason:
      "isoDay czyta tylko daty z calendarDay (północ UTC z klucza dnia) — zapis i odczyt w UTC, wynik poprawny",
  },
  "src/lib/last-visit.ts": {
    count: 2,
    reason:
      "dayAfter: arytmetyka klucza dnia w UTC (parsowanie z \"Z\", setUTCDate, odczyt toISOString) — wynik poprawny niezależnie od strefy",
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
    count: 15,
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

describe("strażnik: kod serwera bez zegara procesu (getHours/…/getMonth/getFullYear, new Date(y,m,d), toISOString().slice(0,10))", () => {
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
    ["const year = now.getFullYear();"],
    ['const month = String(now.getMonth() + 1).padStart(2, "0");'],
    ["startDate.setMonth(startDate.getMonth() - 1);"],
    ["d.setFullYear(2027);"],
    ['const day = d.toISOString().split("T")[0];'],
    ["const day = d.toISOString().split('T')[0];"],
    ["const day = d.toISOString().slice(0, 10);"],
    ["const monthKey = new Date(t).toISOString().slice(0, 7);"],
    ["const day = d.toISOString().substring(0, 10);"],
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
    ["d.getUTCMonth(); d.getUTCFullYear(); d.setUTCMonth(1); d.setUTCFullYear(2027);"],
    ["const at = d.toISOString();"],
    ["const s = d.toISOString().slice(11, 16);"],
    ["// komentarz: d.getHours()"],
    ["/* blok: new Date(y, m, d) */"],
    ['const url = "https://example.invalid"; // d.getDay()'],
  ])("nie łapie: %s", (code) => {
    expect(countProcessClockCalls(code)).toBe(0);
  });
});
