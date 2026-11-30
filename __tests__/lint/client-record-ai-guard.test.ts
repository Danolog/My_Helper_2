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
//   cała tabela jako wartość w selekcie (`client: clients`),
//   `select()` bez listy kolumn z `clients` / `appointments`, spread wiersza
//   (`...row.client`, `...appointment`), zapytanie relacyjne
//   `query.clients.findFirst` / `findMany` i `with: { client: true }`.
// Dozwolone są wyłącznie odwołania z ALLOWED_REFERENCES, z dokładną liczbą
// wystąpień w każdym pliku; zniknięcie dzisiejszego odwołania z widoku skanu
// też jest czerwone (lista nie gnije, a skan nie przechodzi cicho na „0”).
// Podsumowanie wizyty czyta wiersze klienta i wizyty całe
// (`appointment: appointments, client: clients`) i ma je w liczbach. Pola, które
// podsumowanie wysyła do modelu, pilnuje test zakresu (`ai-auto-summary-scope`).
//
// Ograniczenia skanu tekstowego (odwołanie niewidoczne): `select()` bez listy
// kolumn z tabeli łączonej z klientem w `leftJoin` (`select().from(reviews)
// .leftJoin(clients, …)`), pole czytane z wiersza pod inną nazwą (`row.notes`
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
  [/(?<=\b[\w$]+\s*:\s*)\b(clients|appointments)\b(?=\s*[,}])/g, "cały wiersz "],
  // `select()` bez listy kolumn, także z `.from(...)` w następnej linii.
  [/\.select\(\s*\)\s*\.from\(\s*(clients|appointments)\b/g, "select().from "],
  // Spread wiersza do obiektu albo promptu: `...row.client`, `...appointment`.
  [/\.\.\.\s*(?:[\w$]+\.)*(clients?|appointments?)\b/g, "spread "],
  // Zapytania relacyjne Drizzle.
  [/\bquery\.(clients|appointments)\.find(?:First|Many)\b/g, "query "],
  [/\b(clients?|appointments?)\s*:\s*true\b/g, "with "],
];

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
  for (const [pattern, prefix] of FULL_ROW_PATTERNS) {
    for (const m of code.matchAll(pattern)) {
      refs.push({ file, line: lineAt(code, m.index!), name: prefix + m[1] });
    }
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
