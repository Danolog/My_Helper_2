// @vitest-environment node
/**
 * Strażnik flagi importu klientek (decyzja Ethana 2026-12-04, warunek 6):
 * każda metoda HTTP każdej trasy pod `src/app/api/clients/import` i
 * `src/app/api/clients/imports` zaczyna się od bramki
 * `clientImportDisabledResponse()` z `@/lib/server/frozen-guard`:
 *
 *   const disabled = clientImportDisabledResponse();
 *   if (disabled) return disabled;
 *
 * Pierwsza instrukcja, nie „gdzieś w handlerze”: przy wyłączonej fladze trasa
 * odpowiada 404 `MODULE_DISABLED` przed sesją, bazą i treścią żądania.
 * Zachowanie (404, bez sesji i bazy) sprawdza
 * `__tests__/api/clients-import-flag-gate.test.ts`; ten plik pilnuje, że nowa
 * trasa albo metoda w tych katalogach nie pominie bramki.
 *
 * Metoda zadeklarowana inaczej niż `export (async) function` albo
 * `export const X = (async) (…) => { … }` (np. re-eksport) liczy się jako brak bramki.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["src/app/api/clients/import", "src/app/api/clients/imports"];
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const GUARD_MODULE = "@/lib/server/frozen-guard";
const GUARD = "clientImportDisabledResponse";

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walk(full);
    return e.name === "route.ts" ? [full] : [];
  });
}

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");

/** Czy instrukcje zaczynają się od `const v = GUARD(); if (v) return v;`. */
function startsWithGate(statements: readonly ts.Statement[]): boolean {
  const [decl, check] = statements;
  if (!decl || !check || !ts.isVariableStatement(decl)) return false;
  const [v] = decl.declarationList.declarations;
  if (!v || decl.declarationList.declarations.length !== 1 || !ts.isIdentifier(v.name)) return false;
  const init = v.initializer;
  if (!init || !ts.isCallExpression(init) || !ts.isIdentifier(init.expression)) return false;
  if (init.expression.text !== GUARD || init.arguments.length !== 0) return false;
  const name = v.name.text;
  if (!ts.isIfStatement(check) || check.elseStatement) return false;
  if (!ts.isIdentifier(check.expression) || check.expression.text !== name) return false;
  const then = ts.isBlock(check.thenStatement) && check.thenStatement.statements.length === 1
    ? check.thenStatement.statements[0]
    : check.thenStatement;
  return (
    !!then &&
    ts.isReturnStatement(then) &&
    !!then.expression &&
    ts.isIdentifier(then.expression) &&
    then.expression.text === name
  );
}

const isExported = (node: ts.Node) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

/** Metody HTTP pliku trasy i to, czy każda zaczyna się od bramki. */
function analyzeRoute(file: string, text: string): { methods: Record<string, boolean>; importsGuard: boolean } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const methods: Record<string, boolean> = {};
  let importsGuard = false;

  for (const node of sf.statements) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === GUARD_MODULE) {
      const b = node.importClause?.namedBindings;
      if (!node.importClause?.isTypeOnly && b && ts.isNamedImports(b)) {
        importsGuard ||= b.elements.some((el) => !el.isTypeOnly && el.name.text === GUARD && !el.propertyName);
      }
    }
    if (ts.isFunctionDeclaration(node) && isExported(node) && node.name && HTTP_METHODS.has(node.name.text)) {
      methods[node.name.text] = !!node.body && startsWithGate(node.body.statements);
    }
    if (ts.isVariableStatement(node) && isExported(node)) {
      for (const d of node.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !HTTP_METHODS.has(d.name.text)) continue;
        const init = d.initializer;
        const fnBody =
          init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isBlock(init.body) ? init.body : null;
        methods[d.name.text] = !!fnBody && startsWithGate(fnBody.statements);
      }
    }
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) {
        if (HTTP_METHODS.has(el.name.text)) methods[el.name.text] = false;
      }
    }
  }
  return { methods, importsGuard };
}

const violationsOf = (file: string, text: string): string[] => {
  const { methods, importsGuard } = analyzeRoute(file, text);
  const names = Object.keys(methods);
  if (names.length === 0) return [`${file}: brak metod HTTP`];
  return names
    .filter((m) => !importsGuard || !methods[m])
    .map((m) => `${file}#${m}: pierwsza instrukcja nie jest bramką ${GUARD}() z ${GUARD_MODULE}`);
};

const routes = SCANNED_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((abs) => ({
  file: rel(abs),
  text: fs.readFileSync(abs, "utf8"),
}));

const CONTRACT =
  "Trasa importu klientek musi zaczynać każdą metodę od bramki flagi: " +
  `const disabled = ${GUARD}(); if (disabled) return disabled; (import z ${GUARD_MODULE}).`;

describe("strażnik flagi importu klientek (clientImportDisabledResponse w trasach importu)", () => {
  it("skan widzi cztery trasy importu", () => {
    expect(routes.map((r) => r.file)).toEqual(
      expect.arrayContaining([
        "src/app/api/clients/import/route.ts",
        "src/app/api/clients/import/keys/route.ts",
        "src/app/api/clients/imports/route.ts",
        "src/app/api/clients/imports/[id]/route.ts",
      ])
    );
  });

  it("każda metoda każdej trasy importu zaczyna się od bramki flagi", () => {
    expect(routes.flatMap((r) => violationsOf(r.file, r.text)), CONTRACT).toEqual([]);
  });
});

describe("strażnik flagi importu klientek — przypadki kontrolne na fiksturach w pamięci", () => {
  const F = "src/app/api/clients/import/fixture/route.ts";
  const IMPORT = `import { ${GUARD} } from "${GUARD_MODULE}";\n`;
  const GATE = `const disabled = ${GUARD}();\n  if (disabled) return disabled;\n`;

  it.each([
    ["brak bramki", `${IMPORT}export async function GET() { return null; }\n`],
    ["bramka po sesji", `${IMPORT}export async function GET() {\n  const g = await requireSalonStaff();\n  ${GATE}  return g;\n}\n`],
    ["wywołanie bez zwrotu odpowiedzi", `${IMPORT}export async function GET() {\n  ${GUARD}();\n  return null;\n}\n`],
    ["bramka bez importu z frozen-guard", `export async function GET() {\n  ${GATE}  return null;\n}\n`],
    ["import pod zmienioną nazwą", `import { ${GUARD} as g } from "${GUARD_MODULE}";\nexport async function GET() {\n  ${GATE}  return null;\n}\n`],
    ["jedna z dwóch metod bez bramki", `${IMPORT}export async function GET() {\n  ${GATE}  return null;\n}\nexport async function DELETE() { return null; }\n`],
    ["re-eksport metody", `export { POST } from "@/lib/somewhere";\n`],
  ])("czerwone: %s", (_name, source) => {
    expect(violationsOf(F, source)).not.toEqual([]);
  });

  it.each([
    ["export async function", `${IMPORT}export async function POST(request: Request) {\n  ${GATE}  return request;\n}\n`],
    ["export const = async () => {}", `${IMPORT}export const GET = async () => {\n  ${GATE}  return null;\n};\n`],
    ["if z blokiem", `${IMPORT}export async function GET() {\n  const d = ${GUARD}();\n  if (d) {\n    return d;\n  }\n  return null;\n}\n`],
  ])("zielone: %s", (_name, source) => {
    expect(violationsOf(F, source)).toEqual([]);
  });
});
