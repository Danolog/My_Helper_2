// @vitest-environment node
/**
 * Strażnik bramki planu: każda metoda trasy funkcji planu Pro woła bramkę
 * planu z `@/lib/server/plan-gate` z nazwą tej funkcji —
 * `requirePlanFeature(salonId, "<funkcja>")` (odczyt, zadania systemowe) albo
 * `requireWritablePlanFeature(salonId, "<funkcja>")` (zapis; najpierw tryb
 * tylko do odczytu) — albo stoi na jawnej liście wyjątków z uzasadnieniem.
 *
 * Powód: moduły Pro (magazyn i inne) pilnował dotąd tylko interfejs. Trasa
 * bez bramki to funkcja Pro za darmo dla salonu w planie Basic, a nowa trasa
 * magazynu bez bramki czerwieni ten test.
 *
 * Część magazynu (`inventory`):
 * - wszystkie trasy w katalogach magazynu (`ROUTE_DIRS`) i trasy magazynu
 *   poza nimi (`ROUTE_FILES`): każda eksportowana metoda HTTP woła bramkę;
 * - zakończenie wizyty (`CONDITIONAL_GATES`) nie odmawia: pomija krok
 *   zużycia materiałów, gdy `planAllows(zakres, "inventory")` jest fałszem;
 * - pokrycie: każda trasa w `src/app/api`, która importuje tabelę magazynu
 *   z `@/lib/schema`, jest trasą magazynu, wąskim wyjątkiem albo stoi
 *   w `TABLE_EXCEPTIONS` z uzasadnieniem;
 * - pokrycie pośrednie: każdy moduł w `src/lib`, który importuje tabelę
 *   magazynu (`@/lib/schema` albo ścieżką względną), stoi w
 *   `LIB_TABLE_READERS` z uzasadnieniem; moduł z bramką warunkową woła
 *   `planAllows(…, "<funkcja>")`. Trasa, która nie importuje tabel, a czyta
 *   je przez moduł z `src/lib` (wyszukiwanie AI), nie umknie: nowy moduł
 *   bez wpisu czerwieni test. Pełnego grafu importów strażnik nie buduje.
 *
 * Mechanizm (jak w `salon-write-access-guard.test.ts`): plik trasy parsuje
 * kompilator TS; dla każdej metody zbieramy jej kod i przechodnio kod funkcji
 * i stałych z najwyższego poziomu pliku, do których się odwołuje. Bramka liczy
 * się, gdy plik importuje ją z `@/lib/server/plan-gate` bez zmiany nazwy,
 * a wywołanie ma drugi argument — napis z nazwą funkcji planu.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania, nie jego miejsce. Że odmowa
 * zapada przed zapytaniem do bazy, sprawdza `__tests__/api/inventory-plan-gate.test.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { PlanFeature } from "@/lib/plan-access";

const ROOT = path.resolve(__dirname, "../..");
const API_DIR = "src/app/api";
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const PLAN_GATE_MODULE = "@/lib/server/plan-gate";
const GATE_NAMES = ["requirePlanFeature", "requireWritablePlanFeature"] as const;

type FeatureRoutes = {
  /** Katalogi, w których KAŻDA trasa należy do funkcji (także nowa). */
  dirs: readonly string[];
  /** Pojedyncze trasy funkcji poza tymi katalogami. */
  files: readonly string[];
  /** Tabele funkcji: trasa, która je importuje, musi być trasą funkcji albo wyjątkiem. */
  tables: readonly string[];
};

const FEATURE_ROUTES: Partial<Record<PlanFeature, FeatureRoutes>> = {
  inventory: {
    dirs: ["src/app/api/products", "src/app/api/product-categories"],
    files: [
      "src/app/api/appointments/[id]/materials/route.ts",
      "src/app/api/services/[id]/products/route.ts",
      "src/app/api/notifications/low-stock/route.ts",
    ],
    tables: ["products", "productCategories", "serviceProducts", "appointmentMaterials", "productUsage"],
  },
};

/**
 * Trasy, które czytają albo zapisują tabele funkcji, ale nie odmawiają —
 * bramka steruje krokiem wewnątrz. Klucz `<plik>#<METODA>` → funkcja i opis.
 * Strażnik wymaga wywołania `planAllows(…, "<funkcja>")` (z `@/lib/plan-access`)
 * i `getSalonPlanScope`, `getSalonPlanAccess` albo `requireWritableSalonPlanScope`
 * (z `@/lib/server/plan-gate`).
 */
const CONDITIONAL_GATES: Record<string, { feature: PlanFeature; reason: string }> = {
  "src/app/api/appointments/[id]/complete/route.ts#POST": {
    feature: "inventory",
    reason:
      "zakończenie wizyty działa w każdym planie; bez magazynu krok zużycia materiałów (stan, appointment_materials, alert) jest pominięty. Test: __tests__/api/appointment-complete.test.ts",
  },
};

/** Trasy z tabelami funkcji bez bramki tej funkcji, klucz `<plik>` → uzasadnienie. */
const TABLE_EXCEPTIONS: Record<string, string> = {
  "src/app/api/ai/appointments/auto-summary/route.ts":
    "podsumowanie wizyty z AI czyta materiały wizyty; cała trasa jest za bramką AI planu Pro (requireProAI)",
  "src/app/api/ai/business/analytics/route.ts":
    "analityka AI czyta niski stan magazynu; cała trasa jest tylko dla planu Pro (requireProPlan)",
  "src/app/api/appointments/[id]/invoice/route.ts":
    "faktura za wizytę: pozycje materiałów już zużytych to historia rozliczeń, nie praca w magazynie; nie ukrywamy tego, co salon już naliczył",
  "src/app/api/clients/[id]/appointments/route.ts":
    "historia wizyt klientki: materiały zużyte w dawnych wizytach to część historii zabiegu, tylko odczyt; bez bieżącego stanu magazynu (jawne kolumny produktu). Test: __tests__/api/clients-appointments-materials.test.ts",
  "src/app/api/reports/materials/route.ts": "raport zaawansowany — bramka reportsAdvanced (część raportów strażnika)",
  "src/app/api/reports/materials-profitloss/route.ts": "raport zaawansowany — bramka reportsAdvanced (część raportów strażnika)",
  "src/app/api/reports/service-profitability/route.ts": "raport zaawansowany — bramka reportsAdvanced (część raportów strażnika)",
};

/**
 * Moduły `src/lib` z tabelami funkcji planu, klucz `<plik>` → uzasadnienie.
 * `conditional`: moduł sam pomija dane funkcji, gdy zakres jej nie daje —
 * strażnik wymaga importu `planAllows` z `@/lib/plan-access` i wywołania
 * `planAllows(…, "<funkcja>")`. Bez `conditional` uzasadnienie mówi, dlaczego
 * bramka jest gdzie indziej (trasa tylko dla Pro) albo jest zbędna (retencja).
 */
type LibReader = { reason: string; conditional?: PlanFeature };

const PRO_ONLY_PLAN = "Pro-only: jedyna trasa wołająca (src/app/api/ai/business/*) ma requireProPlan — poziom AI full, plan Pro";

const LIB_TABLE_READERS: Record<string, LibReader> = {
  "src/lib/ai/search.ts": {
    reason:
      "wyszukiwanie AI to tania funkcja (Basic i Pro): warunkowo — searchByIntent daje pustą grupę produktów, gdy planAllows(zakres, \"inventory\") jest fałszem. Test: __tests__/api/ai-search.test.ts",
    conditional: "inventory",
  },
  "src/lib/ai/business/chat.ts": {
    reason: "Pro-only: trasa src/app/api/ai/business/chat woła requireProAI bez taniej funkcji — poziom AI full, plan Pro",
  },
  "src/lib/ai/business/alerts.ts": { reason: PRO_ONLY_PLAN },
  "src/lib/ai/business/suggestions.ts": { reason: PRO_ONLY_PLAN },
  "src/lib/ai/business/daily-recommendations.ts": { reason: PRO_ONLY_PLAN },
  "src/lib/ai/business/weekly-recommendations.ts": { reason: PRO_ONLY_PLAN },
  "src/lib/server/retention/anonymize-client.ts": {
    reason: "retencja i RODO: anonimizacja karty klientki czyści jej ślady także w materiałach wizyt — zadanie systemowe, w każdym planie",
  },
  "src/lib/db.ts": {
    reason: "klient bazy: import * as schema rejestruje cały schemat w Drizzle, nie czyta tabel",
  },
};

const LIB_DIR = "src/lib";
/** Moduł schematu (definiuje tabele, nie czyta ich). */
const SCHEMA_FILE = "src/lib/schema.ts";

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");

function walk(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/^route\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

function hasExportModifier(node: ts.Node): boolean {
  return (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

/** Nazwy zaimportowane z modułu bez zmiany nazwy i nie jako typ. */
function namedImports(sf: ts.SourceFile, moduleName: string): Set<string> {
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.moduleSpecifier.text !== moduleName) continue;
    const bindings = st.importClause?.namedBindings;
    if (st.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      if (!el.isTypeOnly && el.propertyName === undefined) names.add(el.name.text);
    }
  }
  return names;
}

function topLevelDeclarations(sf: ts.SourceFile): Map<string, ts.Node> {
  const decls = new Map<string, ts.Node>();
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) decls.set(st.name.text, st);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) decls.set(d.name.text, d.initializer);
      }
    }
  }
  return decls;
}

/** Wywołania osiągalne z `root` (z funkcjami pliku, do których się odwołuje). */
function reachableCalls(root: ts.Node, decls: Map<string, ts.Node>): ts.CallExpression[] {
  const calls: ts.CallExpression[] = [];
  const seen = new Set<ts.Node>();
  const queue: ts.Node[] = [root];
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) calls.push(n);
      if (ts.isIdentifier(n)) {
        const target = decls.get(n.text);
        if (target && !seen.has(target)) queue.push(target);
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
  }
  return calls;
}

const calledName = (c: ts.CallExpression) => (ts.isIdentifier(c.expression) ? c.expression.text : null);
const featureArg = (c: ts.CallExpression) => {
  const arg = c.arguments[1];
  return arg && ts.isStringLiteralLike(arg) ? arg.text : null;
};

type MethodAnalysis = {
  file: string;
  method: string;
  /** Funkcje planu, o które metoda pyta bramkę odmowy. */
  gatedFeatures: Set<string>;
  /** Funkcje planu, o które metoda pyta `planAllows` przy zakresie z bramki. */
  conditionalFeatures: Set<string>;
};

function analyzeRouteSource(file: string, text: string): MethodAnalysis[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const gateImports = namedImports(sf, PLAN_GATE_MODULE);
  const gates = new Set(GATE_NAMES.filter((g) => gateImports.has(g)));
  const scopeReaders = ["getSalonPlanScope", "getSalonPlanAccess", "requireWritableSalonPlanScope"].filter((g) => gateImports.has(g));
  const hasPlanAllows = namedImports(sf, "@/lib/plan-access").has("planAllows");
  const decls = topLevelDeclarations(sf);
  const result: MethodAnalysis[] = [];

  const add = (method: string, root: ts.Node | null) => {
    if (!HTTP_METHODS.has(method)) return;
    const calls = root ? reachableCalls(root, decls) : [];
    const gatedFeatures = new Set<string>();
    const conditionalFeatures = new Set<string>();
    const readsScope = calls.some((c) => scopeReaders.includes(calledName(c) ?? ""));
    for (const c of calls) {
      const name = calledName(c);
      const feature = featureArg(c);
      if (!name || !feature) continue;
      if (gates.has(name as (typeof GATE_NAMES)[number])) gatedFeatures.add(feature);
      if (name === "planAllows" && hasPlanAllows && readsScope) conditionalFeatures.add(feature);
    }
    result.push({ file, method, gatedFeatures, conditionalFeatures });
  };

  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && hasExportModifier(st)) add(st.name.text, st);
    if (ts.isVariableStatement(st) && hasExportModifier(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) add(d.name.text, d.initializer ?? null);
        if (ts.isObjectBindingPattern(d.name)) {
          for (const el of d.name.elements) if (ts.isIdentifier(el.name)) add(el.name.text, d.initializer ?? null);
        }
      }
    }
    // `export { GET } from "…"`: kod z innego modułu — bez analizy, liczy się jako brak bramki.
    if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && !st.isTypeOnly) {
      for (const el of st.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text;
        add(el.name.text, st.moduleSpecifier ? null : (decls.get(local) ?? null));
      }
    }
  }
  return result;
}

/** Czy specyfikator modułu wskazuje schemat: `@/lib/schema` albo ścieżka względna od `file` do `src/lib/schema`. */
function isSchemaSpecifier(spec: string, file?: string): boolean {
  if (spec === "@/lib/schema") return true;
  if (!file || !spec.startsWith(".")) return false;
  return path.posix.join(path.posix.dirname(file), spec).replace(/\.ts$/, "") === SCHEMA_FILE.replace(/\.ts$/, "");
}

/** Tabele ze schematu zaimportowane przez plik (także pod zmienioną nazwą i ścieżką względną). */
function importedSchemaTables(text: string, file?: string): Set<string> {
  const sf = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const tables = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !isSchemaSpecifier(st.moduleSpecifier.text, file)) continue;
    if (st.importClause?.isTypeOnly) continue;
    const bindings = st.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) if (!el.isTypeOnly) tables.add((el.propertyName ?? el.name).text);
    }
    // `import * as schema` — każda tabela dostępna.
    if (bindings && ts.isNamespaceImport(bindings)) tables.add("*");
  }
  return tables;
}

/** Czy moduł woła `planAllows(…, "<funkcja>")` zaimportowane z `@/lib/plan-access` bez zmiany nazwy. */
function callsPlanAllows(text: string, feature: PlanFeature): boolean {
  const sf = ts.createSourceFile("x.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (!namedImports(sf, "@/lib/plan-access").has("planAllows")) return false;
  let found = false;
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && calledName(n) === "planAllows" && featureArg(n) === feature) found = true;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** Pliki `.ts`/`.tsx` w katalogu (bez deklaracji typów). */
function walkSources(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkSources(p, acc);
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) acc.push(p);
  }
  return acc;
}

/**
 * Moduły `src/lib` z tabelami funkcji bez wpisu w `readers` (albo z wpisem
 * warunkowym bez `planAllows`). `files`: plik → treść.
 */
function uncoveredLibReaders(files: Record<string, string>, tables: readonly string[], readers: Record<string, LibReader>): string[] {
  return Object.entries(files)
    .filter(([file, text]) => {
      if (file === SCHEMA_FILE) return false;
      const imported = importedSchemaTables(text, file);
      if (!imported.has("*") && !tables.some((t) => imported.has(t))) return false;
      const entry = readers[file];
      if (!entry || entry.reason.length === 0) return true;
      return entry.conditional !== undefined && !callsPlanAllows(text, entry.conditional);
    })
    .map(([file]) => file)
    .sort();
}

const allRoutes = walk(path.join(ROOT, API_DIR)).map(rel).sort();
const allLibFiles = walkSources(path.join(ROOT, LIB_DIR)).map(rel).sort();
const source = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const featureEntries = Object.entries(FEATURE_ROUTES) as [PlanFeature, FeatureRoutes][];

/** Trasy funkcji: wszystkie w jej katalogach i wymienione pliki. */
function routesOf(cfg: FeatureRoutes): string[] {
  const inDirs = allRoutes.filter((f) => cfg.dirs.some((d) => f.startsWith(`${d}/`)));
  return [...new Set([...inDirs, ...cfg.files])].sort();
}

describe("strażnik bramki planu (requirePlanFeature w trasach funkcji Pro)", () => {
  describe.each(featureEntries)("funkcja %s", (feature, cfg) => {
    const routes = routesOf(cfg);

    it("wymienione trasy i katalogi istnieją", () => {
      for (const f of cfg.files) expect(fs.existsSync(path.join(ROOT, f)), `brak trasy ${f}`).toBe(true);
      for (const d of cfg.dirs) expect(fs.existsSync(path.join(ROOT, d)), `brak katalogu ${d}`).toBe(true);
    });

    it.each(routes)("%s: każda metoda woła bramkę planu z tą funkcją", (file) => {
      const methods = analyzeRouteSource(file, source(file));
      expect(methods.length, `${file} nie eksportuje metody HTTP`).toBeGreaterThan(0);
      const missing = methods.filter((m) => !m.gatedFeatures.has(feature)).map((m) => `${file}#${m.method}`);
      expect(
        missing,
        `metoda nie woła requirePlanFeature(…, "${feature}") ani requireWritablePlanFeature(…, "${feature}") z ${PLAN_GATE_MODULE}`
      ).toEqual([]);
    });

    it("każda trasa z tabelą funkcji ma bramkę, wąski wyjątek albo wpis w TABLE_EXCEPTIONS", () => {
      const gatedRoutes = new Set(routes);
      const conditional = new Set(Object.keys(CONDITIONAL_GATES).map((k) => k.split("#")[0]));
      const uncovered = allRoutes.filter((file) => {
        const tables = importedSchemaTables(source(file));
        const touches = tables.has("*") || cfg.tables.some((t) => tables.has(t));
        return touches && !gatedRoutes.has(file) && !conditional.has(file) && !(file in TABLE_EXCEPTIONS);
      });
      expect(uncovered, `trasa importuje tabelę funkcji ${feature}: dodaj bramkę planu albo wpis z uzasadnieniem`).toEqual([]);
    });
  });

  describe("moduły src/lib z tabelami funkcji (LIB_TABLE_READERS)", () => {
    const allTables = featureEntries.flatMap(([, cfg]) => cfg.tables);

    it("każdy moduł z tabelą funkcji ma wpis z uzasadnieniem; wpis warunkowy woła planAllows", () => {
      const files = Object.fromEntries(allLibFiles.map((f) => [f, source(f)]));
      expect(
        uncoveredLibReaders(files, allTables, LIB_TABLE_READERS),
        "moduł w src/lib importuje tabelę funkcji planu: dodaj wpis do LIB_TABLE_READERS (gdzie jest bramka) albo planAllows w module"
      ).toEqual([]);
    });

    it.each(Object.keys(LIB_TABLE_READERS))("wpis %s nie jest martwy (moduł istnieje i importuje tabelę funkcji)", (file) => {
      expect(fs.existsSync(path.join(ROOT, file)), `${file} nie istnieje — usuń wpis`).toBe(true);
      const tables = importedSchemaTables(source(file), file);
      expect(tables.has("*") || allTables.some((t) => tables.has(t)), `${file} nie importuje już tabel funkcji — usuń wpis`).toBe(true);
    });
  });

  it.each(Object.entries(CONDITIONAL_GATES))("wąski wyjątek %s pyta planAllows o swoją funkcję przy zakresie z bramki", (key, { feature, reason }) => {
    const [file, method] = key.split("#") as [string, string];
    const m = analyzeRouteSource(file, source(file)).find((x) => x.method === method);
    expect(m, `${key} nie istnieje`).toBeDefined();
    expect(m!.conditionalFeatures.has(feature), `${key}: brak planAllows(…, "${feature}") z zakresem z getSalonPlanScope`).toBe(true);
    expect(reason.length).toBeGreaterThan(0);
  });

  it.each(Object.keys(TABLE_EXCEPTIONS))("wyjątek %s nie jest martwy (trasa istnieje i importuje tabelę funkcji)", (file) => {
    expect(fs.existsSync(path.join(ROOT, file)), `${file} nie istnieje — usuń wyjątek`).toBe(true);
    const tables = importedSchemaTables(source(file));
    const allTables = featureEntries.flatMap(([, cfg]) => cfg.tables);
    expect(allTables.some((t) => tables.has(t)), `${file} nie importuje już tabel funkcji — usuń wyjątek`).toBe(true);
    expect(featureEntries.some(([, cfg]) => routesOf(cfg).includes(file)), `${file} jest trasą funkcji — usuń wyjątek`).toBe(false);
  });
});

describe("strażnik bramki planu — przypadki kontrolne na fiksturach w pamięci", () => {
  const FIXTURE = "src/app/api/fixture/route.ts";
  const IMPORT = 'import { requirePlanFeature, requireWritablePlanFeature } from "@/lib/server/plan-gate";\n';
  const gated = (src: string, method = "GET") =>
    analyzeRouteSource(FIXTURE, src).find((m) => m.method === method)?.gatedFeatures.has("inventory");

  it.each([
    ["metoda bez bramki", IMPORT + "export async function GET() { return null; }\n"],
    ["bramka innej funkcji", IMPORT + 'export async function GET() { return requirePlanFeature("s", "promotions"); }\n'],
    ["bramka bez nazwy funkcji", IMPORT + 'export async function GET() { const f = "inventory"; return requirePlanFeature("s", f); }\n'],
    ["bramka tylko w innej metodzie", IMPORT + 'export async function POST() { return requireWritablePlanFeature("s", "inventory"); }\nexport async function GET() { return null; }\n'],
    ["bramka bez importu z plan-gate", 'const requirePlanFeature = async (s: string, f: string) => null;\nexport async function GET() { return requirePlanFeature("s", "inventory"); }\n'],
    ["bramka pod zmienioną nazwą", 'import { requirePlanFeature as gate } from "@/lib/server/plan-gate";\nexport async function GET() { return gate("s", "inventory"); }\n'],
    ["metoda re-eksportowana z innego modułu", 'export { GET } from "@/lib/other-route";\n'],
  ])("czerwone: %s", (_name, src) => {
    expect(gated(src)).toBe(false);
  });

  it.each([
    ["funkcja trasy", IMPORT + 'export async function GET() { const r = await requirePlanFeature("s", "inventory"); if (r) return r; }\n'],
    ["withApiHandler", IMPORT + 'const w = (o: unknown, h: () => unknown) => h;\nexport const GET = w({}, async () => requirePlanFeature("s", "inventory"));\n'],
    ["bramka zapisu", IMPORT + 'export async function DELETE() { return requireWritablePlanFeature("s", "inventory"); }\n', "DELETE"],
    ["lokalny pomocnik", IMPORT + 'async function gate() { return requirePlanFeature("s", "inventory"); }\nexport async function GET() { return gate(); }\n'],
  ])("zielone: %s", (_name, src, method = "GET") => {
    expect(gated(src, method)).toBe(true);
  });

  it("wąski wyjątek wymaga zakresu z bramki i planAllows z tą funkcją", () => {
    const head = 'import { planAllows } from "@/lib/plan-access";\nimport { getSalonPlanScope } from "@/lib/server/plan-gate";\n';
    const ok = head + 'export async function POST() { const on = planAllows(await getSalonPlanScope("s"), "inventory"); return on; }\n';
    const noScope = 'import { planAllows } from "@/lib/plan-access";\nexport async function POST() { return planAllows("pro", "inventory"); }\n';
    const cond = (src: string) => analyzeRouteSource(FIXTURE, src).find((m) => m.method === "POST")!.conditionalFeatures.has("inventory");
    expect(cond(ok)).toBe(true);
    expect(cond(noScope)).toBe(false);
  });

  describe("moduły src/lib", () => {
    const TABLES = ["products"];
    const READERS: Record<string, LibReader> = {
      "src/lib/known.ts": { reason: "Pro-only" },
      "src/lib/cond.ts": { reason: "warunkowo", conditional: "inventory" },
    };
    const uncovered = (file: string, text: string) => uncoveredLibReaders({ [file]: text }, TABLES, READERS);

    it.each([
      ["nowy moduł z tabelą bez wpisu", "src/lib/new-reader.ts", 'import { products } from "@/lib/schema";\n'],
      ["ścieżka względna do schematu", "src/lib/ai/rel.ts", 'import { products } from "../schema";\n'],
      ["tabela pod zmienioną nazwą", "src/lib/x.ts", 'import { products as p } from "@/lib/schema";\n'],
      ["import całego schematu", "src/lib/y.ts", 'import * as s from "./schema";\n'],
      ["wpis warunkowy bez planAllows", "src/lib/cond.ts", 'import { products } from "@/lib/schema";\n'],
      [
        "wpis warunkowy z planAllows innej funkcji",
        "src/lib/cond.ts",
        'import { products } from "@/lib/schema";\nimport { planAllows } from "@/lib/plan-access";\nplanAllows(s, "promotions");\n',
      ],
    ])("czerwone: %s", (_name, file, text) => {
      expect(uncovered(file, text)).toEqual([file]);
    });

    it.each([
      ["moduł z wpisem", "src/lib/known.ts", 'import { products } from "@/lib/schema";\n'],
      [
        "wpis warunkowy z planAllows tej funkcji",
        "src/lib/cond.ts",
        'import { products } from "@/lib/schema";\nimport { planAllows } from "@/lib/plan-access";\nplanAllows(s, "inventory");\n',
      ],
      ["moduł bez tabel funkcji", "src/lib/other.ts", 'import { clients } from "@/lib/schema";\n'],
      ["tylko typ tabeli", "src/lib/types-only.ts", 'import type { products } from "@/lib/schema";\n'],
      ["sam schemat", "src/lib/schema.ts", 'export const products = {};\n'],
    ])("zielone: %s", (_name, file, text) => {
      expect(uncovered(file, text)).toEqual([]);
    });
  });

  it("pokrycie widzi tabelę pod zmienioną nazwą i import całego schematu", () => {
    expect(importedSchemaTables('import { products as p } from "@/lib/schema";').has("products")).toBe(true);
    expect(importedSchemaTables('import * as schema from "@/lib/schema";').has("*")).toBe(true);
  });
});
