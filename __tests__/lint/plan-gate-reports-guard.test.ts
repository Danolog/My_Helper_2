// @vitest-environment node
/**
 * Strażnik bramki planu dla raportów: każda trasa w `src/app/api/reports/**`
 * spoza raportów podstawowych (`BASIC_REPORT_SLUGS` z `@/lib/features`)
 * woła w każdej metodzie HTTP bramkę planu z funkcją `"reportsAdvanced"`
 * (`requirePlanFeature` z `@/lib/server/plan-gate`). Raport podstawowy
 * bramki nie woła: plan Basic go obejmuje.
 *
 * Powód: raporty zaawansowane były tylko przełącznikiem modułu w interfejsie,
 * serwer ich nie sprawdzał. Nowy raport bez wpisu do `BASIC_REPORT_SLUGS`
 * i bez bramki czerwieni ten test (deny by default). Eksporty CSV/XLSX idą
 * przez te same trasy (`?format=`), więc bramka metody obejmuje i je.
 *
 * Mechanizm jak w strażniku rabatów: plik trasy parsuje kompilator TS; w kodzie
 * każdej eksportowanej metody szukamy wywołania bramki zaimportowanej
 * z `@/lib/server/plan-gate` bez zmiany nazwy, z literałem
 * `"reportsAdvanced"` jako drugim argumentem. Funkcje pomocnicze poza metodą
 * się nie liczą.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania, nie jego miejsce. Że odmowa
 * 403 zapada przed odczytem danych, potwierdza
 * `__tests__/api/plan-gate-reports.test.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { BASIC_REPORT_SLUGS } from "@/lib/features";

const ROOT = path.resolve(__dirname, "../..");
const REPORTS_DIR = "src/app/api/reports";
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const GATE_MODULE = "@/lib/server/plan-gate";
const GATE_FUNCTIONS = new Set(["requirePlanFeature", "requireWritablePlanFeature"]);
const FEATURE = "reportsAdvanced";

function listRouteFiles(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listRouteFiles(rel);
    return entry.name === "route.ts" ? [rel] : [];
  });
}

/** Slug raportu: pierwszy katalog pod `src/app/api/reports`. */
function reportSlug(file: string): string {
  return file.slice(REPORTS_DIR.length + 1).split("/")[0]!;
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
function callsReportsGate(node: ts.Node, gates: Set<string>): boolean {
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

type MethodGate = { key: string; slug: string; gated: boolean };

function methodGates(file: string): MethodGate[] {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const gates = importedGates(source);
  return [...exportedMethods(source)].map(([method, node]) => ({
    key: `${file}#${method}`,
    slug: reportSlug(file),
    gated: gates.size > 0 && callsReportsGate(node, gates),
  }));
}

const routeFiles = listRouteFiles(REPORTS_DIR).sort();
const methods = routeFiles.flatMap(methodGates);
const isBasic = (slug: string) => BASIC_REPORT_SLUGS.includes(slug);

describe("strażnik bramki planu: raporty zaawansowane", () => {
  it("znajduje trasy raportów (inaczej strażnik nic nie sprawdza)", () => {
    expect(routeFiles).toEqual(
      expect.arrayContaining(["src/app/api/reports/revenue/route.ts", "src/app/api/reports/cancellations/route.ts"])
    );
    expect(methods.length).toBeGreaterThan(0);
  });

  it("każdy raport podstawowy z BASIC_REPORT_SLUGS ma trasę", () => {
    const slugs = new Set(routeFiles.map(reportSlug));
    expect(BASIC_REPORT_SLUGS.filter((slug) => !slugs.has(slug))).toEqual([]);
  });

  it("każda metoda raportu zaawansowanego woła bramkę planu z funkcją \"reportsAdvanced\"", () => {
    const missing = methods.filter((m) => !isBasic(m.slug) && !m.gated).map((m) => m.key);
    expect(missing).toEqual([]);
  });

  it("raport podstawowy nie woła bramki raportów zaawansowanych (plan Basic go obejmuje)", () => {
    const gatedBasic = methods.filter((m) => isBasic(m.slug) && m.gated).map((m) => m.key);
    expect(gatedBasic).toEqual([]);
  });
});
