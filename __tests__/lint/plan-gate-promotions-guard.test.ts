// @vitest-environment node
/**
 * Strażnik bramki planu dla rabatów i kodów rabatowych: każda metoda HTTP
 * każdej trasy w `src/app/api/promotions/**` i `src/app/api/promo-codes/**`
 * woła bramkę planu z funkcją `"promotions"` (`requirePlanFeature`,
 * `requireWritablePlanFeature` albo — w publicznych trasach z neutralną
 * odpowiedzią — `salonHasPlanFeature` z `@/lib/server/plan-gate`) — albo stoi na
 * jawnej liście wyjątków z uzasadnieniem. Do tego trasy rdzenia, w których
 * rabat jest jedną z gałęzi (`ROUTES_WITH_PROMOTION_BRANCH`), np. tworzenie
 * wizyty z `promoCodeId`.
 *
 * Powód: rabaty były tylko przełącznikiem modułu w interfejsie, serwer ich nie
 * sprawdzał. Trasa bez bramki daje salonowi Basic funkcję planu Pro. Nowa
 * trasa w tych katalogach bez bramki czerwieni ten test.
 *
 * Mechanizm: plik trasy parsuje kompilator TS. Dla każdej eksportowanej metody
 * (`export async function GET`, `export const POST = …`) bierzemy jej kod
 * i szukamy wywołania bramki z literałem `"promotions"` jako drugim
 * argumentem. Plik musi importować bramkę z `@/lib/server/plan-gate` bez
 * zmiany nazwy. Kod funkcji pomocniczych poza metodą się nie liczy: bramka
 * ma stać w samej metodzie, żeby recenzja widziała ją od razu.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania, nie jego miejsce. Że odmowa
 * 403 zapada przed odczytem i zapisem danych, potwierdzają testy tras
 * (`__tests__/api/plan-gate-promotions.test.ts` i blok „bramka planu”
 * w `__tests__/api/appointments.test.ts`).
 *
 * Kontrakt: wyjątek tylko z uzasadnieniem. Wyjątek martwy (brak trasy albo
 * metody, albo metoda woła już bramkę) też czerwieni test.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const GATED_DIRS = ["src/app/api/promotions", "src/app/api/promo-codes"];
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const GATE_MODULE = "@/lib/server/plan-gate";
const GATE_FUNCTIONS = new Set(["requirePlanFeature", "requireWritablePlanFeature", "salonHasPlanFeature"]);
const FEATURE = "promotions";

/**
 * Trasy spoza katalogów rabatów, w których jedna metoda ma gałąź rabatu.
 * Klucz `<plik trasy>#<METODA>`, wartość: gałąź, której dotyczy bramka.
 */
const ROUTES_WITH_PROMOTION_BRANCH: Record<string, string> = {
  "src/app/api/appointments/route.ts#POST": "wizyta z promoCodeId (kod rabatowy przy rezerwacji)",
  "src/app/api/appointments/book-package/route.ts#POST": "cała trasa: wizyty po cenie promocji pakietowej",
};

/** Metody bez bramki, klucz `<plik trasy>#<METODA>`. */
const EXCEPTIONS: Record<string, string> = {
  "src/app/api/promotions/check-first-visit/route.ts#GET":
    "nie czyta żadnych danych salonu (bez parametrów i bez bazy) i każdemu odpowiada tak samo: eligible false",
};

function listRouteFiles(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listRouteFiles(rel);
    return entry.name === "route.ts" ? [rel] : [];
  });
}

function hasExportModifier(node: ts.Node): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

/** Eksportowane metody HTTP pliku: nazwa → węzeł z kodem metody. */
function exportedMethods(source: ts.SourceFile): Map<string, ts.Node> {
  const methods = new Map<string, ts.Node>();
  for (const statement of source.statements) {
    if (!hasExportModifier(statement)) continue;
    if (ts.isFunctionDeclaration(statement) && statement.name && HTTP_METHODS.has(statement.name.text)) {
      methods.set(statement.name.text, statement);
    }
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && HTTP_METHODS.has(decl.name.text) && decl.initializer) {
          methods.set(decl.name.text, decl.initializer);
        }
      }
    }
  }
  return methods;
}

/** Nazwy bramek zaimportowane z modułu bramki bez zmiany nazwy. */
function importedGates(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== GATE_MODULE) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (!element.propertyName && GATE_FUNCTIONS.has(element.name.text)) names.add(element.name.text);
    }
  }
  return names;
}

/** Czy kod metody woła bramkę z literałem funkcji planu jako drugim argumentem. */
function callsPromotionsGate(node: ts.Node, gates: Set<string>): boolean {
  let found = false;
  const visit = (child: ts.Node) => {
    if (found) return;
    if (
      ts.isCallExpression(child) &&
      ts.isIdentifier(child.expression) &&
      gates.has(child.expression.text) &&
      child.arguments[1] !== undefined &&
      ts.isStringLiteralLike(child.arguments[1]) &&
      child.arguments[1].text === FEATURE
    ) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

type MethodGate = { key: string; gated: boolean };

function methodGates(file: string): MethodGate[] {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const gates = importedGates(source);
  return [...exportedMethods(source)].map(([method, node]) => ({
    key: `${file}#${method}`,
    gated: gates.size > 0 && callsPromotionsGate(node, gates),
  }));
}

const routeFiles = GATED_DIRS.flatMap(listRouteFiles).sort();
const directoryMethods = routeFiles.flatMap(methodGates);

describe("strażnik bramki planu: rabaty i kody rabatowe", () => {
  it("znajduje trasy rabatów (inaczej strażnik nic nie sprawdza)", () => {
    expect(routeFiles).toEqual(
      expect.arrayContaining([
        "src/app/api/promotions/route.ts",
        "src/app/api/promotions/[id]/route.ts",
        "src/app/api/promo-codes/route.ts",
        "src/app/api/promo-codes/[id]/route.ts",
        "src/app/api/promo-codes/validate/route.ts",
        "src/app/api/promotions/check/route.ts",
      ])
    );
    expect(directoryMethods.length).toBeGreaterThan(0);
  });

  it("każda metoda tras rabatów woła bramkę planu z funkcją \"promotions\" albo jest wyjątkiem", () => {
    const missing = directoryMethods.filter((m) => !m.gated && !(m.key in EXCEPTIONS)).map((m) => m.key);
    expect(missing).toEqual([]);
  });

  it("gałąź rabatu w trasach rdzenia stoi za bramką planu", () => {
    const missing = Object.keys(ROUTES_WITH_PROMOTION_BRANCH).filter((key) => {
      const [file] = key.split("#");
      const entry = methodGates(file!).find((m) => m.key === key);
      return !entry?.gated;
    });
    expect(missing).toEqual([]);
  });

  it("każdy wyjątek ma uzasadnienie i nie jest martwy", () => {
    const byKey = new Map(directoryMethods.map((m) => [m.key, m]));
    const dead = Object.entries(EXCEPTIONS).filter(([key, reason]) => {
      const entry = byKey.get(key);
      return !entry || entry.gated || reason.trim().length < 20;
    });
    expect(dead).toEqual([]);
  });
});
