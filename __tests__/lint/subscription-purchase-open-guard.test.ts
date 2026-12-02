// @vitest-environment node
/**
 * Strażnik zamkniętego zakupu planu: każda trasa w `src/app/api/subscriptions/**`
 * i `src/app/api/stripe/**`, która korzysta ze Stripe (import `stripe`,
 * `@/lib/stripe*`) albo z potwierdzenia Checkout
 * (`@/lib/subscription-confirmation`), woła `isPlanPurchaseOpen()`
 * z `@/lib/features` — albo jest na jawnej liście wyjątków z uzasadnieniem.
 *
 * Powód: zamknięcie zakupu ma być kontrolą w kodzie, a nie skutkiem braku
 * klucza Stripe na hostingu. Nowa trasa, która mogłaby założyć płatność albo
 * płatną subskrypcję, bez tej kontroli czerwieni test.
 *
 * Mechanizm: plik trasy jest parsowany przez kompilator TS; liczą się
 * deklaracje importu (specyfikator modułu) i wywołanie identyfikatora
 * `isPlanPurchaseOpen` zaimportowanego z `@/lib/features`.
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

function isStripeModule(spec: string): boolean {
  return spec === "stripe" || /^@\/lib\/stripe(-[\w-]+)?$/.test(spec) || spec === "@/lib/subscription-confirmation";
}

type RouteAnalysis = { usesStripe: boolean; callsPurchaseCheck: boolean };

function analyzeRoute(abs: string): RouteAnalysis {
  const text = fs.readFileSync(abs, "utf8");
  const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let usesStripe = false;
  let importsCheck = false;
  let callsCheck = false;

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (isStripeModule(spec)) usesStripe = true;
      const bindings = node.importClause?.namedBindings;
      if (spec === FEATURES_MODULE && bindings && ts.isNamedImports(bindings)) {
        importsCheck ||= bindings.elements.some(
          (el) => el.name.text === PURCHASE_CHECK && (el.propertyName === undefined || el.propertyName.text === PURCHASE_CHECK),
        );
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === PURCHASE_CHECK) {
      callsCheck = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { usesStripe, callsPurchaseCheck: importsCheck && callsCheck };
}

const routes = SCANNED_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((abs) => ({
  file: rel(abs),
  ...analyzeRoute(abs),
}));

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
      .filter((r) => r.usesStripe && !r.callsPurchaseCheck && !(r.file in EXCEPTIONS))
      .map((r) => r.file);
    expect(violations, CONTRACT).toEqual([]);
  });

  it("checkout (tworzy sesję płatności) woła isPlanPurchaseOpen() i nie jest wyjątkiem", () => {
    const checkout = routes.find((r) => r.file === "src/app/api/subscriptions/checkout/route.ts");
    expect(checkout).toEqual({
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
