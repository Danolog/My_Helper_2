// @vitest-environment node
/**
 * Strażnik polskich znaków: teksty plików `.ts`/`.tsx` w `src` nie mogą przybywać
 * słów zapisanych bez ogonków („Blad”, „usluga”, „Nie udalo sie”).
 *
 * Skaner (`polish-diacritics-scanner.ts`) liczy słowa-wskaźniki w literałach
 * napisowych i tekście JSX, pomijając klucze, porównania, importy, typy
 * i wartości techniczne. Test działa jak zapadka względem pliku bazowego
 * `polish-diacritics-baseline.json` (liczba trafień na plik):
 *   - plik z większą liczbą trafień niż w bazie albo nowy plik z trafieniami
 *     = czerwone (popraw tekst na polski z ogonkami),
 *   - plik z mniejszą liczbą trafień niż w bazie = czerwone, żeby baza szła
 *     tylko w dół; przelicz ją komendą z UPDATE_COMMAND.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findIndicatorWords, scanSource } from "./polish-diacritics-scanner";

const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");
const BASELINE_PATH = path.join(__dirname, "polish-diacritics-baseline.json");
const UPDATE_ENV = "UPDATE_POLISH_BASELINE";
const UPDATE_COMMAND = `${UPDATE_ENV}=1 pnpm vitest run __tests__/lint/polish-diacritics-guard.test.ts`;
/** Parsowanie kilkuset plików kompilatorem TS trwa dłużej niż domyślny limit testu w CI. */
const SCAN_TIMEOUT_MS = 120_000;

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");

/** Pliki TS/TSX w `src/` bez deklaracji typów. */
function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules") walk(p, acc);
    } else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) {
      acc.push(p);
    }
  }
  return acc;
}

/** Liczba trafień na plik (tylko pliki z trafieniami), klucze posortowane. */
function countHits(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const abs of walk(SRC).sort()) {
    const hits = scanSource(fs.readFileSync(abs, "utf8"), abs);
    if (hits.length > 0) counts[rel(abs)] = hits.length;
  }
  return counts;
}

function readBaseline(): Record<string, number> {
  if (!fs.existsSync(BASELINE_PATH)) return {};
  return JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>;
}

describe("skaner polskich znaków — przykłady", () => {
  const scan = (source: string, fileName = "example.tsx") => scanSource(source, fileName).map((h) => h.word);

  it("łapie słowa bez ogonków w literałach, szablonach i tekście JSX", () => {
    expect(scan('toast.error("Nie udalo sie zapisac");', "a.ts")).toEqual(["udalo", "sie"]);
    expect(scan("const m = `Blad: ${code}, sprobuj ponownie`;", "a.ts")).toEqual(["Blad", "sprobuj"]);
    expect(scan("const el = <Button>Usun usluge</Button>;")).toEqual(["Usun", "usluge"]);
    expect(scan('const el = <Input placeholder="Wpisz haslo" aria-label="Zrodlo" />;')).toEqual([
      "haslo",
      "Zrodlo",
    ]);
    expect(scan('const el = <p>{"Liczba klientow"}</p>;')).toEqual(["klientow"]);
    expect(scan('const label = "Wartosc w zl";', "a.ts")).toEqual(["Wartosc", "zl"]);
    expect(scan('const t = loading ? "Wysylanie..." : "Zapisz";', "a.ts")).toEqual(["Wysylanie"]);
  });

  it("nie łapie poprawnej polszczyzny, angielskiego ani słów pokrewnych", () => {
    expect(scan('const t = "Błąd: nie udało się usunąć usługi, spróbuj ponownie";', "a.ts")).toEqual([]);
    expect(scan('const t = "Ustawienia salonu, dzisiaj, zostali, usunie";', "a.ts")).toEqual([]);
    expect(scan('const t = "Something bled into the platform";', "a.ts")).toEqual([]);
    expect(findIndicatorWords("Usługi klientów — ważność")).toEqual([]);
  });

  it("nie łapie identyfikatorów, kluczy, porównań ani komentarzy", () => {
    const source = [
      'import { uslugi } from "@/lib/uslugi";',
      "// Blad w komentarzu nie jest tekstem UI",
      "/* Usun tez nie */",
      "const usluga = 1;",
      'type Kind = "uslugi" | "klientow";',
      'const map = { "uslugi": 1, klientow: 2 };',
      'const v = map["uslugi"];',
      'if (kind === "usluga") {}',
      'switch (kind) { case "platnosc": break; }',
      'const ok = "haslo" in obj;',
      'const url = "/dashboard/uslugi";',
      'const slug = "raport-uslug";',
      'const key = "uslugi_popularnosc";',
      "const q = sql`select * from uslugi`;",
      'const mod = await import("./uslugi");',
    ].join("\n");
    expect(scan(source, "a.ts")).toEqual([]);
  });

  it("nie łapie technicznych atrybutów JSX, a łapie tekstowe", () => {
    expect(scan('const el = <Tab value="uslugi" className="uslugi" data-testid="uslugi" />;')).toEqual([]);
    expect(scan('const el = <Tab value="uslugi" title="Uslugi" />;')).toEqual(["Uslugi"]);
  });

  it("podaje numer linii trafienia", () => {
    expect(scanSource('const a = 1;\nconst b = "Blad";', "a.ts")).toEqual([{ line: 2, word: "Blad" }]);
  });
});

describe("strażnik polskich znaków — zapadka względem bazy", () => {
  it(
    "żaden plik nie ma więcej ani mniej trafień niż w bazie",
    () => {
      const current = countHits();
      if (process.env[UPDATE_ENV] === "1") {
        fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`);
        return;
      }
      const baseline = readBaseline();
      const files = new Set([...Object.keys(current), ...Object.keys(baseline)]);
      const grown: string[] = [];
      const shrunk: string[] = [];
      for (const file of [...files].sort()) {
        const now = current[file] ?? 0;
        const base = baseline[file] ?? 0;
        if (now > base) {
          const words = scanSource(fs.readFileSync(path.join(ROOT, file), "utf8"), file)
            .map((h) => `${h.line}:${h.word}`)
            .join(", ");
          grown.push(`${file}: ${now} (baza ${base}) — ${words}`);
        } else if (now < base) {
          shrunk.push(`${file}: ${now} (baza ${base})`);
        }
      }
      expect(
        grown,
        "Nowe słowa bez polskich znaków w tekstach (popraw na ą ć ę ł ń ó ś ź ż):\n" + grown.join("\n"),
      ).toEqual([]);
      expect(
        shrunk,
        `Trafień ubyło — zaktualizuj bazę w dół: ${UPDATE_COMMAND}\n` + shrunk.join("\n"),
      ).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );
});
