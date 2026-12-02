// @vitest-environment node
/**
 * Strażnik zamkniętego zakupu planu: każda trasa w `src/app/api/subscriptions/**`
 * i `src/app/api/stripe/**`, która korzysta ze Stripe, woła
 * `isPlanPurchaseOpen()` z `@/lib/features` — albo jest na jawnej liście
 * wyjątków z uzasadnieniem.
 *
 * Powód: zamknięcie zakupu ma być kontrolą w kodzie, a nie skutkiem braku
 * klucza Stripe na hostingu. Nowa trasa, która mogłaby założyć płatność albo
 * płatną subskrypcję, bez tej kontroli czerwieni test.
 *
 * „Korzysta ze Stripe” liczymy przechodnio: od pliku trasy idziemy po importach
 * lokalnych (alias `@/` → `src/`, ścieżki względne, pliki `.ts`/`.tsx` i
 * `index.ts`/`index.tsx` katalogu), także przez `export … from` i `import()`
 * z literałem, aż do wartościowego importu pakietu `stripe`. Importy samych typów
 * (`import type`, `import { type … }`, `export type … from`) nie liczą się,
 * bo nie istnieją w kodzie wykonywanym. Dzięki temu helper pośredni
 * (`@/lib/subscription-upgrade` z `getStripe()`) nie wymaga ręcznej listy.
 *
 * Mechanizm: pliki są parsowane przez kompilator TS (`analyzeRoute` działa na
 * dowolnym źródle, także na fiksturach w pamięci — przypadki kontrolne niżej).
 * Kontrola liczy się, gdy trasa sama importuje `isPlanPurchaseOpen`
 * z `@/lib/features` (bez zmiany nazwy) i woła ją.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania, nie jego działanie
 * (`void isPlanPurchaseOpen();` też przejdzie). Że odmowa 409 PURCHASE_CLOSED
 * faktycznie zapada przed Stripe i zapisem, potwierdza test trasy
 * (`__tests__/api/subscriptions-checkout.test.ts`, blok (j)), nie ten plik.
 *
 * Kontrakt: wpis do EXCEPTIONS tylko z uzasadnieniem i w pełnym procesie
 * płatności (recenzje Leo, Ethan, Ryan). Wyjątek martwy (plik nie istnieje,
 * nie korzysta już ze Stripe albo już woła `isPlanPurchaseOpen()`) też
 * czerwieni test.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["src/app/api/subscriptions", "src/app/api/stripe"];
const PURCHASE_CHECK = "isPlanPurchaseOpen";
const FEATURES_MODULE = "@/lib/features";

/**
 * Trasy, które korzystają ze Stripe, a nie wołają `isPlanPurchaseOpen()`.
 * Żadna z nich nie tworzy sesji płatności ani nie zmienia planu za opłatą.
 */
const EXCEPTIONS: Record<string, string> = {
  // Zdarzenia z zewnątrz (podpisane przez Stripe): zapisuje to, co Stripe już
  // pobrał albo zmienił. Odmowa nie cofnęłaby opłaty, tylko zgubiłaby jej ślad.
  "src/app/api/stripe/webhook/route.ts": "webhook Stripe — zdarzenia z zewnątrz",
  // Test połączenia ze Stripe w panelu administratora; bez płatności.
  "src/app/api/stripe/status/route.ts": "status połączenia ze Stripe — bez płatności",
  // Potwierdza sesję Checkout, za którą Stripe już pobrał opłatę (ta sama
  // funkcja co webhook `checkout.session.completed`). Przy zamkniętym zakupie
  // checkout nie tworzy sesji, więc nowej opłaconej sesji nie ma; odmowa
  // przy sesji sprzed zamknięcia nie zwróciłaby pieniędzy, a webhook i tak
  // zapisałby subskrypcję.
  "src/app/api/subscriptions/confirm/route.ts": "rejestruje opłatę już pobraną przez Stripe",
  // Anulowanie zatrzymuje opłaty (cancel_at_period_end); zamknięty zakup nie
  // może blokować wyjścia z subskrypcji.
  "src/app/api/subscriptions/cancel/route.ts": "anulowanie — zatrzymuje opłaty",
  // Ręczne odnowienie nie istnieje: trasa nic nie zapisuje (503 albo 409).
  "src/app/api/subscriptions/renew/route.ts": "odnowienie — trasa nic nie zapisuje",
};

const CONTRACT =
  "trasa korzysta ze Stripe i nie woła isPlanPurchaseOpen() z @/lib/features: dodaj kontrolę" +
  " (409 PURCHASE_CLOSED przed wywołaniem Stripe i zapisem) albo wpis do EXCEPTIONS z uzasadnieniem" +
  " w pełnym procesie płatności";

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/^route\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

/** Pakiet, którego wartościowy import (przechodnio) oznacza „trasa korzysta ze Stripe”. */
const STRIPE_PACKAGE = "stripe";
const SOURCE_FILE = /\.(ts|tsx)$/;
const RESOLVE_SUFFIXES = [".ts", ".tsx", "/index.ts", "/index.tsx"];

/** Źródła po ścieżce względem katalogu repo (`src/…`); `undefined` = brak pliku. */
type SourceHost = { read(file: string): string | undefined };

const fsHost: SourceHost = {
  read(file) {
    const abs = path.join(ROOT, file);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, "utf8") : undefined;
  },
};

/** Ścieżka lokalnego modułu (`@/…` albo względna) albo `null` dla pakietu / nieznalezionego pliku. */
function resolveLocal(spec: string, fromFile: string, host: SourceHost): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.posix.join("src", spec.slice(2));
  else if (spec.startsWith("./") || spec.startsWith("../")) base = path.posix.join(path.posix.dirname(fromFile), spec);
  else return null;
  const candidates = SOURCE_FILE.test(base) ? [base] : RESOLVE_SUFFIXES.map((s) => base + s);
  return candidates.find((c) => host.read(c) !== undefined) ?? null;
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false; // `import "x"` — efekt uboczny, liczy się
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  return (
    clause.name === undefined &&
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((el) => el.isTypeOnly)
  );
}

function isTypeOnlyExport(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return clause !== undefined && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((el) => el.isTypeOnly);
}

type FileFacts = { valueImports: string[]; callsPurchaseCheck: boolean };

/** Wartościowe specyfikatory modułów (import, export … from, import()) i obecność kontroli zakupu. */
function analyzeSource(file: string, text: string): FileFacts {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const valueImports: string[] = [];
  let importsCheck = false;
  let callsCheck = false;

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (!isTypeOnlyImport(node)) valueImports.push(spec);
      const bindings = node.importClause?.namedBindings;
      if (spec === FEATURES_MODULE && bindings && ts.isNamedImports(bindings)) {
        importsCheck ||= bindings.elements.some(
          (el) => !el.isTypeOnly && el.name.text === PURCHASE_CHECK && (el.propertyName === undefined || el.propertyName.text === PURCHASE_CHECK),
        );
      }
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !isTypeOnlyExport(node)) {
      valueImports.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const [arg] = node.arguments;
      // `import("x")` w kodzie; `typeof import("x")` w typie to ImportTypeNode i tu nie trafia.
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && arg && ts.isStringLiteralLike(arg)) valueImports.push(arg.text);
      if (ts.isIdentifier(node.expression) && node.expression.text === PURCHASE_CHECK) callsCheck = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { valueImports, callsPurchaseCheck: importsCheck && callsCheck };
}

type RouteAnalysis = {
  usesStripe: boolean;
  callsPurchaseCheck: boolean;
  /** Łańcuch plików od trasy do importu `stripe` (do komunikatu błędu); `null` gdy brak. */
  stripeChain: string[] | null;
};

/**
 * Przechodnio (BFS po importach lokalnych) sprawdza, czy trasa dochodzi do
 * wartościowego importu `stripe`; najkrótszy łańcuch trafia do komunikatu.
 */
function analyzeRoute(routeFile: string, host: SourceHost = fsHost): RouteAnalysis {
  const factsCache = new Map<string, FileFacts>();
  const facts = (file: string) => {
    let f = factsCache.get(file);
    if (!f) {
      f = analyzeSource(file, host.read(file) ?? "");
      factsCache.set(file, f);
    }
    return f;
  };

  const parent = new Map<string, string | null>([[routeFile, null]]);
  const queue = [routeFile];
  let stripeChain: string[] | null = null;
  while (queue.length > 0 && stripeChain === null) {
    const file = queue.shift()!;
    for (const spec of facts(file).valueImports) {
      if (spec === STRIPE_PACKAGE) {
        stripeChain = [STRIPE_PACKAGE];
        for (let f: string | null = file; f !== null; f = parent.get(f) ?? null) stripeChain.unshift(f);
        break;
      }
      const next = resolveLocal(spec, file, host);
      if (next !== null && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return { usesStripe: stripeChain !== null, callsPurchaseCheck: facts(routeFile).callsPurchaseCheck, stripeChain };
}

const routes = SCANNED_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((abs) => {
  const file = rel(abs);
  return { file, ...analyzeRoute(file) };
});

/** Fikstury w pamięci (bez plików w `src`): moduły pomocnicze wspólne dla przypadków kontrolnych. */
const FIXTURE_LIB: Record<string, string> = {
  "src/lib/stripe.ts": 'import Stripe from "stripe";\nexport const getStripe = () => new Stripe("sk_test");\nexport type S = Stripe.Subscription;\n',
  "src/lib/features.ts": "export const isPlanPurchaseOpen = () => false;\n",
  "src/lib/subscription-upgrade.ts":
    'import { getStripe } from "@/lib/stripe";\nexport const upgrade = () => getStripe().subscriptions.update("sub", {});\n',
  "src/lib/upgrade-route.ts": 'import { upgrade } from "@/lib/subscription-upgrade";\nexport async function POST() { return upgrade(); }\n',
  "src/lib/stripe/portal.ts": 'import { getStripe } from "../stripe";\nexport const portal = () => getStripe().billingPortal;\n',
  "src/lib/billing/index.ts": 'export * from "./charge";\n',
  "src/lib/billing/charge.ts": 'import { getStripe } from "@/lib/stripe";\nexport const charge = () => getStripe();\n',
  "src/lib/stripe-types.ts": 'import type Stripe from "stripe";\nexport type Sub = Stripe.Subscription;\n',
};
const FIXTURE_ROUTE = "src/app/api/subscriptions/fixture/route.ts";

function analyzeFixture(routeSource: string): RouteAnalysis {
  const files: Record<string, string> = { ...FIXTURE_LIB, [FIXTURE_ROUTE]: routeSource };
  return analyzeRoute(FIXTURE_ROUTE, { read: (f) => files[f] });
}

const isViolation = (r: RouteAnalysis) => r.usesStripe && !r.callsPurchaseCheck;

describe("strażnik zamkniętego zakupu planu (isPlanPurchaseOpen w trasach Stripe)", () => {
  it("skan widzi trasy subskrypcji i Stripe", () => {
    expect(routes.map((r) => r.file)).toEqual(
      expect.arrayContaining([
        "src/app/api/subscriptions/checkout/route.ts",
        "src/app/api/subscriptions/confirm/route.ts",
        "src/app/api/stripe/webhook/route.ts",
      ]),
    );
  });

  it("każda trasa korzystająca ze Stripe woła isPlanPurchaseOpen() albo jest wyjątkiem", () => {
    const violations = routes
      .filter((r) => isViolation(r) && !(r.file in EXCEPTIONS))
      .map((r) => `${r.file} (Stripe przez: ${r.stripeChain!.join(" → ")})`);
    expect(violations, CONTRACT).toEqual([]);
  });

  it("checkout (tworzy sesję płatności) woła isPlanPurchaseOpen() i nie jest wyjątkiem", () => {
    const checkout = routes.find((r) => r.file === "src/app/api/subscriptions/checkout/route.ts");
    expect(checkout).toMatchObject({
      file: "src/app/api/subscriptions/checkout/route.ts",
      usesStripe: true,
      callsPurchaseCheck: true,
    });
    expect(EXCEPTIONS).not.toHaveProperty("src/app/api/subscriptions/checkout/route.ts");
  });

  it.each(Object.keys(EXCEPTIONS))("wyjątek %s nie jest martwy (istnieje, korzysta ze Stripe, nie woła kontroli)", (file) => {
    const route = routes.find((r) => r.file === file);
    expect(route, `wyjątek ${file} nie istnieje albo leży poza skanem — usuń go z EXCEPTIONS`).toBeDefined();
    expect(route!.usesStripe, `${file} nie korzysta już ze Stripe — usuń go z EXCEPTIONS`).toBe(true);
    expect(route!.callsPurchaseCheck, `${file} woła już isPlanPurchaseOpen() — usuń go z EXCEPTIONS`).toBe(false);
  });
});

describe("strażnik zamkniętego zakupu planu — przypadki kontrolne na fiksturach w pamięci", () => {
  // Każde obejście z recenzji #636 (M1): trasa dochodzi do Stripe, nie woła kontroli → naruszenie.
  it.each([
    ["helper pośredni (@/lib/subscription-upgrade z getStripe())", 'import { upgrade } from "@/lib/subscription-upgrade";\nexport async function POST() { return upgrade(); }\n'],
    ["import względny", 'import { getStripe } from "../../../../lib/stripe";\nexport async function POST() { return getStripe(); }\n'],
    ['await import("stripe")', 'export async function POST() { const { default: Stripe } = await import("stripe"); return new Stripe("k"); }\n'],
    ['await import("@/lib/stripe")', 'export async function POST() { const m = await import("@/lib/stripe"); return m.getStripe(); }\n'],
    ["moduł w podkatalogu @/lib/stripe/…", 'import { portal } from "@/lib/stripe/portal";\nexport async function POST() { return portal(); }\n'],
    ["trasa tylko re-eksportuje", 'export { POST } from "@/lib/upgrade-route";\n'],
    ["export * przez index.ts katalogu", 'import { charge } from "@/lib/billing";\nexport async function POST() { return charge(); }\n'],
    [
      "kontrola pod zmienioną nazwą (alias)",
      'import { isPlanPurchaseOpen as open } from "@/lib/features";\nimport { upgrade } from "@/lib/subscription-upgrade";\nexport async function POST() { if (!open()) return null; return upgrade(); }\n',
    ],
  ])("czerwone: %s", (_name, source) => {
    const r = analyzeFixture(source);
    expect(r.usesStripe).toBe(true);
    expect(r.stripeChain?.[0]).toBe(FIXTURE_ROUTE);
    expect(r.stripeChain?.at(-1)).toBe("stripe");
    expect(isViolation(r)).toBe(true);
  });

  it.each([
    ["import type Stripe from \"stripe\"", 'import type Stripe from "stripe";\nexport async function POST(): Promise<Stripe.Subscription | null> { return null; }\n'],
    ["import { type … } from \"stripe\"", 'import { type Stripe } from "stripe";\nexport async function POST(): Promise<Stripe | null> { return null; }\n'],
    ["export type … from (re-eksport typu)", 'export type { S } from "@/lib/stripe";\nexport async function POST() { return null; }\n'],
    ["helper importujący Stripe tylko jako typ", 'import type { Sub } from "@/lib/stripe-types";\nexport async function POST(): Promise<Sub | null> { return null; }\n'],
    ["typeof import(\"stripe\") w pozycji typu", 'type T = typeof import("stripe");\nexport async function POST(): Promise<T | null> { return null; }\n'],
  ])("zielone (bez Stripe w kodzie wykonywanym): %s", (_name, source) => {
    const r = analyzeFixture(source);
    expect(r).toEqual({ usesStripe: false, callsPurchaseCheck: false, stripeChain: null });
    expect(isViolation(r)).toBe(false);
  });

  it("zielone: helper pośredni z kontrolą isPlanPurchaseOpen() w trasie", () => {
    const r = analyzeFixture(
      'import { isPlanPurchaseOpen } from "@/lib/features";\nimport { upgrade } from "@/lib/subscription-upgrade";\n' +
        "export async function POST() { if (!isPlanPurchaseOpen()) return null; return upgrade(); }\n",
    );
    expect(r).toEqual({
      usesStripe: true,
      callsPurchaseCheck: true,
      stripeChain: [FIXTURE_ROUTE, "src/lib/subscription-upgrade.ts", "src/lib/stripe.ts", "stripe"],
    });
    expect(isViolation(r)).toBe(false);
  });
});
