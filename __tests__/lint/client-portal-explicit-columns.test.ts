// @vitest-environment node
// Strażnik tras portalu klientki (`src/app/api/client/**`): odczyt i zapis
// z jawną listą kolumn. `select()` / `selectDistinct()` bez listy kolumn
// i `returning()` bez listy zwracają cały wiersz, więc nowa kolumna tabeli
// (np. notatka personelu) trafiłaby do odpowiedzi albo do pamięci trasy bez
// decyzji. Kryterium 19 (raport Ryana, uwagi U1, U2, U4).
//
// Skan tekstu plików `.ts` z pominięciem komentarzy. Nie widzi zapytań
// złożonych poza tym katalogiem (pomocniki z `src/lib`) ani surowego SQL.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const PORTAL_API_DIR = path.join(ROOT, "src/app/api/client");

/** Pliki, które skan musi widzieć (kotwica przeciw cichemu „0 plików”). */
const REQUIRED_SCANNED = [
  "src/app/api/client/appointments/[id]/review/route.ts",
  "src/app/api/client/waiting-list/[id]/route.ts",
  "src/app/api/client/waiting-list/route.ts",
];

const FULL_ROW_CALL = /\.(select|selectDistinct|returning)\(\s*\)/g;

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

/** Tekst bez komentarzy, z zachowaniem nowych linii (numery linii bez zmian). */
function stripComments(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, before: string) => before + blank(m.slice(before.length)));
}

function findFullRowCalls(file: string, text: string): string[] {
  const code = stripComments(text);
  return [...code.matchAll(FULL_ROW_CALL)].map(
    (m) => `${file}:${code.slice(0, m.index).split("\n").length} .${m[1]}()`
  );
}

const files = walk(PORTAL_API_DIR).map((abs) => ({
  file: path.relative(ROOT, abs).split(path.sep).join("/"),
  text: fs.readFileSync(abs, "utf8"),
}));

describe("trasy portalu klientki: jawna lista kolumn w select i returning", () => {
  it("skan widzi trasy listy oczekujących i opinii", () => {
    const scanned = files.map((f) => f.file);
    expect(REQUIRED_SCANNED.filter((f) => !scanned.includes(f))).toEqual([]);
  });

  it("żadna trasa portalu nie czyta ani nie zwraca całego wiersza", () => {
    const violations = files.flatMap((f) => findFullRowCalls(f.file, f.text));
    expect(violations, "podaj jawną listę kolumn (pola, których klientka potrzebuje)").toEqual([]);
  });
});

describe("findFullRowCalls — rozpoznawanie wzorców", () => {
  it("select(), selectDistinct() i returning() bez listy → wykryte z numerem linii", () => {
    const src = "db.select()\n  .from(clients);\ndb.selectDistinct( ).from(x);\ndb.insert(t).values(v).returning();";
    expect(findFullRowCalls("x.ts", src)).toEqual(["x.ts:1 .select()", "x.ts:3 .selectDistinct()", "x.ts:4 .returning()"]);
  });

  it("lista kolumn i komentarze → pomijane", () => {
    const src = [
      "db.select({ id: clients.id }).from(clients);",
      "db.insert(t).values(v).returning(COLUMNS);",
      "// db.select().from(clients)",
      "/* .returning() */",
    ].join("\n");
    expect(findFullRowCalls("x.ts", src)).toEqual([]);
  });
});
