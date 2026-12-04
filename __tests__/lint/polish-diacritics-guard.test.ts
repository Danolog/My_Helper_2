// @vitest-environment node
/**
 * Strażnik polskich znaków: teksty plików `.ts`/`.tsx` w `src` nie mogą przybywać
 * słów zapisanych bez ogonków („Blad”, „usluga”, „Nie udalo sie”).
 *
 * Skaner (`polish-diacritics-scanner.ts`) liczy słowa-wskaźniki w literałach
 * napisowych i tekście JSX, pomijając klucze, porównania, importy, typy
 * i wartości techniczne. Test działa jak zapadka (`polish-diacritics-ratchet.ts`)
 * względem pliku bazowego `polish-diacritics-baseline.json`
 * (plik → {słowo: liczba trafień}):
 *   - słowo z większą liczbą trafień niż w bazie, nowe słowo albo nowy plik
 *     z trafieniami = czerwone (popraw tekst na polski z ogonkami),
 *   - słowo z mniejszą liczbą trafień niż w bazie = zielone (równoległe PR-y
 *     poprawiające teksty nie mogą psuć sobie nawzajem CI); test wypisuje
 *     tylko informację z komendą UPDATE_COMMAND, która przelicza bazę w dół.
 *     Ta komenda odmawia zapisu, jeśli cokolwiek urosło.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Baseline,
  compareWithBaseline,
  countWords,
  formatChange,
  updateBaseline,
} from "./polish-diacritics-ratchet";
import { findIndicatorWords, scanSource, scanSourceStrict } from "./polish-diacritics-scanner";

const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");
const BASELINE_PATH = path.join(__dirname, "polish-diacritics-baseline.json");
const UPDATE_ENV = "UPDATE_POLISH_BASELINE";
const UPDATE_COMMAND = `${UPDATE_ENV}=1 pnpm vitest run __tests__/lint/polish-diacritics-guard.test.ts`;
/** Parsowanie kilkuset plików kompilatorem TS trwa dłużej niż domyślny limit testu w CI. */
const SCAN_TIMEOUT_MS = 120_000;

/**
 * Teksty AI biznesowego (zakładka Alerty, rekomendacje, sugestie, chat, trendy)
 * są pilnowane bez bazy: zero słów bez ogonków, na rozszerzonej liście słów.
 */
const STRICT_DIRS = ["src/app/api/ai/business", "src/lib/ai/business", "src/app/dashboard/ai-assistant"];
const STRICT_FILES = [
  "src/components/dashboard/daily-recommendations.tsx",
  "src/components/dashboard/weekly-recommendations.tsx",
];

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

/** Trafienia per słowo dla plików z trafieniami; klucze posortowane. */
function countHits(): Baseline {
  const counts: Baseline = {};
  for (const abs of walk(SRC).sort()) {
    const hits = scanSource(fs.readFileSync(abs, "utf8"), abs);
    if (hits.length > 0) counts[rel(abs)] = countWords(hits);
  }
  return counts;
}

function readBaseline(): Baseline {
  if (!fs.existsSync(BASELINE_PATH)) return {};
  return JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) as Baseline;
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

  it("łapie słowa zużycie, bieżący, śledź, szczegółowy, rozkład", () => {
    expect(scan('const t = "Zuzycie biezacego miesiaca";', "a.ts")).toEqual(["Zuzycie", "biezacego", "miesiaca"]);
    expect(scan('const t = "Sledz Szczegolowy rozklad";', "a.ts")).toEqual(["Sledz", "Szczegolowy", "rozklad"]);
    expect(scan('const k = "zuzycie_biezace"; const u = "/rozklad";', "a.ts")).toEqual([]);
  });

  it("łapie słowa zdjęcie, połączenie, zostaną, przegląd, materiałów, obsługa, potwierdzić", () => {
    expect(scan('const t = "Zdjecia nie zostana usuniete";', "a.ts")).toEqual(["Zdjecia", "zostana", "usuniete"]);
    expect(scan('const t = "Brak polaczenia, przeglad materialow";', "a.ts")).toEqual([
      "polaczenia",
      "przeglad",
      "materialow",
    ]);
    expect(scan('const t = "Skontaktuj sie z obsluga, aby potwierdzic";', "a.ts")).toEqual([
      "sie",
      "obsluga",
      "potwierdzic",
    ]);
    // „materiał” i „materiały” bez ogonków to też angielskie „material(s)” — poza wzorcem.
    expect(scan('const t = "Material i materialy";', "a.ts")).toEqual([]);
    expect(scan('const t = "Zmiana zostanie zapisana, zostaniesz wylogowany";', "a.ts")).toEqual([]);
    expect(scan('const k = "zdjecia_salonu"; const u = "/przeglad";', "a.ts")).toEqual([]);
  });

  it("tablica keywords nie ma wyjątku — wersje bez ogonków są łapane", () => {
    expect(scan('const p = { label: "Koszty", keywords: ["zuzycie"] };', "a.ts")).toEqual(["zuzycie"]);
    expect(scan('const p = { "keywords": ["zuzycie", "zużycie"] };', "a.ts")).toEqual(["zuzycie"]);
    expect(scan('const p = { keywords: ["zużycie", "koszt"] };', "a.ts")).toEqual([]);
  });

  it("nie łapie nazwy pliku w filename= (Content-Disposition), a łapie resztę tekstu", () => {
    expect(
      scan('const h = `attachment; filename="raport-zuzycie-materialow-${od}-${do_}.csv"`;', "a.ts"),
    ).toEqual([]);
    expect(scan('const h = "attachment; filename=raport-uslug.csv";', "a.ts")).toEqual([]);
    expect(scan("const h = `attachment; filename*=UTF-8''raport-uslug.csv`;", "a.ts")).toEqual([]);
    expect(scan('const h = "Blad pobierania; filename=\\"raport-uslug.csv\\"";', "a.ts")).toEqual(["Blad"]);
    // Bez zamykającego cudzysłowu w tym samym fragmencie reszta napisu nadal jest sprawdzana.
    expect(scan('const h = "filename=\\"raport-uslug.csv; Blad pobierania";', "a.ts")).toEqual(["Blad"]);
    expect(scan("const h = `filename=\"raport-${od}.csv; Blad`;", "a.ts")).toEqual(["Blad"]);
  });

  it("łapie jednowyrazowe etykiety z interpunkcją i alternatywy z ukośnikiem", () => {
    expect(scan('const b = "Blad:";', "a.ts")).toEqual(["Blad"]);
    expect(scan("const b = `Blad:${x}`;", "a.ts")).toEqual(["Blad"]);
    expect(scan('const b = "Usun?";', "a.ts")).toEqual(["Usun"]);
    expect(scan('const b = { label: "Przychod:" };', "a.ts")).toEqual(["Przychod"]);
    expect(scan('const b = "Usun/Edytuj";', "a.ts")).toEqual(["Usun"]);
  });

  it("nie łapie ścieżek, adresów ani nazw plików bez spacji", () => {
    expect(scan('const u = "/api/uslugi";', "a.ts")).toEqual([]);
    expect(scan('const u = "dashboard/uslugi";', "a.ts")).toEqual([]);
    expect(scan('const u = "https://example.com/uslugi";', "a.ts")).toEqual([]);
    expect(scan('const f = "raport-uslug.csv";', "a.ts")).toEqual([]);
    expect(scan("const f = `raport-uslug-${od}.csv`;", "a.ts")).toEqual([]);
    expect(scan("const u = `/api/uslugi?${params}`;", "a.ts")).toEqual([]);
    expect(scan('const k = "uslugi:lista";', "a.ts")).toEqual([]);
  });

  it("pomija linię z komentarzem-wyjątkiem", () => {
    expect(scan('const m = ["lip", "sie"]; // polish-diacritics-ignore', "a.ts")).toEqual([]);
    expect(scan('// polish-diacritics-ignore-next-line\nconst m = ["sie"];\nconst b = "Blad";', "a.ts")).toEqual([
      "Blad",
    ]);
    expect(scan('const el = <p>Blad {/* polish-diacritics-ignore */}</p>;')).toEqual([]);
    // Wyjątek działa tylko na swoją linię i tylko pod dokładną nazwą.
    expect(scan('const a = "sie"; // polish-diacritics-ignore\nconst b = "sie";', "a.ts")).toEqual(["sie"]);
    expect(scan('const a = "sie"; // polish-diacritics-ignored', "a.ts")).toEqual(["sie"]);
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

describe("skaner rozszerzony — teksty AI biznesowego", () => {
  const strict = (source: string, fileName = "example.tsx") => scanSourceStrict(source, fileName).map((h) => h.word);

  it("łapie słowa ze zgłoszenia: Odswiez, Ostrzezenie, Gwaltowny, wymagaja, uzupelnienia", () => {
    expect(strict("const el = <Button>Odswiez dane</Button>;")).toEqual(["Odswiez"]);
    expect(strict("const el = <Badge>{n} ostrzezen</Badge>;")).toEqual(["ostrzezen"]);
    expect(strict('const t = "Gwaltowny spadek wizyt";', "a.ts")).toEqual(["Gwaltowny"]);
    expect(strict('const t = "Krotkoterminowy spadek moze wskazywac na problem";', "a.ts")).toEqual([
      "Krotkoterminowy",
      "moze",
      "wskazywac",
    ]);
    expect(strict('const t = "Nastepujace produkty wymagaja uzupelnienia";', "a.ts")).toEqual([
      "Nastepujace",
      "wymagaja",
      "uzupelnienia",
    ]);
    expect(strict('const t = "3 produktow z niskim stanem";', "a.ts")).toEqual(["produktow"]);
  });

  it("nie łapie poprawnej polszczyzny ani poprawnych imperatywów", () => {
    expect(
      strict('const t = "Gwałtowny spadek, ostrzeżenia, wymagają uzupełnienia. Odpowiedz na opinie, wymagaj zadatku";', "a.ts"),
    ).toEqual([]);
    expect(strict('const t = "Stali klienci, rozmowa, Kliencie, stracony termin";', "a.ts")).toEqual([]);
  });
});

describe("zapadka — porównanie z bazą", () => {
  it("spadek trafień nie jest wzrostem, wzrost jest", () => {
    const down = compareWithBaseline({ "a.ts": { sie: 1 } }, { "a.ts": { sie: 3 } });
    expect(down.grown).toEqual([]);
    expect(down.shrunk).toHaveLength(1);
    expect(compareWithBaseline({ "a.ts": { sie: 4 } }, { "a.ts": { sie: 3 } }).grown).toHaveLength(1);
  });

  const capture = () => {
    const writes: string[] = [];
    return { writes, write: (content: string) => writes.push(content) };
  };

  it("liczy trafienia per słowo", () => {
    expect(countWords([{ line: 1, word: "Blad" }, { line: 2, word: "blad" }, { line: 2, word: "sie" }])).toEqual({
      blad: 2,
      sie: 1,
    });
  });

  it("wykrywa zamianę jednego słowa na inne w tym samym pliku", () => {
    const diff = compareWithBaseline({ "a.ts": { usun: 1 } }, { "a.ts": { blad: 1 } });
    expect(diff.grown).toEqual([{ file: "a.ts", word: "usun", now: 1, base: 0 }]);
    expect(diff.shrunk).toEqual([{ file: "a.ts", word: "blad", now: 0, base: 1 }]);
  });

  it("nowy plik to wzrost, usunięty plik to spadek, bez zmian to pusto", () => {
    expect(compareWithBaseline({ "b.ts": { sie: 1 } }, {}).grown).toEqual([
      { file: "b.ts", word: "sie", now: 1, base: 0 },
    ]);
    expect(compareWithBaseline({}, { "b.ts": { sie: 2 } }).shrunk).toEqual([
      { file: "b.ts", word: "sie", now: 0, base: 2 },
    ]);
    expect(compareWithBaseline({ "a.ts": { sie: 1 } }, { "a.ts": { sie: 1 } })).toEqual({ grown: [], shrunk: [] });
  });

  it("aktualizacja odmawia zapisu, gdy trafień słowa przybyło", () => {
    const { writes, write } = capture();
    expect(() => updateBaseline({ "a.ts": { blad: 2 } }, { "a.ts": { blad: 1 } }, write)).toThrow(
      /Baza może tylko maleć[\s\S]*a\.ts: „blad” 2 \(baza 1\)/,
    );
    expect(writes).toEqual([]);
  });

  it("aktualizacja odmawia zapisu przy nowym pliku, nawet gdy inny plik zmalał", () => {
    const { writes, write } = capture();
    expect(() => updateBaseline({ "a.ts": { blad: 1 }, "nowy.ts": { sie: 1 } }, { "a.ts": { blad: 3 } }, write)).toThrow(
      /nowy\.ts: „sie” 1 \(baza 0\)/,
    );
    expect(writes).toEqual([]);
  });

  it("aktualizacja zapisuje spadek: posortowane klucze i nowa linia na końcu", () => {
    const { writes, write } = capture();
    updateBaseline({ "b.ts": { sie: 1 }, "a.ts": { usun: 1, blad: 1 } }, { "a.ts": { blad: 2, usun: 1 }, "b.ts": { sie: 1 } }, write);
    expect(writes).toEqual([`${JSON.stringify({ "a.ts": { blad: 1, usun: 1 }, "b.ts": { sie: 1 } }, null, 2)}\n`]);
  });
});

describe("strażnik polskich znaków — zapadka względem bazy", () => {
  it(
    "żadne słowo w żadnym pliku nie ma więcej trafień niż w bazie (spadek jest dozwolony)",
    () => {
      const current = countHits();
      const baseline = readBaseline();
      if (process.env[UPDATE_ENV] === "1") {
        updateBaseline(current, baseline, (content) => fs.writeFileSync(BASELINE_PATH, content));
        return;
      }
      const { grown, shrunk } = compareWithBaseline(current, baseline);
      const grownFiles = [...new Set(grown.map((change) => change.file))];
      const details = grownFiles.map((file) => {
        const words = scanSource(fs.readFileSync(path.join(ROOT, file), "utf8"), file)
          .map((h) => `${h.line}:${h.word}`)
          .join(", ");
        return `${file} — ${words}`;
      });
      expect(
        grown.map(formatChange),
        "Nowe słowa bez polskich znaków w tekstach (popraw na ą ć ę ł ń ó ś ź ż):\n" + details.join("\n"),
      ).toEqual([]);
      if (shrunk.length > 0) {
        console.info(`Polskie znaki: trafień ubyło (${shrunk.length}) — zaktualizuj bazę w dół: ${UPDATE_COMMAND}`);
      }
    },
    SCAN_TIMEOUT_MS,
  );
});

describe("strażnik polskich znaków — teksty AI biznesowego bez bazy", () => {
  it(
    "żaden tekst w modułach AI biznesowego nie ma słów bez ogonków (zero trafień, bez bazy)",
    () => {
      const files = [
        ...STRICT_DIRS.flatMap((dir) => walk(path.join(ROOT, dir))),
        ...STRICT_FILES.map((file) => path.join(ROOT, file)),
      ].sort();
      expect(files.length).toBeGreaterThan(30);
      const hits = files.flatMap((abs) =>
        scanSourceStrict(fs.readFileSync(abs, "utf8"), abs).map((h) => `${rel(abs)}:${h.line} „${h.word}”`),
      );
      expect(hits, "Słowa bez polskich znaków w tekstach AI biznesowego (popraw na ą ć ę ł ń ó ś ź ż):").toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );
});
