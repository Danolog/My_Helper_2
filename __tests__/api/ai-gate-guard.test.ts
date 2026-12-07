/**
 * Strażnik bramki tras AI (statyczny odczyt źródeł, wzorzec frozen-routes-guard).
 *
 * 1. Każda trasa pod src/app/api/ai/** woła requireProAI(, requireProPlan(
 *    albo requireAIAccess( (odczyt własnego zużycia, poziom free).
 * 2. Każda trasa w src/app/api/**, która woła model, woła requireProAI(
 *    (requireProPlan nie wystarcza — bez limitu zapytań i budżetu).
 * 3. Żadna trasa nie woła isProPlan( bezpośrednio.
 * 4. Każda trasa, która woła model, zapisuje zużycie (trackAIUsage( albo
 *    withCountedModelCall( z counted-model-call.ts).
 *    4a. Zapis tylko przez withCountedModelCall: trackAIUsage wprost wyłącznie
 *        w trasach z listy DIRECT_TRACK_EXCEPTIONS (czat, obraz baneru).
 *    4b. Każde wywołanie modelu tekstu (SDK albo funkcja z src/lib z listy
 *        LIB_TEXT_MODEL_FUNCTIONS) stoi w funkcji podanej withCountedModelCall;
 *        wyjątki z listy UNCOUNTED_MODEL_CALL_EXCEPTIONS (czat).
 *    4c. Lista modułów src/lib wołających model tekstu jest pełna.
 *    4d. Funkcja podana withCountedModelCall wywołuje model najwyżej raz
 *        (jeden wiersz na wywołanie pomocnika).
 *    Reguły 4a–4d czytają drzewo składni: import z `as`, dostęp przez indeks
 *    (`ai["generateText"]`) i import przestrzeni nazw modułu z modelem albo
 *    z trackAIUsage to trafienie (fail-closed).
 * 5. Wyjątki tylko z jawnej listy, z powodem; wpis, który przestał być
 *    potrzebny albo prawdziwy, czerwieni test.
 * 7. Poziom AI każdej trasy (Basic / Pro) jest w tabeli `AI_ROUTE_TIERS` i
 *    zgadza się z funkcją, którą trasa podaje bramce. Nowa trasa AI bez wpisu
 *    czerwieni test; w działaniu i tak jest tylko dla Pro (deny by default).
 *    Forma wywołania bramki, której strażnik nie umie odczytać, czerwieni test.
 *    Trasa poziomu `free` nie woła modelu, nie zapisuje zużycia i importuje
 *    tylko moduły z białej listy `FREE_TIER_IMPORTS`; moduły `@/lib/ai/*`
 *    z tej listy (razem z tym, co importują z `@/lib/ai`) też nie wołają modelu.
 * 8. Trasy narzędzi bez konta (`ANONYMOUS_FREE_TOOL_ROUTES`, wąska lista
 *    z powodem) są wyjątkiem w regułach 2, 4, 4b i 7: nie mają salonu, więc
 *    nie mają bramki planu ani wiersza zużycia. W zamian każda leży poza
 *    `/api/ai/`, w POST woła kolejno `isFreeToolAIOn()`, walidację Zod,
 *    `checkFreeToolAILimit()` (dokładnie raz), `getChatModel()` i jedno
 *    wywołanie modelu, a nie używa `trackAIUsage` ani `withCountedModelCall`.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, it, expect } from "vitest";
import {
  CHEAP_AI_FEATURES,
  isCheapAIFeature,
  isFreeAIFeature,
} from "@/lib/ai/plan-ai-limits";
import { frozenModuleForApiPath } from "@/lib/features";

const ROOT = process.cwd();
const API_DIR = join(ROOT, "src", "app", "api");

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...routeFiles(full));
    else if (/^route\.(m|c)?[jt]sx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Kod bez komentarzy — komentarz z nazwą bramki nie może zaliczyć reguły. */
export function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Wywołanie albo import modelu (SDK AI, dostawca, helpery wołające model). */
export const MODEL_CALL =
  /\b(generateText|streamText|generateObject|streamObject|generateImage|streamBusinessChat|createAIClient|createOpenRouter|getChatModel)\s*\(|\bfrom\s*["'`](ai|@openrouter\/ai-sdk-provider|@google\/genai|@ai-sdk\/[^"'`]+)["'`]/;
const REQUIRE_PRO_AI = /\brequireProAI\s*\(/;
const REQUIRE_PRO_PLAN = /\brequireProPlan\s*\(/;
const REQUIRE_AI_ACCESS = /\brequireAIAccess\s*\(/;
const IS_PRO_PLAN = /\bisProPlan\s*\(/;
/** Zapis zużycia wprost albo przez pomocnik liczący wywołanie modelu. */
const TRACK_USAGE = /\b(trackAIUsage|withCountedModelCall)\s*\(/;
const FROZEN_GUARD = /\bfrozenModuleResponse\s*\(/;
/** Import modułów z klientem modelu (Gemini, Imagen) albo createGoogleAIClient(. */
const MODEL_MODULE_IMPORT =
  /\bfrom\s*["'`]@\/lib\/ai\/(model|google-imagen|google-veo|elevenlabs)["'`]|\bcreateGoogleAIClient\s*\(/;

type Route = { path: string; api: string; code: string };

const ROUTES: Route[] = routeFiles(API_DIR).map((file) => {
  const path = relative(ROOT, file).split(sep).join("/");
  const api = "/" + path.replace(/^src\/app\//, "").replace(/\/route\.(m|c)?[jt]sx?$/, "");
  return { path, api, code: codeOnly(readFileSync(file, "utf8")) };
});

const AI_ROUTES = ROUTES.filter((r) => r.path.startsWith("src/app/api/ai/"));
const MODEL_ROUTES = ROUTES.filter((r) => MODEL_CALL.test(r.code));

/**
 * Crony: bez sesji (CRON_SECRET), plan salonu sprawdzają przez isProPlan(salonId).
 * Zapis zużycia i budżet dla nich — osobna zmiana.
 * Warunek odmrożenia clientMarketing: oba crony najpierw sprawdzają getSalonAIAccess (flaga AI_IN_PLAN i poziom full) oraz budżet.
 */
const CRON_EXCEPTIONS: Record<string, string> = {
  "src/app/api/notifications/birthday/route.ts": "cron bez sesji, osobna zmiana",
  "src/app/api/notifications/we-miss-you/route.ts": "cron bez sesji, osobna zmiana",
};

/** Trasy zamrożone (404 przed bramką). Wpis pada, gdy moduł zostanie odmrożony. */
const FROZEN_NO_TRACK_EXCEPTIONS: Record<string, string> = {
  "src/app/api/ai/image/generate/route.ts": "zamrożone, zapis zużycia w R3-C",
  "src/app/api/ai/image/service-illustration/route.ts": "zamrożone, zapis zużycia w R3-C",
};

const isCron = (p: string) => p in CRON_EXCEPTIONS;

/**
 * Darmowe narzędzia z AI bez konta (reguła 8): model bez salonu, koszt
 * pilnują liczniki Upstash z `src/lib/free-tools/ai-limit.ts` (fail-closed)
 * i globalny sufit w `getChatModel()`. Nowy wpis wymaga zgody CTO.
 */
const ANONYMOUS_FREE_TOOL_ROUTES: Record<string, string> = {
  "src/app/api/narzedzia/opis-profilu/route.ts":
    "opis profilu bez konta (W18): bez salonu, więc bez requireProAI i wiersza zużycia; limity 3 na adres i 100 na dobę w Upstash",
};

const isAnonymousFreeTool = (p: string) => p in ANONYMOUS_FREE_TOOL_ROUTES;

/**
 * Poziom trasy w bramce: `cheap` — Basic i Pro, liczona do limitu wywołań
 * Basic; `free` — Basic i Pro, bez kosztu modelu, poza limitem (funkcja
 * z `FREE_AI_FEATURES` albo `requireAIAccess()`); `full` — tylko Pro
 * (bramka bez funkcji albo z funkcją spoza list).
 */
type RouteTier = "cheap" | "free" | "full";

/**
 * Tabela poziomów tras AI — przegląd przy każdej nowej trasie. Zmiana poziomu
 * trasy to zmiana tego, za co salon płaci: wpis tutaj i funkcja podana bramce
 * (`requireProAI({ feature: AI_FEATURE })`) muszą się zgadzać.
 *
 * Basic: trzy tanie funkcje (wyszukiwanie, opis usługi, podpis zdjęcia) —
 * `cheap`; poprawianie zdjęcia (sharp) i odczyt własnego zużycia — `free`.
 * Reszta — `full`.
 */
const AI_ROUTE_TIERS: Record<string, RouteTier> = {
  "src/app/api/ai/appointments/auto-summary/route.ts": "full",
  "src/app/api/ai/business/alerts/route.ts": "full",
  "src/app/api/ai/business/analytics/route.ts": "full",
  "src/app/api/ai/business/chat/route.ts": "full",
  "src/app/api/ai/business/daily-recommendations/route.ts": "full",
  "src/app/api/ai/business/review-alerts/route.ts": "full",
  "src/app/api/ai/business/suggestions/route.ts": "full",
  "src/app/api/ai/business/trends/route.ts": "full",
  "src/app/api/ai/business/weekly-recommendations/route.ts": "full",
  "src/app/api/ai/content/generate-description/route.ts": "cheap",
  "src/app/api/ai/content/generate-review-response/route.ts": "full",
  "src/app/api/ai/content/newsletter/route.ts": "full",
  "src/app/api/ai/content/photo-caption/route.ts": "cheap",
  "src/app/api/ai/image/banner/route.ts": "full",
  "src/app/api/ai/image/enhance/route.ts": "free",
  "src/app/api/ai/image/generate/route.ts": "full",
  "src/app/api/ai/image/service-illustration/route.ts": "full",
  "src/app/api/ai/notifications/personalize/route.ts": "full",
  "src/app/api/ai/search/route.ts": "cheap",
  "src/app/api/ai/usage/route.ts": "free",
};

/** Błąd odczytu bramki: forma wywołania, której strażnik nie umie ocenić. */
class GateReadError extends Error {}

const IDENT = /^[A-Za-z_$][\w$]*$/;
const STRING_LITERAL = /^(?:"([^"]*)"|'([^']*)')$/;

/** Indeks nawiasu zamykającego dla `code[open]` (`{` albo `(`), z pominięciem napisów. */
function matchingClose(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      // Napis: przeskok do niewyescapowanego cudzysłowu zamykającego.
      for (i++; i < code.length && code[i] !== ch; i++) if (code[i] === "\\") i++;
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new GateReadError("niezamknięty nawias w wywołaniu requireProAI");
}

/** Pola literału obiektu rozdzielone przecinkami najwyższego poziomu. */
function topLevelFields(body: string): string[] {
  const fields: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '"' || ch === "'" || ch === "`") {
      for (i++; i < body.length && body[i] !== ch; i++) if (body[i] === "\\") i++;
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") depth++;
    else if (ch === "}" || ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      fields.push(body.slice(start, i));
      start = i + 1;
    }
  }
  fields.push(body.slice(start));
  return fields.map((f) => f.trim()).filter((f) => f !== "");
}

/** Jedyna nazwa stałej, którą wolno podać bramce w `feature:`. */
const FEATURE_CONST = "AI_FEATURE";

/** Węzły, w których identyfikator wiąże nazwę (deklaracja, parametr, destrukturyzacja, import). */
const BINDING_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.ImportSpecifier,
  ts.SyntaxKind.NamespaceImport,
  ts.SyntaxKind.ImportEqualsDeclaration,
]);

function parse(code: string): ts.SourceFile {
  return ts.createSourceFile("route.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Wszystkie miejsca w pliku, które wiążą nazwę `name` (w dowolnym zasięgu). */
function bindingsOf(source: ts.SourceFile, name: string): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      BINDING_KINDS.has(node.parent.kind) &&
      (node.parent as ts.NamedDeclaration).name === node
    ) {
      out.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/**
 * Wartość stałej podanej w `feature:`. Dozwolona jest tylko `AI_FEATURE`
 * zadeklarowana raz, na poziomie modułu, jako `const AI_FEATURE = "…"`, i
 * nigdzie w pliku nieprzesłonięta (destrukturyzacja, parametr funkcji,
 * ponowna deklaracja, import). Przesłonięcie sprawia, że do bramki trafia
 * wartość z żądania albo z argumentu, a nie ta ze stałej modułu.
 */
function featureConst(code: string, name: string): string {
  const fail = (why: string) => new GateReadError(`feature: ${name} — ${why}`);
  if (name !== FEATURE_CONST) throw fail(`dozwolona jest tylko stała ${FEATURE_CONST}`);

  const bindings = bindingsOf(parse(code), name);
  if (bindings.length !== 1) throw fail(`nazwa wiązana ${bindings.length} razy (przesłonięcie albo brak deklaracji)`);

  const decl = bindings[0]!.parent;
  const list = decl.parent;
  const statement = list?.parent;
  if (
    !ts.isVariableDeclaration(decl) ||
    !ts.isVariableDeclarationList(list) ||
    !(list.flags & ts.NodeFlags.Const) ||
    list.declarations.length !== 1 ||
    !statement ||
    !ts.isVariableStatement(statement) ||
    !ts.isSourceFile(statement.parent)
  ) {
    throw fail("nie jest jedną stałą const na poziomie modułu");
  }
  let init = decl.initializer;
  if (init && ts.isAsExpression(init) && init.type.getText() === "const") init = init.expression;
  if (!init || !ts.isStringLiteral(init)) throw fail("stała nie jest samym literałem napisu");
  return init.text;
}

/** Bramki, od których zależy poziom trasy (Basic dostaje więcej niż „Pro”). */
const LEVEL_GATES = ["requireProAI", "requireAIAccess"] as const;

/**
 * Import bramki tylko jako `{ requireProAI }` / `{ requireAIAccess }` (albo
 * `import * as …`). Alias (`requireProAI as gate`), import domyślny
 * i `import … = require` rzucają błąd: wywołanie przez inną nazwę nie trafia
 * do odczytu poziomu.
 */
function assertPlainGateImport(code: string): void {
  const visit = (node: ts.Node) => {
    for (const gate of LEVEL_GATES) {
      if (ts.isImportSpecifier(node)) {
        const names = [node.propertyName?.text, node.name.text];
        if (names.includes(gate) && (node.propertyName || node.name.text !== gate)) {
          throw new GateReadError(`import ${gate} z aliasem`);
        }
      } else if (ts.isImportClause(node) && node.name?.text === gate) {
        throw new GateReadError(`domyślny import ${gate}`);
      } else if (ts.isImportEqualsDeclaration(node) && node.name.text === gate) {
        throw new GateReadError(`import ${gate} = require(…)`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(code));
}

/** Kod bez deklaracji importu z nawiasami (nazwy w imporcie to nie użycia). */
function withoutImports(code: string): string {
  return code.replace(
    /\bimport\s+(?:type\s+)?(?:[A-Za-z_$][\w$]*\s*,\s*)?\{[^}]*\}\s*from\s*["'][^"']+["'];?/g,
    "",
  );
}

/**
 * Liczba wywołań `requireAIAccess()` (Basic i Pro bez limitów). Dozwolona
 * jest tylko forma bez argumentów, jako jedyna bramka w pliku: inne użycie
 * nazwy (alias, przekazanie dalej) albo obok innej bramki rzuca błąd, bo
 * tabela mówiłaby „Pro” albo „free” dla trasy, w której Basic dostaje inny
 * zakres.
 */
export function aiAccessCalls(code: string): number {
  assertPlainGateImport(code);
  const refs = withoutImports(code).match(/\brequireAIAccess\b/g)?.length ?? 0;
  const calls = code.match(/\brequireAIAccess\s*\(\s*\)/g)?.length ?? 0;
  if (refs !== calls) {
    throw new GateReadError("requireAIAccess użyte inaczej niż przez wywołanie bez argumentów");
  }
  if (calls > 0 && (REQUIRE_PRO_AI.test(code) || REQUIRE_PRO_PLAN.test(code))) {
    throw new GateReadError("requireAIAccess razem z inną bramką w jednym pliku");
  }
  return calls;
}

/**
 * Funkcja podana każdemu wywołaniu bramki (`null` — wywołanie bez funkcji).
 *
 * Dozwolone formy: `requireProAI()` i `requireProAI({ klucz: wartość, … })`,
 * gdzie `feature` to literał napisu albo `AI_FEATURE` (stała modułu, bez
 * przesłonięć). Każda inna forma (zmienna z opcjami, rozwinięcie `...`, inna
 * nazwa, wyrażenie warunkowe, klucz wyliczany, alias bramki, alias albo
 * domyślny import) rzuca błąd: strażnik nie
 * zgaduje poziomu, bo pomyłka „Pro” przy funkcji taniej daje Basic więcej, niż
 * mówi tabela.
 */
export function gateFeatures(code: string): (string | null)[] {
  assertPlainGateImport(code);
  const refs = withoutImports(code).match(/\brequireProAI\b/g)?.length ?? 0;
  const calls = [...code.matchAll(/\brequireProAI\s*\(/g)];
  if (refs !== calls.length) {
    throw new GateReadError("requireProAI użyte inaczej niż przez bezpośrednie wywołanie");
  }

  return calls.map((call) => {
    const open = call.index + call[0].length - 1;
    const close = matchingClose(code, open);
    const arg = code.slice(open + 1, close).trim();
    if (arg === "") return null;
    if (!arg.startsWith("{") || matchingClose(arg, 0) !== arg.length - 1) {
      throw new GateReadError(`argument requireProAI nie jest literałem obiektu: ${arg}`);
    }

    let feature: string | null = null;
    let seen = false;
    for (const field of topLevelFields(arg.slice(1, -1))) {
      const pair = /^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]+)$/.exec(field);
      if (!pair) throw new GateReadError(`pole bramki nie ma postaci klucz: wartość: ${field}`);
      if (pair[1] !== "feature") continue;
      if (seen) throw new GateReadError("feature podane dwa razy");
      seen = true;
      const value = pair[2]!.trim();
      const literal = STRING_LITERAL.exec(value);
      if (literal) feature = literal[1] ?? literal[2]!;
      else if (IDENT.test(value)) feature = featureConst(code, value);
      else throw new GateReadError(`feature nie jest literałem ani stałą AI_FEATURE: ${value}`);
    }
    return feature;
  });
}

/** Poziom trasy z jej kodu: najwyższy wymagany przez którekolwiek wywołanie bramki. */
export function routeTier(code: string): RouteTier {
  const features = gateFeatures(code);
  // requireAIAccess() — jedyna bramka w pliku (aiAccessCalls) → free.
  if (aiAccessCalls(code) > 0) return "free";
  // Brak bramki, wywołanie bez funkcji albo requireProPlan → Pro.
  if (REQUIRE_PRO_PLAN.test(code) || features.length === 0) return "full";
  if (features.some((f) => f === null)) return "full";
  const named = features as string[];
  if (named.every(isFreeAIFeature)) return "free";
  if (named.every((f) => isCheapAIFeature(f) || isFreeAIFeature(f))) return "cheap";
  return "full";
}

/**
 * Biała lista importów tras poziomu `free` (z powodem). Model może się kryć
 * w module pomocniczym, więc sam kod trasy nie wystarcza: trasa `free`
 * importuje tylko stąd, a import względny albo spoza listy czerwieni test.
 * Moduły `@/lib/ai/*` z listy sprawdza osobny test (bez modelu, także
 * w tym, co importują z `@/lib/ai`).
 */
const FREE_TIER_IMPORTS: Record<string, string> = {
  sharp: "obróbka zdjęcia na serwerze, bez modelu",
  zod: "walidacja żądania",
  "drizzle-orm": "odczyt zużycia z bazy",
  "@/lib/ai/helpers": "bramka (re-eksport z gate)",
  "@/lib/ai/gate": "bramka",
  "@/lib/ai/plan-ai-limits": "limity planu",
  "@/lib/ai/usage-limits": "zużycie miesiąca i budżet planu",
  "@/lib/ai/provider-id": "nazwa dostawcy w kluczu kosztu",
  "@/lib/logger": "logi błędów trasy",
  "@/lib/safe-error": "nazwa i kod błędu do logu",
  "@/lib/own-upload-image": "odczyt zdjęcia z magazynu salonu",
  "@/lib/storage": "zapis poprawionego zdjęcia",
  "@/lib/schema": "tabela zużycia",
  "@/lib/server/repository": "odczyt w zasięgu salonu (forSalon)",
};

/** Moduły, które kod importuje: import / export … from / import() / require(). */
export function importSpecifiers(code: string): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      out.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      out.push(node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      const [arg] = node.arguments;
      out.push(arg && ts.isStringLiteral(arg) ? arg.text : "<wyrażenie>");
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(code));
  return out;
}

/**
 * Poziom `free` to „bez kosztu modelu”: zwolnienie z limitu wywołań i sufitu
 * USD wynika z nazwy funkcji podanej bramce, więc trasa tego poziomu nie może
 * wołać modelu ani zapisywać zużycia, a importuje tylko z `FREE_TIER_IMPORTS`.
 * Zwraca listę naruszeń (pusta = zgodna).
 */
export function freeTierViolations(code: string): string[] {
  const out: string[] = [];
  if (MODEL_CALL.test(code) || MODEL_MODULE_IMPORT.test(code)) out.push("woła model");
  if (TRACK_USAGE.test(code)) out.push("zapisuje zużycie (trackAIUsage)");
  for (const spec of importSpecifiers(code)) {
    if (!Object.hasOwn(FREE_TIER_IMPORTS, spec)) out.push(`import spoza białej listy: ${spec}`);
  }
  return out;
}

const AI_LIB_DIR = join(ROOT, "src", "lib", "ai");

/** Plik modułu `@/lib/ai/…` albo względnego importu z `src/lib/ai`; null poza `src/lib/ai`. */
function aiLibFile(spec: string, fromDir: string): string | null {
  let base: string;
  if (spec.startsWith("@/lib/ai/")) base = join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(fromDir, spec);
  else return null;
  if (!base.startsWith(AI_LIB_DIR + sep)) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`nie znaleziono modułu ${spec} (z ${relative(ROOT, fromDir)})`);
}

/**
 * Moduły `src/lib/ai` osiągalne z `entry` przez importy w obrębie `src/lib/ai`,
 * które wołają albo importują model. Pusta lista = moduł bezpieczny dla `free`.
 */
function aiLibModelHits(entry: string): string[] {
  const start = aiLibFile(entry, ROOT);
  if (!start) return [];
  const seen = new Set<string>();
  const hits: string[] = [];
  const stack = [start];
  while (stack.length > 0) {
    const path = stack.pop()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const code = codeOnly(readFileSync(path, "utf8"));
    if (MODEL_CALL.test(code) || MODEL_MODULE_IMPORT.test(code)) hits.push(relative(ROOT, path));
    for (const spec of importSpecifiers(code)) {
      const next = aiLibFile(spec, dirname(path));
      if (next) stack.push(next);
    }
  }
  return hits;
}

/**
 * Wywołania modelu tekstu, które w kodzie trasy muszą stać w funkcji podanej
 * `withCountedModelCall` (zapis zużycia raz na wywołanie, zasada liczenia
 * z counted-model-call.ts): funkcje SDK `ai` i funkcje z `src/lib`, które
 * same wołają model (`LIB_TEXT_MODEL_FUNCTIONS`).
 */
const SDK_TEXT_MODEL_FUNCTIONS = ["generateText", "streamText", "generateObject", "streamObject"] as const;

/**
 * Moduły `src/lib`, które wołają model tekstu, i ich funkcje wołane przez
 * trasy. Nowy moduł z wywołaniem modelu bez wpisu czerwieni test: trasa
 * mogłaby wołać go z pominięciem pomocnika i strażnik by tego nie widział.
 */
const LIB_TEXT_MODEL_FUNCTIONS: Record<string, readonly string[]> = {
  "src/lib/ai/search.ts": ["parseSearchIntent"],
  "src/lib/ai/business/chat.ts": ["streamBusinessChat"],
};

const TEXT_MODEL_INVOCATIONS: ReadonlySet<string> = new Set([
  ...SDK_TEXT_MODEL_FUNCTIONS,
  ...Object.values(LIB_TEXT_MODEL_FUNCTIONS).flat(),
]);

/**
 * Moduły z funkcjami wołającymi model tekstu i z `trackAIUsage`. Import całej
 * przestrzeni nazw takiego modułu jest trafieniem strażnika (fail-closed).
 */
const SDK_TEXT_MODEL_SOURCES: ReadonlySet<string> = new Set(["ai"]);
const TEXT_MODEL_SOURCES: ReadonlySet<string> = new Set([
  ...SDK_TEXT_MODEL_SOURCES,
  ...Object.keys(LIB_TEXT_MODEL_FUNCTIONS).map((path) => path.replace(/^src\//, "@/").replace(/\.ts$/, "")),
]);
const TRACK_USAGE_SOURCES: ReadonlySet<string> = new Set(["@/lib/ai/helpers"]);

/**
 * Trasy, którym wolno wołać `trackAIUsage` wprost (z powodem). Każda inna
 * trasa zapisuje zużycie tylko przez `withCountedModelCall`. Wpis, który
 * przestał być potrzebny albo prawdziwy, czerwieni test.
 */
const DIRECT_TRACK_EXCEPTIONS: Record<string, string> = {
  "src/app/api/ai/business/chat/route.ts":
    "czat strumieniowy: wiersz zapisany przed strumieniem, jego id dostaje tokeny po strumieniu (recordAIUsageTokens)",
  "src/app/api/ai/image/banner/route.ts":
    "wiersz obrazu Imagen (type banner) po udanym obrazie; polecenie tekstowe liczy withCountedModelCall",
};

/** Wywołania modelu tekstu poza pomocnikiem: trasa → funkcja i powód. */
const UNCOUNTED_MODEL_CALL_EXCEPTIONS: Record<string, { fn: string; reason: string }> = {
  "src/app/api/ai/business/chat/route.ts": {
    fn: "streamBusinessChat",
    reason: "strumień: zapis przed strumieniem przez trackAIUsage (DIRECT_TRACK_EXCEPTIONS)",
  },
};

/** Czy węzeł leży w funkcji podanej jako wywołanie (3. argument) `withCountedModelCall(…)`. */
function insideCountedCall(node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (!(ts.isArrowFunction(n) || ts.isFunctionExpression(n))) continue;
    const call: ts.Node = n.parent;
    if (
      ts.isCallExpression(call) &&
      ts.isIdentifier(call.expression) &&
      call.expression.text === "withCountedModelCall" &&
      call.arguments[2] === n
    ) {
      return true;
    }
  }
  return false;
}

/** Trafienie strażnika: węzeł w kodzie i nazwa, którą zgłasza test. */
type NameHit = { node: ts.Node; text: string };

/** Nazwa zgłaszana dla importu całej przestrzeni nazw modułu (`import * as x`, `import("…")`). */
const namespaceHit = (spec: string) => `import * from "${spec}"`;

/**
 * Użycia nazw z `names` w kodzie (wywołanie, alias, przekazanie dalej,
 * `ns.nazwa`, `ns["nazwa"]`), bez pozycji typu. Zwykły import nazwy nie jest
 * użyciem, ale fail-closed jest trafieniem:
 * - import z `as` (`import { generateText as gen }`): nazwa lokalna jest dla
 *   strażnika niewidoczna, a trasa aliasu tych nazw nie potrzebuje;
 * - import przestrzeni nazw albo `import()` modułu z `namespaceSources`:
 *   dostęp do nazwy przez wyliczony klucz (`ns[k]`) jest nie do odczytania.
 */
function nameReferences(
  code: string,
  names: ReadonlySet<string>,
  namespaceSources: ReadonlySet<string> = new Set(),
): NameHit[] {
  const out: NameHit[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isTypeQueryNode(node) || ts.isTypeReferenceNode(node)) return;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (!clause || clause.isTypeOnly) return;
      const spec = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : "";
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings) && namespaceSources.has(spec)) {
        out.push({ node: bindings, text: namespaceHit(spec) });
      }
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (!el.isTypeOnly && el.propertyName && names.has(el.propertyName.text) && el.propertyName.text !== el.name.text) {
            out.push({ node: el, text: el.propertyName.text });
          }
        }
      }
      return;
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      namespaceSources.has(node.arguments[0].text)
    ) {
      out.push({ node, text: namespaceHit(node.arguments[0].text) });
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      names.has(node.argumentExpression.text)
    ) {
      out.push({ node, text: node.argumentExpression.text });
    }
    if (ts.isIdentifier(node) && names.has(node.text)) out.push({ node, text: node.text });
    ts.forEachChild(node, visit);
  };
  visit(parse(code));
  return out;
}

/**
 * Wywołania modelu tekstu, które nie stoją w funkcji podanej
 * `withCountedModelCall`. Każde użycie nazwy poza pomocnikiem się liczy,
 * także alias i funkcja nazwana przekazana pomocnikowi (fail-closed).
 */
export function uncountedModelCalls(code: string): string[] {
  return nameReferences(code, TEXT_MODEL_INVOCATIONS, TEXT_MODEL_SOURCES)
    .filter((hit) => !insideCountedCall(hit.node))
    .map((hit) => hit.text);
}

/**
 * Funkcje podane `withCountedModelCall`, w których jest więcej niż jedno
 * użycie funkcji wołającej model: pomocnik zapisuje jeden wiersz na wywołanie,
 * więc drugie wywołanie modelu w tej samej funkcji nie byłoby liczone.
 * Zwraca nazwy użyć dla każdej takiej funkcji.
 */
export function multiModelCountedCalls(code: string): string[][] {
  const hits = nameReferences(code, TEXT_MODEL_INVOCATIONS, TEXT_MODEL_SOURCES);
  const out: string[][] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "withCountedModelCall"
    ) {
      const fn = node.arguments[2];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const inside = hits.filter((hit) => hit.node.pos >= fn.pos && hit.node.end <= fn.end).map((hit) => hit.text);
        if (inside.length > 1) out.push(inside);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(code));
  return out;
}

/** Liczba bezpośrednich użyć `trackAIUsage` w kodzie (wywołanie, alias, przekazanie, import z `as`, przestrzeń nazw). */
export function directTrackUses(code: string): number {
  return nameReferences(code, new Set(["trackAIUsage"]), TRACK_USAGE_SOURCES).length;
}

/** Pliki `.ts` pod `dir` (rekurencyjnie). */
function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}


/**
 * Naruszenia reguły 8 dla trasy narzędzia bez konta (pusta lista = zgodna).
 * Kolejność w POST: flaga `isFreeToolAIOn()` → walidacja (`.safeParse(`) →
 * `checkFreeToolAILimit(` (dokładnie raz w pliku) i sprawdzenie `.allowed` →
 * `getChatModel(` → jedno wywołanie modelu tekstu. Bez `trackAIUsage`
 * i `withCountedModelCall` (nie ma salonu, do którego zapisać wiersz).
 */
export function anonymousFreeToolViolations(path: string, code: string): string[] {
  const out: string[] = [];
  if (path.startsWith("src/app/api/ai/")) out.push("trasa pod /api/ai/ (reguła 1 wymaga tam bramki planu)");
  if (/\b(trackAIUsage|withCountedModelCall)\b/.test(code)) out.push("zapisuje zużycie (trackAIUsage / withCountedModelCall)");

  const limiterCalls = code.match(/\bcheckFreeToolAILimit\s*\(/g)?.length ?? 0;
  if (limiterCalls !== 1) out.push(`checkFreeToolAILimit wołane ${limiterCalls} razy, a ma być dokładnie raz`);
  const modelCalls = nameReferences(code, TEXT_MODEL_INVOCATIONS, TEXT_MODEL_SOURCES).length;
  if (modelCalls !== 1) out.push(`${modelCalls} wywołań modelu tekstu, a ma być jedno wywołanie`);

  const postStart = code.search(/export\s+async\s+function\s+POST\s*\(/);
  if (postStart < 0) return [...out, "brak funkcji POST"];
  const post = code.slice(postStart);
  const at = (re: RegExp) => post.search(re);
  const flag = at(/\bisFreeToolAIOn\s*\(/);
  const zod = at(/\.safeParse\s*\(/);
  const limit = at(/\bcheckFreeToolAILimit\s*\(/);
  const allowed = at(/\.allowed\b/);
  const model = at(/\bgetChatModel\s*\(/);
  const gen = at(/\b(generateText|streamText|generateObject|streamObject)\s*\(/);

  if (model < 0 || gen < 0) return [...out, "POST nie woła getChatModel i modelu"];
  if (flag < 0 || flag > zod || flag > model) out.push("flaga isFreeToolAIOn nie stoi przed walidacją i modelem");
  if (zod < 0 || zod > limit || zod > model) out.push("walidacja (.safeParse) nie stoi przed limitem i modelem");
  if (limit < 0 || limit > model) out.push("limit checkFreeToolAILimit nie stoi przed getChatModel");
  if (allowed < 0 || allowed < limit || allowed > model) out.push("wynik limitu (.allowed) nie jest sprawdzony przed getChatModel");
  if (model > gen) out.push("getChatModel po wywołaniu modelu");
  // Ponowienia SDK liczą się do globalnego sufitu: 1 zapytanie = do 3 wywołań.
  if (!/\bmaxRetries\s*:\s*0\b/.test(post.slice(gen))) out.push("wywołanie modelu bez maxRetries: 0");
  return out;
}

/** Wartość stałej `AI_FEATURE` trasy (nazwa funkcji w zapisie zużycia). */
function aiFeatureConst(code: string): string | null {
  return /\bconst\s+AI_FEATURE\s*=\s*["'`]([^"'`]*)["'`]/.exec(code)?.[1] ?? null;
}

describe("strażnik bramki tras AI", () => {
  it("kontrola: skaner widzi trasy (test nie jest pusty)", () => {
    expect(ROUTES.length).toBeGreaterThan(100);
    expect(AI_ROUTES.length).toBeGreaterThan(15);
    expect(MODEL_ROUTES.length).toBeGreaterThan(10);
  });

  it("1. każda trasa pod api/ai/** woła requireProAI, requireProPlan albo requireAIAccess", () => {
    const missing = AI_ROUTES.filter(
      (r) =>
        !REQUIRE_PRO_AI.test(r.code) &&
        !REQUIRE_PRO_PLAN.test(r.code) &&
        !REQUIRE_AI_ACCESS.test(r.code),
    ).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("2. każda trasa wołająca model woła requireProAI", () => {
    const missing = MODEL_ROUTES.filter(
      (r) => !isCron(r.path) && !isAnonymousFreeTool(r.path) && !REQUIRE_PRO_AI.test(r.code),
    ).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("3. żadna trasa nie woła isProPlan bezpośrednio", () => {
    const hits = ROUTES.filter(
      (r) => !isCron(r.path) && IS_PRO_PLAN.test(r.code),
    ).map((r) => r.path);
    expect(hits).toEqual([]);
  });

  it("4. każda trasa wołająca model zapisuje zużycie (trackAIUsage)", () => {
    const missing = MODEL_ROUTES.filter(
      (r) =>
        !isCron(r.path) &&
        !isAnonymousFreeTool(r.path) &&
        !(r.path in FROZEN_NO_TRACK_EXCEPTIONS) &&
        !TRACK_USAGE.test(r.code),
    ).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("4a. żadna trasa nie zapisuje zużycia z pominięciem withCountedModelCall (trackAIUsage wprost tylko z listy)", () => {
    const direct = ROUTES.filter(
      (r) =>
        !isCron(r.path) &&
        !(r.path in FROZEN_NO_TRACK_EXCEPTIONS) &&
        !(r.path in DIRECT_TRACK_EXCEPTIONS) &&
        directTrackUses(r.code) > 0,
    ).map((r) => r.path);
    expect(direct).toEqual([]);
  });

  it("4b. każde wywołanie modelu tekstu w trasie stoi w funkcji podanej withCountedModelCall", () => {
    const uncounted = MODEL_ROUTES.filter(
      (r) => !isCron(r.path) && !isAnonymousFreeTool(r.path) && !(r.path in FROZEN_NO_TRACK_EXCEPTIONS),
    )
      .map((r) => ({
        path: r.path,
        calls: uncountedModelCalls(r.code).filter((fn) => UNCOUNTED_MODEL_CALL_EXCEPTIONS[r.path]?.fn !== fn),
      }))
      .filter((x) => x.calls.length > 0);
    expect(uncounted).toEqual([]);
  });

  it("4c. lista modułów src/lib wołających model tekstu jest pełna, a ich funkcje istnieją", () => {
    const libDir = join(ROOT, "src", "lib");
    const calling = tsFiles(libDir)
      .filter(
        (file) =>
          nameReferences(readFileSync(file, "utf8"), new Set(SDK_TEXT_MODEL_FUNCTIONS), SDK_TEXT_MODEL_SOURCES).length > 0,
      )
      .map((file) => relative(ROOT, file).split(sep).join("/"))
      .sort();
    expect(calling).toEqual(Object.keys(LIB_TEXT_MODEL_FUNCTIONS).sort());
    for (const [path, fns] of Object.entries(LIB_TEXT_MODEL_FUNCTIONS)) {
      const code = codeOnly(readFileSync(join(ROOT, path), "utf8"));
      for (const fn of fns) {
        expect(new RegExp(`\\bexport\\s+(async\\s+)?function\\s+${fn}\\b`).test(code), `${path}: ${fn}`).toBe(true);
      }
    }
  });

  it("4d. funkcja podana withCountedModelCall wywołuje model najwyżej raz", () => {
    const multi = ROUTES.map((r) => ({ path: r.path, calls: multiModelCountedCalls(r.code) })).filter(
      (x) => x.calls.length > 0,
    );
    expect(multi).toEqual([]);
  });

  it("kontrola 4d: dwa wywołania modelu w jednej funkcji pomocnika to czerwony test", () => {
    expect(
      multiModelCountedCalls(`await withCountedModelCall(s, F, async () => {\n  const r = await generateText({ model });\n  return r.text;\n});`),
    ).toEqual([]);
    expect(
      multiModelCountedCalls(
        `await withCountedModelCall(s, F, async () => {\n  await generateText({ model });\n  return generateText({ model });\n});`,
      ),
    ).toEqual([["generateText", "generateText"]]);
    expect(
      multiModelCountedCalls(`await withCountedModelCall(s, F, async () => parseSearchIntent(await streamText({ model }), model));`),
    ).toEqual([["parseSearchIntent", "streamText"]]);
    // Dwa osobne wywołania pomocnika, po jednym modelu: dwa wiersze, poprawnie.
    expect(
      multiModelCountedCalls(
        `await withCountedModelCall(s, F, () => generateText({ model }));\nawait withCountedModelCall(s, F, () => generateText({ model }));`,
      ),
    ).toEqual([]);
  });

  it("kontrola 4a/4b: wywołanie poza pomocnikiem i zapis wprost to czerwony test", () => {
    const counted = `await withCountedModelCall(salonId, AI_FEATURE, async () => {\n  const r = await generateText({ model });\n  return r.text;\n});`;
    expect(uncountedModelCalls(counted)).toEqual([]);
    expect(uncountedModelCalls(`import { generateText } from "ai";\n` + counted)).toEqual([]);
    expect(uncountedModelCalls(`await withCountedModelCall(s, F, async () => parseSearchIntent(q, model));`)).toEqual([]);
    expect(
      uncountedModelCalls(`async function g() {\n  return withCountedModelCall(s, F, function () {\n    return generateText({ model });\n  });\n}`),
    ).toEqual([]);
    for (const [sample, expected] of [
      // Wywołanie przed pomocnikiem; pomocnik tylko „dla zapisu”.
      [`const r = await generateText({ model });\nawait withCountedModelCall(s, F, async () => r.text);`, ["generateText"]],
      // Jedno wywołanie przez pomocnik, drugie bez zapisu (luka reguły 4).
      [counted + `\nconst again = await generateText({ model });`, ["generateText"]],
      // Alias, przestrzeń nazw, funkcja nazwana przekazana pomocnikowi.
      [`const g = generateText;\nawait withCountedModelCall(s, F, () => g({ model }));`, ["generateText"]],
      [`import * as ai from "ai";\nawait ai.streamText({ model });`, ['import * from "ai"', "streamText"]],
      // Import z \`as\`, dostęp przez indeks, przestrzeń nazw z wyliczonym kluczem, import().
      [`import { generateText as gen } from "ai";\nawait gen({ model });`, ["generateText"]],
      [
        `import { generateText as gen } from "ai";\nawait withCountedModelCall(s, F, () => gen({ model }));`,
        ["generateText"],
      ],
      [`import { streamText as st, generateObject as go } from "ai";`, ["streamText", "generateObject"]],
      [`import { parseSearchIntent as p } from "@/lib/ai/search";`, ["parseSearchIntent"]],
      [`ai["generateText"]({ model });`, ["generateText"]],
      [`await withCountedModelCall(s, F, () => ai["generateText"]({ model }));`, []],
      [`import * as ai from "ai";\nconst k = "generate" + "Text";\nawait ai[k]({ model });`, ['import * from "ai"']],
      [`import * as chat from "@/lib/ai/business/chat";`, ['import * from "@/lib/ai/business/chat"']],
      [`const ai = await import("ai");`, ['import * from "ai"']],
      [`async function call() { return generateText({ model }); }\nawait withCountedModelCall(s, F, call);`, ["generateText"]],
      // Funkcja z src/lib wołająca model; pomocnik jako 2. argument to nie zapis.
      [`return streamBusinessChat({ salonId, model, messages });`, ["streamBusinessChat"]],
      [`await withCountedModelCall(s, async () => parseSearchIntent(q, model), F);`, ["parseSearchIntent"]],
    ] as const) {
      expect(uncountedModelCalls(sample), sample).toEqual(expected);
    }
    expect(directTrackUses(`import { trackAIUsage } from "@/lib/ai/helpers";\nconst x = 1;`)).toBe(0);
    expect(directTrackUses(`void trackAIUsage(salonId, AI_FEATURE);`)).toBe(1);
    expect(directTrackUses(`const t = trackAIUsage;\nawait t(salonId, "x");`)).toBe(1);
    expect(directTrackUses(`import * as h from "@/lib/ai/helpers";\nawait h.trackAIUsage(salonId, "x");`)).toBe(2);
    expect(directTrackUses(`import { trackAIUsage as t } from "@/lib/ai/helpers";\nvoid t(s, F);`)).toBe(1);
    expect(directTrackUses(`h["trackAIUsage"](s, F);`)).toBe(1);
    expect(directTrackUses(`import { trackAIUsage as trackAIUsage } from "@/lib/ai/helpers";`)).toBe(0);
    expect(directTrackUses(`import type { trackAIUsage as T } from "@/lib/ai/helpers";`)).toBe(0);
  });

  describe("5. lista wyjątków jest aktualna", () => {
    const byPath = new Map(ROUTES.map((r) => [r.path, r]));

    it.each(Object.keys(CRON_EXCEPTIONS))("cron %s istnieje, woła model i isProPlan", (path) => {
      const r = byPath.get(path);
      expect(r, path).toBeDefined();
      expect(MODEL_CALL.test(r!.code)).toBe(true);
      expect(IS_PRO_PLAN.test(r!.code)).toBe(true);
      expect(REQUIRE_PRO_AI.test(r!.code)).toBe(false);
      // Odmrożenie clientMarketing bez spełnienia warunku z komentarza przy
      // CRON_EXCEPTIONS czerwieni ten test, zamiast polegać na lekturze.
      expect(frozenModuleForApiPath(r!.api), r!.api).not.toBeNull();
    });

    it.each(Object.keys(FROZEN_NO_TRACK_EXCEPTIONS))(
      "%s nadal jest zamrożona i nadal potrzebuje wyjątku",
      (path) => {
        const r = byPath.get(path);
        expect(r, path).toBeDefined();
        // Odmrożenie modułu bez poprawki zapisu zużycia czerwieni ten test.
        expect(frozenModuleForApiPath(r!.api), r!.api).not.toBeNull();
        expect(FROZEN_GUARD.test(r!.code)).toBe(true);
        expect(MODEL_CALL.test(r!.code)).toBe(true);
        expect(TRACK_USAGE.test(r!.code), "zapis zużycia jest — usuń wpis z listy").toBe(false);
      },
    );

    it.each(Object.keys(DIRECT_TRACK_EXCEPTIONS))(
      "%s woła model i nadal zapisuje zużycie wprost",
      (path) => {
        const r = byPath.get(path);
        expect(r, path).toBeDefined();
        expect(MODEL_CALL.test(r!.code)).toBe(true);
        expect(directTrackUses(r!.code), "brak trackAIUsage wprost — usuń wpis z listy").toBeGreaterThan(0);
      },
    );

    it.each(Object.entries(UNCOUNTED_MODEL_CALL_EXCEPTIONS))(
      "%s nadal woła model poza pomocnikiem przez wymienioną funkcję",
      (path, { fn }) => {
        const r = byPath.get(path);
        expect(r, path).toBeDefined();
        expect(uncountedModelCalls(r!.code), "wywołanie przeszło na pomocnik — usuń wpis z listy").toContain(fn);
      },
    );

    it("każdy wpis ma powód", () => {
      for (const reason of [
        ...Object.values(CRON_EXCEPTIONS),
        ...Object.values(FROZEN_NO_TRACK_EXCEPTIONS),
        ...Object.values(DIRECT_TRACK_EXCEPTIONS),
        ...Object.values(UNCOUNTED_MODEL_CALL_EXCEPTIONS).map((e) => e.reason),
      ]) {
        expect(reason.trim().length).toBeGreaterThan(5);
      }
    });
  });

  describe("6. podsumowanie wizyty: opcja salonu przed body, wizytą i modelem", () => {
    const AUTO_SUMMARY = "src/app/api/ai/appointments/auto-summary/route.ts";
    const OPTION_HELPER = "src/lib/server/visit-summary-option.ts";
    const READ_SALON_OPTION = /\breadSalonVisitSummaryOption\s*\(/;

    it("trasa woła readSalonVisitSummaryOption, a pomocnik czyta przez forSalon i readVisitSummaryOption", () => {
      const r = ROUTES.find((x) => x.path === AUTO_SUMMARY);
      expect(r, AUTO_SUMMARY).toBeDefined();
      expect(READ_SALON_OPTION.test(r!.code)).toBe(true);

      const helper = codeOnly(readFileSync(join(ROOT, OPTION_HELPER), "utf8"));
      expect(helper).toMatch(/\bforSalon\s*\(/);
      expect(helper).toMatch(/\breadVisitSummaryOption\s*\(/);
    });

    it("w POST odczyt opcji stoi po requireProAI, a przed req.json, odczytem wizyty i getChatModel", () => {
      const code = ROUTES.find((x) => x.path === AUTO_SUMMARY)!.code;
      const post = code.slice(code.search(/export\s+async\s+function\s+POST\s*\(/));
      const at = (re: RegExp) => {
        const i = post.search(re);
        expect(i, String(re)).toBeGreaterThanOrEqual(0);
        return i;
      };
      // Pomocnik z odczytem opcji wołany w POST; sam pomocnik woła readVisitSummaryOption.
      const gate = at(READ_SALON_OPTION);
      expect(at(REQUIRE_PRO_AI)).toBeLessThan(gate);
      expect(gate).toBeLessThan(at(/\breq\.json\s*\(/));
      expect(gate).toBeLessThan(at(/\bgetChatModel\s*\(/));
      expect(gate).toBeLessThan(at(/\.from\(\s*appointments\s*\)/));
      expect(gate).toBeLessThan(at(/\bgenerateText\s*\(/));
    });
  });

  describe("7. poziom AI każdej trasy (Basic / Pro) — tabela AI_ROUTE_TIERS", () => {
    const tiered = [
      ...new Set(
        [...AI_ROUTES, ...MODEL_ROUTES.filter((r) => !isCron(r.path) && !isAnonymousFreeTool(r.path))].map((r) => r.path),
      ),
    ];

    it("każda trasa AI i każda trasa wołająca model ma wpis (nowa trasa bez wpisu = czerwone)", () => {
      const missing = tiered.filter((p) => !(p in AI_ROUTE_TIERS));
      expect(missing).toEqual([]);
    });

    it("tabela nie ma wpisów dla tras, których nie ma", () => {
      const known = new Set(tiered);
      expect(Object.keys(AI_ROUTE_TIERS).filter((p) => !known.has(p))).toEqual([]);
    });

    it("poziom z tabeli = poziom z kodu (funkcja podana bramce)", () => {
      const byPath = new Map(ROUTES.map((r) => [r.path, r]));
      const mismatched = Object.entries(AI_ROUTE_TIERS)
        .map(([path, tier]) => ({ path, tier, actual: routeTier(byPath.get(path)?.code ?? "") }))
        .filter((x) => x.tier !== x.actual);
      expect(mismatched).toEqual([]);
    });

    it("każda tania funkcja to stała AI_FEATURE dokładnie jednej trasy (licznik Basic liczy po tej nazwie)", () => {
      for (const feature of CHEAP_AI_FEATURES) {
        const owners = ROUTES.filter((r) => aiFeatureConst(r.code) === feature).map((r) => r.path);
        expect(owners, feature).toHaveLength(1);
      }
    });

    it("poziom free: trasa nie woła modelu i nie zapisuje zużycia", () => {
      const byPath = new Map(ROUTES.map((r) => [r.path, r]));
      const free = Object.entries(AI_ROUTE_TIERS)
        .filter(([path, tier]) => tier === "free" || routeTier(byPath.get(path)?.code ?? "") === "free")
        .map(([path]) => ({ path, violations: freeTierViolations(byPath.get(path)?.code ?? "") }))
        .filter((x) => x.violations.length > 0);
      expect(free).toEqual([]);
    });

    it("kontrola: odczyt poziomu z kodu", () => {
      const route = (feature: string, call: string) => `const AI_FEATURE = "${feature}";\n${call}`;
      expect(routeTier(route("search", "await requireProAI({ feature: AI_FEATURE, op: \"text\" });"))).toBe("cheap");
      expect(routeTier(route("search", "await requireProAI({ op: \"text\", feature: AI_FEATURE });"))).toBe("cheap");
      expect(routeTier(route("search", "await requireProAI({\n  feature: AI_FEATURE,\n  op: \"text\",\n});"))).toBe("cheap");
      expect(routeTier(`await requireProAI({ feature: "image_enhance" });`)).toBe("free");
      expect(routeTier(route("business_chat", "await requireProAI({ feature: AI_FEATURE });"))).toBe("full");
      expect(routeTier(`await requireProAI({ op: "text" });`)).toBe("full");
      expect(routeTier(`await requireProAI();`)).toBe("full");
      expect(routeTier(`await requireProPlan();`)).toBe("full");
      expect(routeTier(`import { requireProAI, isProAIError } from "@/lib/ai/helpers";\nawait requireProAI();`)).toBe("full");
      expect(routeTier(`import * as h from "@/lib/ai/helpers";\nawait h.requireProAI({ feature: "search" });`)).toBe("cheap");
      // Użycie stałej poza bramką (zapis zużycia, komunikat błędu) nie jest przesłonięciem.
      expect(
        routeTier(
          route(
            "search",
            "export async function POST() {\n  await requireProAI({ feature: AI_FEATURE });\n  aiErrorResponse(e, { feature: AI_FEATURE, salonId });\n  void trackAIUsage(salonId, AI_FEATURE);\n}",
          ),
        ),
      ).toBe("cheap");
      // Dwa wywołania, jedno bez funkcji → Pro.
      expect(
        routeTier(route("search", "await requireProAI({ feature: AI_FEATURE });\nawait requireProAI();")),
      ).toBe("full");
    });

    it("kontrola: forma bramki, której strażnik nie umie odczytać, to czerwony test", () => {
      for (const sample of [
        // Nazwa nierozwiązana albo importowana.
        `await requireProAI({ feature: UNKNOWN });`,
        `import { SEARCH } from "@/lib/ai/features";\nawait requireProAI({ feature: SEARCH });`,
        // Argument niebędący literałem obiektu.
        `const opts = { feature: "search" };\nawait requireProAI(opts);`,
        `await requireProAI({ ...base });`,
        `await requireProAI({ ...base, feature: "business_chat" });`,
        // Wyrażenie zamiast literału albo stałej.
        `await requireProAI({ feature: cond ? "search" : "newsletter" });`,
        `await requireProAI({ feature: "sea" + "rch" });`,
        `await requireProAI({ feature: \`search\` });`,
        // Skrót pola, klucz wyliczany, podwójne feature.
        `const feature = "search";\nawait requireProAI({ feature });`,
        `await requireProAI({ ["feature"]: "search" });`,
        `await requireProAI({ feature: "search", feature: "business_chat" });`,
        // Stała, która nie jest samym literałem albo ma kilka deklaracji.
        `const AI_FEATURE = cond ? "search" : "x";\nawait requireProAI({ feature: AI_FEATURE });`,
        `let AI_FEATURE = "search";\nawait requireProAI({ feature: AI_FEATURE });`,
        // Alias bramki.
        `const gate = requireProAI;\nawait gate({ feature: "search" });`,
        // Alias albo domyślny import bramki.
        `import { requireProAI, requireProAI as gate } from "@/lib/ai/helpers";\nexport async function GET() { await requireProAI(); }\nexport async function POST() { await gate({ feature: "image_enhance" }); }`,
        `import { requireProAI as gate } from "@/lib/ai/helpers";\nawait gate({ feature: "search" });`,
        `import requireProAI from "@/lib/ai/helpers";\nawait requireProAI({ feature: "search" });`,
        `import requireProAI, { isProAIError } from "@/lib/ai/helpers";\nawait requireProAI({ feature: "search" });`,
        // Inna nazwa niż AI_FEATURE, nawet jako stała modułu z literałem.
        `const SEARCH = "search";\nawait requireProAI({ feature: SEARCH });`,
        // Przesłonięcie AI_FEATURE: destrukturyzacja z ciała żądania, parametr funkcji, deklaracja w funkcji.
        `const AI_FEATURE = "business_chat";\nexport async function POST(req: Request) {\n  const { AI_FEATURE } = await req.json();\n  await requireProAI({ feature: AI_FEATURE });\n}`,
        `const AI_FEATURE = "business_chat";\nasync function g(AI_FEATURE: string) {\n  return requireProAI({ feature: AI_FEATURE });\n}`,
        `const AI_FEATURE = "business_chat";\nexport async function POST() {\n  const AI_FEATURE = "image_enhance";\n  await requireProAI({ feature: AI_FEATURE });\n}`,
        `export async function POST() {\n  const AI_FEATURE = "search";\n  await requireProAI({ feature: AI_FEATURE });\n}`,
      ]) {
        expect(() => routeTier(sample), sample).toThrow(GateReadError);
      }
    });

    it("biała lista free: moduły @/lib/ai z listy nie wołają modelu (także to, co importują z @/lib/ai)", () => {
      const aiEntries = Object.keys(FREE_TIER_IMPORTS).filter((spec) => spec.startsWith("@/lib/ai/"));
      expect(aiEntries.length).toBeGreaterThan(0);
      const hits = aiEntries.map((spec) => ({ spec, hits: aiLibModelHits(spec) })).filter((x) => x.hits.length > 0);
      expect(hits).toEqual([]);
    });

    it("biała lista free: każdy wpis ma powód i jest używany przez trasę free", () => {
      const byPath = new Map(ROUTES.map((r) => [r.path, r]));
      const used = new Set(
        Object.entries(AI_ROUTE_TIERS)
          .filter(([, tier]) => tier === "free")
          .flatMap(([path]) => importSpecifiers(byPath.get(path)?.code ?? "")),
      );
      for (const [spec, reason] of Object.entries(FREE_TIER_IMPORTS)) {
        expect(reason.trim().length, spec).toBeGreaterThan(5);
        expect(used.has(spec), `${spec} — wpis nieużywany, usuń z listy`).toBe(true);
      }
    });

    it("kontrola: model ukryty w module pomocniczym albo import względny w trasie free to czerwony test", () => {
      const enhance = `await requireProAI({ feature: "image_enhance" });\n`;
      expect(freeTierViolations(`import sharp from "sharp";\n` + enhance)).toEqual([]);
      for (const sample of [
        `import { describeImage } from "@/lib/ai/describe";\nawait describeImage(buf);`,
        `import { getChatModel as m } from "../../../../lib/ai/model";\nconst model = m();`,
        `import { describeImage } from "./describe";`,
        `export { describeImage } from "@/lib/ai/describe";`,
        `const { describeImage } = await import("@/lib/ai/describe");`,
        `const mod = await import(name);`,
        `const h = require("@/lib/ai/describe");`,
      ]) {
        expect(routeTier(enhance + sample), sample).toBe("free");
        expect(freeTierViolations(enhance + sample).join("; "), sample).toMatch(/import spoza białej listy/);
      }
      // Moduł z modelem jest wykrywany także przechodnio przez import w @/lib/ai.
      expect(aiLibModelHits("@/lib/ai/model")).not.toEqual([]);
    });

    it("kontrola: requireAIAccess — tylko wywołanie bez argumentów, jako jedyna bramka", () => {
      const view = `import { isProAIError, requireAIAccess } from "@/lib/ai/gate";\nconst access = await requireAIAccess();`;
      expect(routeTier(view)).toBe("free");
      for (const sample of [
        `await requireAIAccess({ feature: "business_chat" });`,
        `const g = requireAIAccess;\nawait g();`,
        `import { requireAIAccess as gate } from "@/lib/ai/gate";\nawait gate();`,
        `import requireAIAccess from "@/lib/ai/gate";\nawait requireAIAccess();`,
        `await requireAIAccess();\nawait requireProAI();`,
        `await requireAIAccess();\nawait requireProPlan();`,
      ]) {
        expect(() => routeTier(sample), sample).toThrow(GateReadError);
      }
    });

    it("kontrola: poziom free z wywołaniem modelu albo zapisem zużycia to czerwony test", () => {
      const enhance = `await requireProAI({ feature: "image_enhance" });\n`;
      expect(freeTierViolations(enhance + `const out = await sharp(buf).toBuffer();`)).toEqual([]);
      for (const sample of [
        `const r = await generateText({ model: getChatModel(), prompt });`,
        `return streamText({ model, messages });`,
        `import { generateImage } from "@/lib/ai/google-imagen";`,
        `import { getChatModel } from "@/lib/ai/model";`,
        `const client = createGoogleAIClient();`,
      ]) {
        expect(routeTier(enhance + sample), sample).toBe("free");
        expect(freeTierViolations(enhance + sample), sample).toContain("woła model");
      }
      expect(freeTierViolations(enhance + `await trackAIUsage(salonId, "image_enhance");`)).toEqual([
        "zapisuje zużycie (trackAIUsage)",
      ]);
    });
  });

  describe("8. trasy narzędzi bez konta (ANONYMOUS_FREE_TOOL_ROUTES)", () => {
    const byPath = new Map(ROUTES.map((r) => [r.path, r]));

    it.each(Object.entries(ANONYMOUS_FREE_TOOL_ROUTES))("%s: istnieje, woła model i ma powód wpisu", (path, reason) => {
      const r = byPath.get(path);
      expect(r, "trasy nie ma — usuń wpis z listy").toBeDefined();
      expect(MODEL_CALL.test(r!.code), "trasa nie woła modelu — usuń wpis z listy").toBe(true);
      expect(reason.trim().length).toBeGreaterThan(5);
    });

    it.each(Object.keys(ANONYMOUS_FREE_TOOL_ROUTES))("%s: flaga, walidacja i limity przed modelem, bez zapisu zużycia", (path) => {
      expect(anonymousFreeToolViolations(path, byPath.get(path)?.code ?? "")).toEqual([]);
    });

    it("lista jest wąska: każda inna trasa z modelem bez requireProAI to czerwony test reguły 2", () => {
      const anonymous = MODEL_ROUTES.filter((r) => !isCron(r.path) && !REQUIRE_PRO_AI.test(r.code)).map((r) => r.path);
      expect(anonymous.sort()).toEqual(Object.keys(ANONYMOUS_FREE_TOOL_ROUTES).sort());
    });

    it("kontrola: zła kolejność, brak flagi, podwójny limiter i zapis zużycia to czerwony test", () => {
      const path = "src/app/api/narzedzia/x/route.ts";
      const imports = `import { generateText } from "ai";\nimport { getChatModel } from "@/lib/ai/model";\nimport { checkFreeToolAILimit } from "@/lib/free-tools/ai-limit";\n`;
      const post = (body: string) => `${imports}export async function POST(request: Request) {\n${body}\n}`;
      const FLAG = "if (!isFreeToolAIOn()) return notFound();";
      const ZOD = "const parsed = schema.safeParse(body);";
      const LIMIT = "const limit = await checkFreeToolAILimit(request);\nif (!limit.allowed) return deny(limit);";
      const MODEL = "const model = getChatModel();";
      const GEN = "const r = await generateText({ model, prompt, maxRetries: 0 });";
      const ok = post([FLAG, ZOD, LIMIT, MODEL, GEN].join("\n"));
      expect(anonymousFreeToolViolations(path, ok)).toEqual([]);

      for (const [sample, expected, samplePath] of [
        [post([ZOD, LIMIT, MODEL, GEN].join("\n")), /flaga/, path],
        [post([FLAG, LIMIT, ZOD, MODEL, GEN].join("\n")), /walidacja/, path],
        [post([FLAG, ZOD, MODEL, LIMIT, GEN].join("\n")), /limit/, path],
        [post([FLAG, ZOD, MODEL, GEN].join("\n")), /limit/, path],
        [post([FLAG, ZOD, LIMIT, LIMIT, MODEL, GEN].join("\n")), /dokładnie raz/, path],
        [post([FLAG, ZOD, "await checkFreeToolAILimit(request);", MODEL, GEN].join("\n")), /allowed/, path],
        [post([FLAG, ZOD, LIMIT, MODEL, GEN, GEN].join("\n")), /jedno wywołanie/, path],
        [post([FLAG, ZOD, LIMIT, MODEL, "await withCountedModelCall(s, F, () => generateText({ model }));"].join("\n")), /zużycie/, path],
        [`import { trackAIUsage } from "@/lib/ai/helpers";\n` + ok, /zużycie/, path],
        [ok.replace(", maxRetries: 0", ""), /maxRetries/, path],
        [ok, /api\/ai/, "src/app/api/ai/narzedzia/route.ts"],
        [ok.replace("export async function POST", "export async function GET"), /POST/, path],
      ] as const) {
        expect(anonymousFreeToolViolations(samplePath, sample).join("; "), sample).toMatch(expected);
      }
    });
  });

  it("kontrola: reguły łapią warianty, a komentarz nie zalicza bramki", () => {
    for (const sample of [
      `const r = await generateText({ model });`,
      `return streamText({ model, messages });`,
      `import { generateText } from "ai";`,
      `import { createOpenRouter } from "@openrouter/ai-sdk-provider";`,
      `import { GoogleGenAI } from "@google/genai";`,
      `const img = await generateImage(prompt);`,
      `return streamBusinessChat({ salonId, apiKey, messages });`,
      `const model = getChatModel();`,
    ]) {
      expect(MODEL_CALL.test(sample), sample).toBe(true);
    }
    expect(MODEL_CALL.test(`import { aiRateLimit } from "@/lib/rate-limit";`)).toBe(false);
    expect(REQUIRE_PRO_AI.test(codeOnly(`// requireProAI({ op: "text" })\nconst x = 1;`))).toBe(false);
    expect(REQUIRE_PRO_AI.test(codeOnly(`/* requireProAI() */`))).toBe(false);
    expect(REQUIRE_PRO_PLAN.test(codeOnly(`const g = await requireProPlan();`))).toBe(true);
    expect(codeOnly(`const u = "https://x.test/a"; // c`)).toContain("https://x.test/a");
  });
});
