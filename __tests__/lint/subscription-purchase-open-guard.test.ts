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
 * Liczą się też `require("x")` i `import x = require("x")` (CommonJS w plikach
 * `.js`/`.mjs`/`.cjs`, `allowJs`). Lokalny import, którego nie da się
 * rozwiązać do pliku (poza danymi `.json`/`.css`), oraz `import()`/`require()`
 * z niedosłownym argumentem czerwienią test: strażnik nie może cicho stracić
 * widoczności łańcucha. Rozwiązywanie zna sufiksy `.ts`/`.tsx`/`.js`/`.jsx`/
 * `.mts`/`.mjs`/`.cts`/`.cjs`, `index.*` katalogu i mapowanie `.js` → `.ts`
 * (`moduleResolution: "bundler"`).
 *
 * Druga reguła (cały `src`): każde wywołanie Stripe, które tworzy płatność albo
 * zmienia subskrypcję (`PAYMENT_CALLS`, np. `checkout.sessions.create`,
 * `subscriptions.update`, `paymentIntents.create`), stoi w pliku z jawnej mapy
 * `PAYMENT_CALL_FILES` (plik → bramka serwera albo wyjątek z uzasadnieniem).
 * Wywołanie w pliku spoza mapy, plik z mapy bez wywołania bramki i martwy wpis
 * czerwienią test.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania, nie jego działanie
 * (`void isPlanPurchaseOpen();` też przejdzie). Wywołanie płatności rozpoznaje po
 * łańcuchu nazw przy wywołaniu (`x.checkout.sessions.create(…)`, także
 * `x["checkout"]`); metoda wyjęta do zmiennej (`const s = x.checkout.sessions;
 * s.create(…)`) wymaga recenzji. Że odmowa 409 PURCHASE_CLOSED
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
/** Rozszerzenia kodu (`allowJs`); `.d.ts` też tu trafia i nie ma kodu wykonywanego. */
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/;
const RESOLVE_SUFFIXES = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];
/** Import emitowanego rozszerzenia wskazuje źródło TS (`moduleResolution: "bundler"`). */
const EMITTED_TO_SOURCE: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
/** Lokalne pliki danych: bez kodu, więc nie prowadzą do Stripe. */
const DATA_FILE = /\.(json|css)$/;
/** Specyfikator `import()`/`require()` z niedosłownym argumentem — nie da się go rozwiązać. */
const DYNAMIC_SPECIFIER = "<niedosłowny specyfikator>";

/** Źródła po ścieżce względem katalogu repo (`src/…`); `undefined` = brak pliku. */
type SourceHost = { read(file: string): string | undefined };

const fsHost: SourceHost = {
  read(file) {
    const abs = path.join(ROOT, file);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, "utf8") : undefined;
  },
};

type Resolution = { kind: "file"; file: string } | { kind: "package" } | { kind: "data" } | { kind: "unresolved" };

/**
 * Lokalny moduł (`@/…`, względny) → plik; pakiet → `package`; `.json`/`.css` →
 * `data`; lokalny bez pliku albo niedosłowny specyfikator → `unresolved`
 * (fail-closed: test czerwieni się z nazwą pliku).
 */
function resolveLocal(spec: string, fromFile: string, host: SourceHost): Resolution {
  if (spec === DYNAMIC_SPECIFIER) return { kind: "unresolved" };
  let base: string;
  if (spec.startsWith("@/")) base = path.posix.join("src", spec.slice(2));
  else if (spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/"))
    base = path.posix.join(path.posix.dirname(fromFile), spec);
  else return { kind: "package" };
  if (DATA_FILE.test(base)) return { kind: "data" };
  const ext = path.posix.extname(base);
  const candidates = SOURCE_FILE.test(base)
    ? [base, ...(EMITTED_TO_SOURCE[ext] ?? []).map((e) => base.slice(0, -ext.length) + e)]
    : RESOLVE_SUFFIXES.map((s) => base + s);
  const file = candidates.find((c) => host.read(c) !== undefined);
  return file === undefined ? { kind: "unresolved" } : { kind: "file", file };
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

/** Bramka serwera: funkcja importowana (bez zmiany nazwy) z modułu i wołana w tym samym pliku. */
type Gate = { fn: string; module: string };
const PURCHASE_GATE: Gate = { fn: PURCHASE_CHECK, module: FEATURES_MODULE };

/**
 * Wywołania Stripe, które tworzą płatność albo zmieniają subskrypcję: końcówka
 * łańcucha nazw przy wywołaniu (`stripe.checkout.sessions.create(…)`).
 * Odczyty (`retrieve`, `list`) i `subscriptions.cancel` (zatrzymuje opłaty) poza listą.
 * `refunds.create` też poza listą: oddaje pieniądze, nie pobiera (`src/lib/refund.ts`).
 */
const PAYMENT_CALLS: readonly string[] = [
  "checkout.sessions.create",
  "subscriptions.create",
  "subscriptions.update",
  "subscriptions.resume",
  "subscriptionItems.create",
  "subscriptionItems.update",
  "subscriptionSchedules.create",
  "subscriptionSchedules.update",
  "paymentIntents.create",
  "paymentIntents.confirm",
  "paymentIntents.capture",
  "charges.create",
  "paymentLinks.create",
  "invoices.create",
  "invoices.pay",
  "invoices.finalizeInvoice",
  "invoices.sendInvoice",
  "invoiceItems.create",
  "billingPortal.sessions.create",
  "quotes.accept",
  "subscriptions.migrate",
];

type PaymentCall = { call: string; line: number };

type FileFacts = {
  valueImports: string[];
  /** Nazwy funkcji importowanych bez zmiany nazwy, po module (`import { f } from "m"`). */
  namedValueImports: Map<string, Set<string>>;
  calledIdentifiers: Set<string>;
  paymentCalls: PaymentCall[];
};

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Łańcuch nazw przy wywołaniu: `a.b["c"].d` → ["a", "b", "c", "d"]; urywa się na czymkolwiek innym. */
function calleeChain(expr: ts.Expression): string[] {
  const names: string[] = [];
  let e: ts.Expression = expr;
  for (;;) {
    if (ts.isPropertyAccessExpression(e)) {
      names.unshift(e.name.text);
      e = e.expression;
    } else if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) {
      names.unshift(e.argumentExpression.text);
      e = e.expression;
    } else if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) {
      e = e.expression;
    } else {
      if (ts.isIdentifier(e)) names.unshift(e.text);
      return names;
    }
  }
}

function matchPaymentCall(chain: string[]): string | null {
  return PAYMENT_CALLS.find((p) => {
    const parts = p.split(".");
    // `>=`: odbiorca bywa wywołaniem (`getStripe().subscriptions.create`), którego nazwy łańcuch nie ma.
    return chain.length >= parts.length && parts.every((part, i) => chain[chain.length - parts.length + i] === part);
  }) ?? null;
}

/**
 * Wartościowe specyfikatory modułów (import, export … from, import(), require(),
 * import = require()), importy nazwane, wołane identyfikatory i wywołania płatności.
 */
function analyzeSource(file: string, text: string): FileFacts {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const valueImports: string[] = [];
  const namedValueImports = new Map<string, Set<string>>();
  const calledIdentifiers = new Set<string>();
  const paymentCalls: PaymentCall[] = [];
  /** Dosłowny argument `import()`/`require()` albo znacznik niedosłownego. */
  const specOf = (arg: ts.Expression | undefined) =>
    arg && ts.isStringLiteralLike(arg) ? arg.text : DYNAMIC_SPECIFIER;

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (!isTypeOnlyImport(node)) valueImports.push(spec);
      const bindings = node.importClause?.namedBindings;
      if (!node.importClause?.isTypeOnly && bindings && ts.isNamedImports(bindings)) {
        const names = namedValueImports.get(spec) ?? new Set<string>();
        for (const el of bindings.elements) {
          if (!el.isTypeOnly && (el.propertyName === undefined || el.propertyName.text === el.name.text)) names.add(el.name.text);
        }
        namedValueImports.set(spec, names);
      }
    }
    // `import x = require("x")` (bez `import type x = …`).
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      valueImports.push(specOf(node.moduleReference.expression));
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !isTypeOnlyExport(node)) {
      valueImports.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const [arg] = node.arguments;
      // `import("x")` w kodzie; `typeof import("x")` w typie to ImportTypeNode i tu nie trafia.
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) valueImports.push(specOf(arg));
      else if (ts.isIdentifier(node.expression) && node.expression.text === "require") valueImports.push(specOf(arg));
      if (ts.isIdentifier(node.expression)) calledIdentifiers.add(node.expression.text);
      const payment = matchPaymentCall(calleeChain(node.expression));
      if (payment) paymentCalls.push({ call: payment, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { valueImports, namedValueImports, calledIdentifiers, paymentCalls };
}

/** Plik importuje bramkę z jej modułu (bez zmiany nazwy) i ją woła. */
function callsGate(facts: FileFacts, gate: Gate): boolean {
  return (facts.namedValueImports.get(gate.module)?.has(gate.fn) ?? false) && facts.calledIdentifiers.has(gate.fn);
}

type RouteAnalysis = {
  usesStripe: boolean;
  callsPurchaseCheck: boolean;
  /** Łańcuch plików od trasy do importu `stripe` (do komunikatu błędu); `null` gdy brak. */
  stripeChain: string[] | null;
  /** Importy, których nie da się rozwiązać (`plik → specyfikator`) — strażnik traci widoczność. */
  unresolved: string[];
};

const factsCaches = new WeakMap<SourceHost, Map<string, FileFacts>>();

function factsOf(file: string, host: SourceHost): FileFacts {
  let cache = factsCaches.get(host);
  if (!cache) factsCaches.set(host, (cache = new Map()));
  let f = cache.get(file);
  if (!f) {
    f = analyzeSource(file, host.read(file) ?? "");
    cache.set(file, f);
  }
  return f;
}

/**
 * Przechodnio (BFS po importach lokalnych, do końca domknięcia) sprawdza, czy
 * trasa dochodzi do wartościowego importu `stripe` (najkrótszy łańcuch trafia
 * do komunikatu), i zbiera importy, których nie da się rozwiązać.
 */
function analyzeRoute(routeFile: string, host: SourceHost = fsHost): RouteAnalysis {
  const parent = new Map<string, string | null>([[routeFile, null]]);
  const queue = [routeFile];
  const unresolved: string[] = [];
  let stripeChain: string[] | null = null;
  while (queue.length > 0) {
    const file = queue.shift()!;
    for (const spec of factsOf(file, host).valueImports) {
      if (spec === STRIPE_PACKAGE) {
        if (stripeChain === null) {
          stripeChain = [STRIPE_PACKAGE];
          for (let f: string | null = file; f !== null; f = parent.get(f) ?? null) stripeChain.unshift(f);
        }
        continue;
      }
      const next = resolveLocal(spec, file, host);
      if (next.kind === "unresolved") unresolved.push(`${file} → ${spec}`);
      if (next.kind === "file" && !parent.has(next.file)) {
        parent.set(next.file, file);
        queue.push(next.file);
      }
    }
  }
  return {
    usesStripe: stripeChain !== null,
    callsPurchaseCheck: callsGate(factsOf(routeFile, host), PURCHASE_GATE),
    stripeChain,
    unresolved,
  };
}

const routes = SCANNED_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((abs) => {
  const file = rel(abs);
  return { file, ...analyzeRoute(file) };
});

/**
 * Jedyne pliki w `src`, w których wolno wywołać Stripe tworzącego płatność albo
 * zmieniającego subskrypcję (`PAYMENT_CALLS`): plik → bramka serwera wołana
 * w tym pliku albo wyjątek z uzasadnieniem. Nowy plik = czerwony test; wpis
 * tylko w pełnym procesie płatności (recenzje Leo, Ethan, Ryan).
 */
const PAYMENT_CALL_FILES: Record<string, { gate: Gate } | { exception: string }> = {
  // Sesja Checkout zakupu planu; 409 PURCHASE_CLOSED przed Stripe (#636).
  "src/app/api/subscriptions/checkout/route.ts": { gate: PURCHASE_GATE },
  // Sesja Checkout zadatku; odmowa przy wyłączonych zadatkach przed sesją i Stripe.
  "src/app/api/deposits/create-session/route.ts": { gate: { fn: "isDepositEnabled", module: FEATURES_MODULE } },
  // `subscriptions.update` z `cancel_at_period_end`: zatrzymuje opłaty; zamknięty
  // zakup nie może blokować wyjścia z subskrypcji.
  "src/app/api/subscriptions/cancel/route.ts": { exception: "anulowanie — zatrzymuje opłaty" },
};

const PAYMENT_CONTRACT =
  "wywołanie Stripe tworzące płatność albo zmieniające subskrypcję poza PAYMENT_CALL_FILES: przenieś je do pliku" +
  " z mapy albo dodaj wpis (plik → bramka serwera wołana przed Stripe) w pełnym procesie płatności";

/** Wszystkie pliki kodu w `src` (ścieżki względem repo). */
function walkSources(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkSources(p, acc);
    else if (SOURCE_FILE.test(e.name)) acc.push(rel(p));
  }
  return acc;
}

/** Pliki z wywołaniami płatności: `plik → [wywołanie:linia]`. */
function paymentCallSites(files: string[], host: SourceHost): Map<string, PaymentCall[]> {
  const out = new Map<string, PaymentCall[]>();
  for (const file of files) {
    const calls = factsOf(file, host).paymentCalls;
    if (calls.length > 0) out.set(file, calls);
  }
  return out;
}

/** Naruszenia reguły płatności dla danego zbioru plików i mapy. */
function paymentViolations(
  sites: Map<string, PaymentCall[]>,
  host: SourceHost,
  map: Record<string, { gate: Gate } | { exception: string }> = PAYMENT_CALL_FILES,
): string[] {
  const out: string[] = [];
  for (const [file, calls] of sites) {
    const where = calls.map((c) => `${c.call}:${c.line}`).join(", ");
    const entry = map[file];
    if (!entry) out.push(`${file} (${where}) — plik spoza mapy`);
    else if ("gate" in entry && !callsGate(factsOf(file, host), entry.gate))
      out.push(`${file} (${where}) — nie woła bramki ${entry.gate.fn}() z ${entry.gate.module}`);
  }
  return out;
}

const paymentSites = paymentCallSites(walkSources(path.join(ROOT, "src")), fsHost);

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
  "src/lib/charge-cjs.mjs": 'import Stripe from "stripe";\nexport const charge = () => new Stripe("k");\n',
  "src/lib/charge-require.js": 'const Stripe = require("stripe");\nmodule.exports.charge = () => new Stripe("k");\n',
  "src/lib/catalog.json": '{"plans": []}\n',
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

  it("każdy import w łańcuchach tras da się rozwiązać (poza .json/.css) — bez cichej utraty widoczności", () => {
    const unresolved = [...new Set(routes.flatMap((r) => r.unresolved))];
    expect(unresolved, "nierozwiązany import lokalny albo import()/require() z niedosłownym argumentem").toEqual([]);
  });
});

describe("strażnik wywołań płatności Stripe (cały src, mapa plik → bramka)", () => {
  it("skan widzi dzisiejsze wywołania płatności (checkout, zadatki, anulowanie)", () => {
    expect([...paymentSites.keys()].sort()).toEqual(expect.arrayContaining(Object.keys(PAYMENT_CALL_FILES).sort()));
    expect(paymentSites.get("src/app/api/subscriptions/checkout/route.ts")?.map((c) => c.call)).toContain("checkout.sessions.create");
    expect(paymentSites.get("src/app/api/deposits/create-session/route.ts")?.map((c) => c.call)).toContain("checkout.sessions.create");
    expect(paymentSites.get("src/app/api/subscriptions/cancel/route.ts")?.map((c) => c.call)).toContain("subscriptions.update");
  });

  it("każde wywołanie płatności stoi w pliku z mapy, a plik z bramką ją woła", () => {
    expect(paymentViolations(paymentSites, fsHost), PAYMENT_CONTRACT).toEqual([]);
  });

  it.each(Object.keys(PAYMENT_CALL_FILES))("wpis %s nie jest martwy (plik istnieje i ma wywołanie płatności)", (file) => {
    expect(fsHost.read(file), `${file} nie istnieje — usuń wpis z PAYMENT_CALL_FILES`).toBeDefined();
    expect(paymentSites.has(file), `${file} nie ma już wywołania płatności — usuń wpis z PAYMENT_CALL_FILES`).toBe(true);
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
    expect(r).toEqual({ usesStripe: false, callsPurchaseCheck: false, stripeChain: null, unresolved: [] });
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
      unresolved: [],
    });
    expect(isViolation(r)).toBe(false);
  });
});

describe("strażnik — require, rozszerzenia i nierozwiązane importy (fikstury)", () => {
  it.each([
    ['require("stripe")', 'export async function POST() { const Stripe = require("stripe"); return new Stripe("k"); }\n'],
    ['import Stripe = require("stripe")', 'import Stripe = require("stripe");\nexport async function POST() { return new Stripe("k"); }\n'],
    ['require("@/lib/stripe")', 'export async function POST() { return require("@/lib/stripe").getStripe(); }\n'],
    ['import z sufiksem .js przy pliku .ts', 'import { getStripe } from "@/lib/stripe.js";\nexport async function POST() { return getStripe(); }\n'],
    ["helper .mjs", 'import { charge } from "@/lib/charge-cjs.mjs";\nexport async function POST() { return charge(); }\n'],
    ["helper .js z require", 'import { charge } from "@/lib/charge-require";\nexport async function POST() { return charge(); }\n'],
  ])("czerwone: %s", (_name, source) => {
    const r = analyzeFixture(source);
    expect(r.usesStripe).toBe(true);
    expect(r.unresolved).toEqual([]);
    expect(isViolation(r)).toBe(true);
  });

  it("zielone: import type S = require(\"stripe\")", () => {
    const r = analyzeFixture('import type S = require("stripe");\nexport async function POST(): Promise<S | null> { return null; }\n');
    expect(r).toEqual({ usesStripe: false, callsPurchaseCheck: false, stripeChain: null, unresolved: [] });
  });

  it("zielone: import danych .json i .css (bez kodu)", () => {
    const r = analyzeFixture('import c from "@/lib/catalog.json";\nimport "./styles.css";\nexport async function GET() { return c; }\n');
    expect(r.unresolved).toEqual([]);
    expect(r.usesStripe).toBe(false);
  });

  it.each([
    ["brak pliku", 'import { x } from "@/lib/nie-ma";\nexport async function POST() { return x; }\n', "@/lib/nie-ma"],
    ["brak pliku (względny)", 'import { x } from "./nie-ma";\nexport async function POST() { return x; }\n', "./nie-ma"],
    ["import() z niedosłownym argumentem", 'export async function POST(m: string) { return import(m); }\n', DYNAMIC_SPECIFIER],
    ["require() z szablonem z podstawieniem", 'export async function POST(m: string) { return require(`@/lib/${m}`); }\n', DYNAMIC_SPECIFIER],
  ])("czerwone (nierozwiązany import): %s", (_name, source, spec) => {
    expect(analyzeFixture(source).unresolved).toEqual([`${FIXTURE_ROUTE} → ${spec}`]);
  });
});

describe("strażnik wywołań płatności — przypadki kontrolne (fikstury)", () => {
  const NEW_FILE = "src/lib/billing/new-charge.ts";
  const host = (files: Record<string, string>): SourceHost => ({ read: (f) => files[f] });
  const sitesOf = (files: Record<string, string>) => {
    const h = host(files);
    return { h, sites: paymentCallSites(Object.keys(files), h) };
  };

  it.each([
    ["checkout.sessions.create", "stripe.checkout.sessions.create({})"],
    ["subscriptions.create", "getStripe().subscriptions.create({})"],
    ["subscriptions.update", "stripe.subscriptions.update('sub', {})"],
    ["paymentIntents.create", "stripe.paymentIntents.create({})"],
    ["paymentLinks.create", "stripe.paymentLinks.create({})"],
    ["invoices.create", "stripe.invoices.create({})"],
    ["billingPortal.sessions.create", "stripe.billingPortal.sessions.create({})"],
    ["charges.create", "stripe.charges.create({})"],
    ["paymentIntents.capture", "stripe.paymentIntents.capture('pi')"],
    ["invoices.finalizeInvoice", "stripe.invoices.finalizeInvoice('in')"],
    ["invoices.sendInvoice", "stripe.invoices.sendInvoice('in')"],
    ["quotes.accept", "stripe.quotes.accept('qt')"],
    ["subscriptions.migrate", "stripe.subscriptions.migrate('sub', {})"],
    ["dostęp przez nawiasy", 'stripe["checkout"].sessions["create"]({})'],
    ["opcjonalne wywołanie i !", "stripe!.paymentIntents?.create({})"],
  ])("czerwone: %s w nowym pliku", (_name, call) => {
    const { h, sites } = sitesOf({ [NEW_FILE]: `export const go = (stripe: any) => ${call};\n` });
    expect(paymentViolations(sites, h)).toEqual([expect.stringContaining(`${NEW_FILE} (`)]);
  });

  it.each([
    ["odczyt subskrypcji", "stripe.subscriptions.retrieve('sub')"],
    ["anulowanie od razu", "stripe.subscriptions.cancel('sub')"],
    ["odczyt sesji", "stripe.checkout.sessions.retrieve('cs')"],
    ["drizzle update tabeli", "db.update(subscriptions).set({})"],
    ["samo create bez zasobu", "create({})"],
  ])("zielone (poza listą): %s", (_name, call) => {
    const { h, sites } = sitesOf({ [NEW_FILE]: `export const go = (stripe: any, db: any, subscriptions: any, create: any) => ${call};\n` });
    expect(sites.size).toBe(0);
    expect(paymentViolations(sites, h)).toEqual([]);
  });

  const MAPPED = "src/app/api/subscriptions/checkout/route.ts";
  const CALL = "export async function POST(stripe: any) { if (!isPlanPurchaseOpen()) return null; return stripe.checkout.sessions.create({}); }\n";

  it("zielone: plik z mapy importuje i woła bramkę", () => {
    const { h, sites } = sitesOf({ [MAPPED]: 'import { isPlanPurchaseOpen } from "@/lib/features";\n' + CALL });
    expect(paymentViolations(sites, h)).toEqual([]);
  });

  it.each([
    ["bez importu bramki", CALL],
    ["bramka pod zmienioną nazwą", 'import { isPlanPurchaseOpen as open } from "@/lib/features";\nconst isPlanPurchaseOpen = open;\n' + CALL],
    ["bramka z innego modułu", 'import { isPlanPurchaseOpen } from "@/lib/other";\n' + CALL],
    ["import bez wywołania", 'import { isPlanPurchaseOpen } from "@/lib/features";\nexport async function POST(stripe: any) { return stripe.checkout.sessions.create({}); }\n'],
  ])("czerwone: plik z mapy %s", (_name, source) => {
    const { h, sites } = sitesOf({ [MAPPED]: source });
    expect(paymentViolations(sites, h)).toEqual([expect.stringContaining("nie woła bramki isPlanPurchaseOpen()")]);
  });

  it("wyjątek z mapy nie wymaga bramki", () => {
    const CANCEL = "src/app/api/subscriptions/cancel/route.ts";
    const { h, sites } = sitesOf({ [CANCEL]: "export async function POST(stripe: any) { return stripe.subscriptions.update('sub', {}); }\n" });
    expect(paymentViolations(sites, h)).toEqual([]);
  });

  it("komunikat podaje wywołanie i linię", () => {
    const { h, sites } = sitesOf({ [NEW_FILE]: "\nexport const go = (stripe: any) => stripe.paymentIntents.create({});\n" });
    expect(paymentViolations(sites, h)).toEqual([`${NEW_FILE} (paymentIntents.create:2) — plik spoza mapy`]);
  });
});
