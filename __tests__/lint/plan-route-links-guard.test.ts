/**
 * Strażnik: odnośnik do strony funkcji Pro (magazyn, rabaty, raporty
 * zaawansowane — `planFeatureForRoute`) w komponentach panelu przechodzi
 * przez filtr planu: `isRouteEnabledForModules` (jak menu, dolna nawigacja
 * i paleta) albo `usePlanFeatureState`. Inaczej salon Basic dostaje skrót do
 * karty „Dostępne w planie Pro” zamiast do funkcji, którą ma.
 *
 * Skan: każdy plik .ts/.tsx w `src/components` i `src/app/dashboard` z napisem
 * ścieżki `/dashboard/...` (po cudzysłowie, apostrofie albo backticku), dla
 * której `planFeatureForRoute` zwraca funkcję. Wyjątki — strony samych
 * funkcji Pro (stoją za `ModuleGate` / bramką raportów) i jawna lista
 * z uzasadnieniem.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planFeatureForRoute } from "@/lib/features";

const SCAN_DIRS = ["src/components", "src/app/dashboard"];

/** Napis ścieżki panelu w kodzie: zaraz po cudzysłowie, apostrofie albo backticku. */
const DASHBOARD_PATH = /["'`](\/dashboard\/[A-Za-z0-9/_-]+)/g;

/** Wywołania filtra planu, które spełniają warunek strażnika. */
const PLAN_FILTER_CALLS = ["isRouteEnabledForModules(", "usePlanFeatureState("];

/**
 * Katalogi stron funkcji Pro: odnośniki wewnątrz funkcji (lista → szczegóły,
 * powrót do listy) są za bramką strony (`ModuleGate`, bramka raportów).
 */
const PRO_FEATURE_DIRS = [
  "src/app/dashboard/products/",
  "src/app/dashboard/promotions/",
  "src/app/dashboard/promo-codes/",
  "src/app/dashboard/reports/",
];

/** Pliki z odnośnikiem do strony Pro bez filtra w tym samym pliku — z powodem. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "src/components/appointments/detail/appointment-materials.tsx":
    "karta materiałów wizyty; strona wizyty renderuje ją tylko przy usePlanFeatureState(\"inventory\") === \"available\"",
  "src/app/dashboard/pomoc/content.ts":
    "pomoc celowo linkuje do stron Pro przy tekstach „w planie Pro i w okresie próbnym” (#874): na Basic strona pokazuje kartę „Dostępne w planie Pro” z drogą do zmiany planu, a ukrycie linku ukryłoby, że funkcja istnieje.",
};

function scannedFiles(): string[] {
  return SCAN_DIRS.flatMap((dir) =>
    readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
      .map((f) => `${dir}/${f.split("\\").join("/")}`)
  ).sort();
}

function proRouteLiterals(source: string): string[] {
  return [...source.matchAll(DASHBOARD_PATH)].map((m) => m[1]!).filter((path) => planFeatureForRoute(path) !== null);
}

describe("odnośniki do stron funkcji Pro przechodzą przez filtr planu", () => {
  const files = scannedFiles();

  it("skan widzi komponenty pulpitu i historii klientki", () => {
    expect(files).toContain("src/components/dashboard/dashboard-quick-actions.tsx");
    expect(files).toContain("src/components/clients/client-history-tab.tsx");
    expect(files).toContain("src/components/dashboard/dashboard-stats-row.tsx");
  });

  it("wzorzec łapie ścieżki Pro w href, router.push i szablonie, a pomija rdzeń", () => {
    expect(proRouteLiterals('<Link href="/dashboard/products">')).toEqual(["/dashboard/products"]);
    expect(proRouteLiterals("router.push('/dashboard/promo-codes')")).toEqual(["/dashboard/promo-codes"]);
    expect(proRouteLiterals("href={`/dashboard/products/${id}`}")).toEqual(["/dashboard/products/"]);
    expect(proRouteLiterals('href="/dashboard/reports/cancellations"')).toEqual(["/dashboard/reports/cancellations"]);
    expect(proRouteLiterals('href="/dashboard/reports/revenue"')).toEqual([]);
    expect(proRouteLiterals('href="/dashboard/clients"')).toEqual([]);
  });

  it("każdy plik z odnośnikiem Pro woła filtr planu, jest stroną funkcji Pro albo wyjątkiem", () => {
    const offenders = files.filter((file) => {
      if (PRO_FEATURE_DIRS.some((dir) => file.startsWith(dir))) return false;
      if (file in EXCEPTIONS) return false;
      const source = readFileSync(join(process.cwd(), file), "utf8");
      if (proRouteLiterals(source).length === 0) return false;
      return !PLAN_FILTER_CALLS.some((call) => source.includes(call));
    });
    expect(offenders).toEqual([]);
  });

  it("wyjątki są aktualne: plik istnieje i nadal ma odnośnik Pro", () => {
    for (const file of Object.keys(EXCEPTIONS)) {
      expect(files).toContain(file);
      expect(proRouteLiterals(readFileSync(join(process.cwd(), file), "utf8")).length).toBeGreaterThan(0);
    }
  });
});
