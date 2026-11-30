// @vitest-environment node
// Strażnik danych kartoteki klienta w zapytaniach do modelu AI.
//
// Pola kartoteki pilnowane przez strażnika trafiają do modelu wyłącznie
// w podsumowaniu wizyty, które salon włącza sam po ostrzeżeniu: preferencje,
// notatki z wizyty i z poprzednich zakończonych wizyt, historia zabiegów i użyte
// materiały. Linie klienta składa tam pomocnik `buildClientContext` z białą listą
// pól (preferencje, urodziny). Alergii i notatek o kliencie nie dostaje żadna
// funkcja AI, także podsumowanie.
// Każda inna funkcja AI ma działać bez tych danych. Strażnik nie obejmuje
// imienia klienta (życzenia urodzinowe, „tęsknimy”, odpowiedzi na opinie,
// przez `firstNameForReply`) ani treści opinii: idą do modelu w tych
// funkcjach z decyzji opisanej w `docs/policies/podprocesorzy.md`.
//
// Skan tekstu plików `.ts` i `.tsx` w `src` (z podkatalogami), z pominięciem
// komentarzy. Skanowane są:
//   1. pliki wołające model: import `getChatModel` / `generateText` /
//      `streamText` / `generateObject` / `streamObject` z `ai` albo import
//      z `@/lib/ai/model`, także dynamiczny `await import("ai")` /
//      `await import("@/lib/ai/model")` (powiadomienia cron `birthday`
//      i `we-miss-you`),
//   2. wszystkie pliki warstwy AI `src/lib/ai/**` (pomocniki budujące dane
//      dla modelu, także te, które same modelu nie wołają),
//   3. wszystkie trasy AI `src/app/api/ai/**`, także te bez importu modelu.
// Za odwołanie do kartoteki uznawane są (REFERENCE_PATTERNS):
//   `clients.preferences`, `clients.allergies`, `clients.notes`,
//   `clients.blockNote` / `block_note`, `clients.healthDataConsentAt` /
//   `health_data_consent_at`, `clients.healthDataConsentBy` /
//   `health_data_consent_by`, `appointments.notes`, `treatmentHistory` /
//   `treatment_history`, `appointmentMaterials` / `appointment_materials`,
//   `buildClientContext`, `includeBirthday` oraz samo słowo `preferences` albo
//   `allergies` (klucz selectu, pole wiersza, kolumna w surowym SQL).
// Za odwołanie uznawany jest też odczyt pełnego wiersza klienta albo wizyty
// (FULL_ROW_PATTERNS), bo niesie wszystkie pola kartoteki bez ich nazw:
//   cała tabela jako wartość w selekcie (`client: clients`, także
//   `client: schema.clients`) albo skrót właściwości (`{ review: reviews,
//   clients }`), `getTableColumns(clients)`, `select()` / `selectDistinct()` /
//   `selectDistinctOn([…])` bez listy kolumn z `clients` / `appointments`
//   (także `schema.clients`), spread wiersza (`...row.client`,
//   `...appointment`), zapytanie relacyjne `query.clients.findFirst` /
//   `findMany` oraz w `with` relacja klienta albo wizyty podana jako `true`,
//   jako obiekt bez `columns` (`client: {}`, `client: { with: … }`) albo
//   z `columns`, które wybierają `notes` / `allergies` / `preferences` /
//   `blockNote` lub wykluczają cokolwiek (`false`, czyli reszta kolumn).
// Importy (`import { clients } from …`) są pomijane przy tych wzorcach.
// Dozwolone są wyłącznie odwołania z ALLOWED_REFERENCES, z dokładną liczbą
// wystąpień w każdym pliku; zniknięcie dzisiejszego odwołania z widoku skanu
// też jest czerwone (lista nie gnije, a skan nie przechodzi cicho na „0”).
// Podsumowanie wizyty czyta wiersze klienta i wizyty całe
// (`appointment: appointments, client: clients`) i ma je w liczbach. Pola, które
// podsumowanie wysyła do modelu, pilnuje test zakresu (`ai-auto-summary-scope`).
//
// Ograniczenia skanu tekstowego (odwołanie niewidoczne): `select()` bez listy
// kolumn z tabeli łączonej z klientem w `leftJoin` (`select().from(reviews)
// .leftJoin(clients, …)` zwraca też cały wiersz klienta), `.returning()` bez
// listy kolumn po `insert` / `update` / `delete` na `clients` albo
// `appointments`, pełny wiersz przekazany bez nazwy pola
// (`JSON.stringify(row.client)`, `Object.assign({}, client)`), pole czytane z wiersza pod inną nazwą (`row.notes`
// z pełnego wiersza wizyty), surowy SQL z samą kolumną `notes`
// (`` sql`SELECT notes FROM appointments` ``; `notes` jest wzorcem tylko
// z przedrostkiem `clients.` albo `appointments.`), `//` w napisie bez
// dwukropka przed sobą wycina resztę linii, tabela importowana pod aliasem,
// dane kartoteki przekazane z pliku spoza skanowanego zbioru (np. trasa spoza `src/app/api/ai`
// bez importu modelu, która woła pomocnik spoza `src/lib/ai`), plik ładujący
// model inaczej niż wymienionymi importami (np. `import * as ai from "ai"` albo
// przez pomocnik spoza `src/lib/ai`). Tekst wpisany przez personel (czat,
// wyszukiwanie, kontekst powiadomienia, temat newslettera, opis grafiki) idzie
// do modelu bez filtrowania. Strażnik go nie widzi. Lista dokładna łapie
// zniknięcie dzisiejszego odwołania, ale nie nowe odwołanie w niewidocznej
// formie.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

/** Katalog warstwy AI skanowany w całości (punkt 2 nagłówka). */
const AI_LAYER_DIR = "src/lib/ai/";

/** Katalog tras AI skanowany w całości (punkt 3 nagłówka). */
const AI_ROUTES_DIR = "src/app/api/ai/";

/**
 * Jedyne dozwolone odwołania do kartoteki w skanowanym zbiorze:
 * plik → odwołanie → liczba wystąpień (poza komentarzami).
 */
const ALLOWED_REFERENCES: Record<string, Record<string, number>> = {
  // Podsumowanie wizyty: opcja salonu z ostrzeżeniem, jedyne miejsce wysyłki kartoteki.
  "src/app/api/ai/appointments/auto-summary/route.ts": {
    appointmentMaterials: 6,
    "appointments.notes": 1,
    "cały wiersz appointments": 1,
    "cały wiersz clients": 1,
    buildClientContext: 2,
    preferences: 1,
    treatmentHistory: 3,
  },
  // Pomocnik z białą listą pól klienta, używany tylko przez podsumowanie wizyty.
  "src/lib/ai/client-context.ts": {
    buildClientContext: 1,
    includeBirthday: 2,
    preferences: 7,
  },
};

/**
 * Pliki, które skan musi widzieć — kotwice chroniące przed cichym
 * „0 skanowanych plików” po zmianie sposobu importu modelu.
 */
const REQUIRED_SCANNED = [
  "src/app/api/ai/appointments/auto-summary/route.ts",
  "src/app/api/ai/notifications/personalize/route.ts",
  // Import dynamiczny modelu (`await import(...)`).
  "src/app/api/notifications/birthday/route.ts",
  "src/app/api/notifications/we-miss-you/route.ts",
  "src/lib/ai/business/chat.ts",
  "src/lib/ai/business/daily-recommendations.ts",
  "src/lib/ai/client-context.ts",
];

/** Wzorce odwołań do kartoteki; grupa 0 dopasowania to nazwa odwołania. */
const REFERENCE_PATTERNS: RegExp[] = [
  /\bclients\.(?:preferences|allergies|notes|blockNote|healthDataConsentAt|healthDataConsentBy)\b/g,
  /\b(?:block_note|health_data_consent_at|health_data_consent_by)\b/g,
  /\bappointments\.notes\b/g,
  /\b(?:treatmentHistory|treatment_history)\b/g,
  /\b(?:appointmentMaterials|appointment_materials)\b/g,
  /\bbuildClientContext\b/g,
  /\bincludeBirthday\b/g,
  // Samo słowo, gdy nie jest częścią `clients.preferences` (to łapie wzorzec wyżej).
  /(?<!\bclients\.)\b(?:preferences|allergies)\b/g,
];

/**
 * Odczyt pełnego wiersza klienta albo wizyty; nazwa odwołania to przedrostek
 * i grupa 1 dopasowania (tabela albo pole wiersza).
 */
const FULL_ROW_PATTERNS: [pattern: RegExp, prefix: string][] = [
  // Cała tabela jako wartość klucza w selekcie: `client: clients,`.
  // Także z przestrzeni nazw: `client: schema.clients`.
  [/(?<=\b[\w$]+\s*:\s*)(?:[\w$]+\.)?\b(clients|appointments)\b(?=\s*[,}])/g, "cały wiersz "],
  // Skrót właściwości w selekcie: `{ review: reviews, clients }`; `${appointments}`
  // w szablonie `sql` (nazwa tabeli w zapytaniu) to nie skrót.
  [/(?<=(?:(?<!\$)\{|,)\s*)\b(clients|appointments)\b(?=\s*[,}])/g, "skrót "],
  // `getTableColumns(clients)` (spread albo wartość klucza).
  [/\bgetTableColumns\(\s*(?:[\w$]+\.)?(clients|appointments)\b/g, "getTableColumns "],
  // `select()` / `selectDistinct()` / `selectDistinctOn([…])` bez listy kolumn,
  // także z `.from(...)` w następnej linii i z `schema.clients`.
  [
    /\.(?:select(?:Distinct)?\(\s*\)|selectDistinctOn\(\s*\[[^\]]*\]\s*\))\s*\.from\(\s*(?:[\w$]+\.)?(clients|appointments)\b/g,
    "select().from ",
  ],
  // Spread wiersza do obiektu albo promptu: `...row.client`, `...appointment`.
  [/\.\.\.\s*(?:[\w$]+\.)*(clients?|appointments?)\b/g, "spread "],
  // Zapytania relacyjne Drizzle.
  [/\bquery\.(clients|appointments)\.find(?:First|Many)\b/g, "query "],
  [/\b(clients?|appointments?)\s*:\s*true\b/g, "with "],
];

/** Relacja klienta albo wizyty w `with` zapytania relacyjnego. */
const WITH_OPEN = /\bwith\s*:\s*\{/g;
const WITH_RELATION = /\b(clients?|appointments?)\s*:\s*\{/g;
/** `columns`, które wybierają pole kartoteki albo cokolwiek wykluczają (reszta kolumn wraca). */
const SENSITIVE_COLUMNS = /\b(?:notes|allergies|preferences|blockNote)\s*:\s*true\b|:\s*false\b/;

/** Indeks klamry zamykającej dla `{` pod `open` (bez analizy napisów); -1 bez pary. */
function closingBrace(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Głębokość klamer w `code` od `start` do `end` (bez `end`). */
function braceDepth(code: string, start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}") depth--;
  }
  return depth;
}

/**
 * Relacje klienta albo wizyty podane w `with` jako obiekt, które zwracają pełny
 * wiersz albo pole kartoteki: obiekt bez `columns` (`client: {}`,
 * `client: { with: … }`) albo `columns` z polem kartoteki lub wykluczeniem.
 * Forma `client: true` łapie FULL_ROW_PATTERNS.
 */
function findWithRelations(code: string): { index: number; name: string }[] {
  const found: { index: number; name: string }[] = [];
  for (const w of code.matchAll(WITH_OPEN)) {
    const open = w.index! + w[0].length - 1;
    const close = closingBrace(code, open);
    if (close < 0) continue;
    const body = code.slice(open + 1, close);
    for (const rel of body.matchAll(WITH_RELATION)) {
      const relOpen = open + 1 + rel.index! + rel[0].length - 1;
      // Tylko klucze najwyższego poziomu tego `with`; zagnieżdżone łapie ich własne `with`.
      if (braceDepth(code, open, relOpen) !== 1) continue;
      const relClose = closingBrace(code, relOpen);
      if (relClose < 0) continue;
      const relBody = code.slice(relOpen + 1, relClose);
      const cols = /\bcolumns\s*:\s*\{/.exec(relBody);
      let full = !cols;
      if (cols) {
        const colsOpen = relOpen + 1 + cols.index + cols[0].length - 1;
        full = SENSITIVE_COLUMNS.test(code.slice(colsOpen + 1, closingBrace(code, colsOpen)));
      }
      if (full) found.push({ index: open + 1 + rel.index!, name: "with " + rel[1] });
    }
  }
  return found;
}

/** Tekst z wyczyszczonymi deklaracjami importu (`import { clients } from …` to nie skrót w selekcie). */
function stripImports(code: string): string {
  return code.replace(/\bimport\s+(?:type\s+)?\{[^}]*\}\s*from\s*["'][^"']+["']/g, (m) => m.replace(/[^\n]/g, " "));
}

/**
 * Import, po którym plik uznawany jest za wołający model (punkt 1 nagłówka):
 * statyczny z `ai` (nazwane funkcje modelu) albo z `@/lib/ai/model`,
 * lub dynamiczny `import("ai")` / `import("@/lib/ai/model")`.
 */
const MODEL_IMPORT =
  /import\s*\{[^}]*\b(?:getChatModel|generateText|streamText|generateObject|streamObject)\b[^}]*\}\s*from\s*["']ai["']|from\s*["']@\/lib\/ai\/model["']|import\(\s*["'](?:ai|@\/lib\/ai\/model)["']\s*\)/;

interface Reference {
  file: string;
  line: number;
  name: string;
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

/**
 * Tekst bez komentarzy `/* … *\/` i `// …`, z zachowaniem znaków nowej linii
 * (numery linii się nie przesuwają). `//` poprzedzone dwukropkiem (adres URL
 * w napisie) nie jest traktowane jako komentarz. Napisów zawierających `/*`
 * albo `//` bez dwukropka w skanowanych plikach dziś nie ma.
 */
function stripComments(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, before: string) => before + blank(m.slice(before.length)));
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/** Czy plik należy do skanowanego zbioru (wołający model, warstwa AI albo trasa AI). */
function isScanned(file: string, text: string): boolean {
  return file.startsWith(AI_LAYER_DIR) || file.startsWith(AI_ROUTES_DIR) || MODEL_IMPORT.test(text);
}

/** Wszystkie odwołania do kartoteki w jednym pliku (poza komentarzami). */
function findClientRecordReferences(file: string, text: string): Reference[] {
  const code = stripComments(text);
  const refs: Reference[] = [];
  for (const pattern of REFERENCE_PATTERNS) {
    for (const m of code.matchAll(pattern)) {
      refs.push({ file, line: lineAt(code, m.index!), name: m[0] });
    }
  }
  const rowCode = stripImports(code);
  for (const [pattern, prefix] of FULL_ROW_PATTERNS) {
    for (const m of rowCode.matchAll(pattern)) {
      refs.push({ file, line: lineAt(rowCode, m.index!), name: prefix + m[1] });
    }
  }
  for (const r of findWithRelations(rowCode)) {
    refs.push({ file, line: lineAt(rowCode, r.index), name: r.name });
  }
  return refs.sort((a, b) => a.line - b.line);
}

const scannedFiles: string[] = [];
const references: Reference[] = [];
for (const abs of walk(path.join(ROOT, "src"))) {
  const file = path.relative(ROOT, abs).split(path.sep).join("/");
  const text = fs.readFileSync(abs, "utf8");
  if (!isScanned(file, text)) continue;
  scannedFiles.push(file);
  references.push(...findClientRecordReferences(file, text));
}

describe("dane kartoteki klienta trafiają do modelu tylko w podsumowaniu wizyty", () => {
  it("skan widzi pliki wołające model i warstwę AI", () => {
    expect(REQUIRED_SCANNED.filter((f) => !scannedFiles.includes(f))).toEqual([]);
  });

  it("odwołania do kartoteki są dokładnie te z listy dozwolonych", () => {
    const perFile: Record<string, Record<string, number>> = {};
    for (const r of references) {
      const counts = (perFile[r.file] ??= {});
      counts[r.name] = (counts[r.name] ?? 0) + 1;
    }
    expect(perFile).toEqual(ALLOWED_REFERENCES);
  });

  it("poza dozwolonymi plikami nie ma żadnego odwołania do kartoteki", () => {
    const violations = references
      .filter((r) => !(r.file in ALLOWED_REFERENCES))
      .map((r) => `${r.file}:${r.line} ${r.name}`);
    expect(
      violations,
      "dane kartoteki klienta w pliku AI spoza podsumowania wizyty — usuń odwołanie albo zmień decyzję świadomie",
    ).toEqual([]);
  });

  it("dozwolone pliki należą do skanowanego zbioru (lista nie gnije)", () => {
    expect(Object.keys(ALLOWED_REFERENCES).filter((f) => !scannedFiles.includes(f))).toEqual([]);
  });

  it("w skanowanych plikach `/*` otwiera komentarz tylko na początku linii", () => {
    const offenders: string[] = [];
    for (const abs of walk(path.join(ROOT, "src"))) {
      const file = path.relative(ROOT, abs).split(path.sep).join("/");
      if (!scannedFiles.includes(file)) continue;
      fs.readFileSync(abs, "utf8").split("\n").forEach((l, i) => {
        if (l.includes("/*") && !/^\s*\/\*/.test(l)) offenders.push(`${file}:${i + 1}`);
      });
    }
    expect(offenders, "`/*` w napisie albo w komentarzu `//` ukrywa kod przed strażnikiem").toEqual([]);
  });
});

describe("findClientRecordReferences — rozpoznawanie wzorców", () => {
  it("kolumny kartoteki w selekcie → wykryte z numerem linii", () => {
    const src = "tx.select({\n  a: clients.allergies,\n  n: appointments.notes,\n})";
    expect(findClientRecordReferences("x.ts", src)).toEqual([
      { file: "x.ts", line: 2, name: "clients.allergies" },
      { file: "x.ts", line: 3, name: "appointments.notes" },
    ]);
  });

  it("clients.preferences liczone raz, nie także jako samo słowo", () => {
    expect(findClientRecordReferences("x.ts", "x = clients.preferences;").map((r) => r.name)).toEqual([
      "clients.preferences",
    ]);
  });

  it("pole wiersza, surowy SQL i tabele zabiegów → wykryte", () => {
    const src = [
      "const p = row.client.preferences;",
      "sql`SELECT allergies FROM clients`;",
      "tx.select().from(treatmentHistory);",
      "sql`SELECT * FROM appointment_materials`;",
      "buildClientContext(c);",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src).map((r) => r.name)).toEqual([
      "preferences",
      "allergies",
      "treatmentHistory",
      "appointment_materials",
      "buildClientContext",
    ]);
  });

  it("notatka o blokadzie, zgoda na dane o zdrowiu i opcja urodzin → wykryte", () => {
    const src = [
      "tx.select({ b: clients.blockNote, h: clients.healthDataConsentAt, by: clients.healthDataConsentBy });",
      "sql`SELECT block_note, health_data_consent_at, health_data_consent_by FROM clients`;",
      "buildLines(c, { includeBirthday: true });",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src).map((r) => r.name)).toEqual([
      "clients.blockNote",
      "clients.healthDataConsentAt",
      "clients.healthDataConsentBy",
      "block_note",
      "health_data_consent_at",
      "health_data_consent_by",
      "includeBirthday",
    ]);
  });

  it("komentarze pomijane; adres URL w napisie nie ucina linii", () => {
    const src = [
      "// clients.allergies w komentarzu",
      "/* appointments.notes\n w bloku */",
      'const u = "https://example.com"; const a = clients.notes;',
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src)).toEqual([
      { file: "x.ts", line: 4, name: "clients.notes" },
    ]);
  });

  it("`/*` w napisie ukrywa kod do najbliższego `*/` (ograniczenie; pilnuje test zbioru skanowanego)", () => {
    const src = 'const a = "image/*";\nconst b = clients.notes;\n/** opis */';
    expect(findClientRecordReferences("x.ts", src)).toEqual([]);
  });

  it("dawny odczyt odpowiedzi na opinię (pełne wiersze klienta i wizyty) → wykryty", () => {
    const src = [
      "tx.select({",
      "  review: reviews,",
      "  client: clients,",
      "  employee: employees,",
      "  service: services,",
      "  appointment: appointments,",
      "})",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src)).toEqual([
      { file: "x.ts", line: 3, name: "cały wiersz clients" },
      { file: "x.ts", line: 6, name: "cały wiersz appointments" },
    ]);
  });

  it("select() bez kolumn, spread wiersza i zapytania relacyjne → wykryte", () => {
    const src = [
      "tx.select()\n  .from(clients);",
      "const p = { ...row.client, ...appointment };",
      "db.query.appointments.findFirst({ with: { client: true } });",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src).map((r) => r.name)).toEqual([
      "select().from clients",
      "spread client",
      "spread appointment",
      "query appointments",
      "with client",
    ]);
  });

  it("skrót właściwości, getTableColumns, selectDistinct i tabela z przestrzeni nazw → wykryte", () => {
    const src = [
      "tx.select({ review: reviews, clients });",
      "tx.select({ appointments, s: services });",
      "tx.select({ ...getTableColumns(clients) });",
      "tx.select({ a: getTableColumns(schema.appointments) });",
      "tx.selectDistinct()\n  .from(clients);",
      "tx.selectDistinctOn([appointments.clientId]).from(appointments);",
      "tx.select().from(schema.clients);",
      "tx.select({ client: schema.clients });",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src).map((r) => r.name)).toEqual([
      "skrót clients",
      "skrót appointments",
      "getTableColumns clients",
      "getTableColumns appointments",
      "select().from clients",
      "select().from appointments",
      "select().from clients",
      "cały wiersz clients",
    ]);
  });

  it("relacja klienta albo wizyty w `with` jako obiekt z pełnym wierszem albo polem kartoteki → wykryta", () => {
    const src = [
      "db.query.reviews.findFirst({ with: { client: {} } });",
      "db.query.reviews.findMany({ with: { client: { with: { salon: true } } } });",
      "db.query.reviews.findFirst({ with: { appointment: { columns: { notes: true } } } });",
      "db.query.reviews.findFirst({ with: { client: { columns: { firstName: true, allergies: true } } } });",
      "db.query.reviews.findFirst({ with: { client: { columns: { phone: false } } } });",
      "db.query.reviews.findFirst({\n  with: {\n    appointment: { with: { client: { where: x } } },\n  },\n});",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src).map((r) => `${r.line} ${r.name}`)).toEqual([
      "1 with client",
      "2 with client",
      "3 with appointment",
      "4 allergies",
      "4 with client",
      "5 with client",
      "8 with appointment",
      "8 with client",
    ]);
  });

  it("`with` z bezpiecznymi kolumnami, import tabel i inne tabele → pomijane", () => {
    const src = [
      'import { appointments, clients, reviews } from "@/lib/schema";',
      'import type { clients as C } from "@/lib/schema";',
      "db.query.reviews.findFirst({ with: { client: { columns: { firstName: true } } } });",
      "db.query.reviews.findFirst({ with: { appointment: { columns: { id: true }, with: { service: true } } } });",
      "db.query.reviews.findFirst({ with: { service: {}, employee: { with: { salon: true } } } });",
      "tx.select({ ...getTableColumns(services) }).from(services);",
      "tx.selectDistinct().from(services);",
      "tx.select({ s: schema.services, n: clients.firstName });",
      "sql`SELECT DISTINCT ${appointments.clientId} FROM ${appointments}`;",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src)).toEqual([]);
  });

  it("zawężony select i pełne wiersze innych tabel → pomijane", () => {
    const src = [
      "tx.select({ client: { firstName: clients.firstName }, service: services });",
      "tx.select().from(services);",
      "const r = { ...row.review, ...clientName };",
    ].join("\n");
    expect(findClientRecordReferences("x.ts", src)).toEqual([]);
  });

  it("notatki innych tabel i podobne nazwy → pomijane", () => {
    const src = "reviews.notes; services.notes; notificationPreferences; userPreferencesId;";
    expect(findClientRecordReferences("x.ts", src)).toEqual([]);
  });

  it("zbiór skanowany: import modelu z `ai` albo `@/lib/ai/model`, plik warstwy AI albo trasa AI", () => {
    expect(isScanned("src/app/api/ai/x/route.ts", "export const a = 1;")).toBe(true);
    expect(isScanned("src/app/x.ts", 'import { generateText } from "ai";')).toBe(true);
    expect(isScanned("src/app/x.ts", 'import { streamText, convertToModelMessages } from "ai";')).toBe(true);
    expect(isScanned("src/app/x.ts", 'import {\n  generateText,\n  Output,\n} from "ai";')).toBe(true);
    expect(isScanned("src/app/x.ts", 'import { type LanguageModel, generateText } from "ai";')).toBe(true);
    expect(isScanned("src/app/x.ts", 'import { getChatModel } from "@/lib/ai/model";')).toBe(true);
    expect(isScanned("src/app/x.ts", 'const { getChatModel } = await import("@/lib/ai/model");')).toBe(true);
    expect(isScanned("src/app/x.ts", "const { generateText } = await import('ai');")).toBe(true);
    expect(isScanned("src/lib/ai/business/x.ts", "export const a = 1;")).toBe(true);
    expect(isScanned("src/app/x.ts", 'import type { UIMessage } from "ai";')).toBe(false);
    expect(isScanned("src/app/x.ts", 'import { db } from "@/lib/db";')).toBe(false);
  });
});
