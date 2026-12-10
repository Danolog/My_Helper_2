// @vitest-environment node
/**
 * Strażnik: zakup planu nie zależy od wyłącznika AI `AI_IN_PLAN`.
 *
 * Plan Pro kupuje się tak samo jak Basic. Wyłącznik AI decyduje tylko o tym,
 * czy funkcje AI działają (bramki AI, poziom AI w panelu, dopisek w cenniku),
 * a nie o tym, czy salon może zapłacić za plan. Gdyby trasa zakupu albo
 * webhook Stripe zaczęły czytać wyłącznik, awaryjne wyłączenie AI
 * zablokowałoby sprzedaż Pro (albo zapis opłaconej subskrypcji).
 *
 * Reguła: żaden plik w `src/app/api/subscriptions/**` i `src/app/api/stripe/**`
 * nie odwołuje się do `isAIInPlanOpen`, `AI_IN_PLAN_OPEN_VALUE` ani do zmiennej
 * `AI_IN_PLAN` (`process.env.AI_IN_PLAN`, `process.env["AI_IN_PLAN"]`, napis
 * `"AI_IN_PLAN"`). Sprawdzamy kod wykonywany i importy, nie komentarze: pliki
 * są parsowane kompilatorem TS. Poziom AI liczony pośrednio przez
 * `@/lib/subscription` (np. pole `aiTier` w `/api/subscriptions/current`) to
 * odczyt do wyświetlenia, nie warunek zakupu, więc się nie liczy.
 *
 * Że zakup Pro naprawdę dochodzi do Stripe z ceną STRIPE_PRICE_PRO przy
 * `AI_IN_PLAN` = "on" i bez zmiennej, potwierdza test trasy
 * (`__tests__/api/subscriptions-checkout.test.ts`, blok „zakup Pro jak Basic”).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED_DIRS = ["src/app/api/subscriptions", "src/app/api/stripe"];
const SOURCE_FILE = /\.(ts|tsx)$/;
/** Nazwy z `@/lib/features`, które wyrażają wyłącznik AI. */
const AI_FLAG_IDENTIFIERS = new Set(["isAIInPlanOpen", "AI_IN_PLAN_OPEN_VALUE"]);
const AI_FLAG_ENV = "AI_IN_PLAN";

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, acc);
    else if (SOURCE_FILE.test(entry.name)) acc.push(p);
  }
  return acc;
}

/** Odwołania do wyłącznika AI w źródle: `nazwa:linia`. Pusta lista = plik czysty. */
function aiFlagReferences(file: string, text: string): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && (AI_FLAG_IDENTIFIERS.has(node.text) || node.text === AI_FLAG_ENV)) {
      found.push(`${node.text}:${at(node)}`);
    } else if (ts.isStringLiteralLike(node) && node.text === AI_FLAG_ENV) {
      found.push(`"${AI_FLAG_ENV}":${at(node)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const files = SCANNED_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)));

describe("strażnik: zakup planu nie czyta wyłącznika AI_IN_PLAN", () => {
  it("skan widzi trasy zakupu i webhooka (checkout, confirm, webhook)", () => {
    const scanned = files.map(rel);
    expect(scanned).toEqual(
      expect.arrayContaining([
        "src/app/api/subscriptions/checkout/route.ts",
        "src/app/api/subscriptions/confirm/route.ts",
        "src/app/api/stripe/webhook/route.ts",
      ]),
    );
  });

  it("żaden plik w src/app/api/subscriptions i src/app/api/stripe nie odwołuje się do isAIInPlanOpen ani AI_IN_PLAN", () => {
    const violations = files.flatMap((abs) =>
      aiFlagReferences(rel(abs), fs.readFileSync(abs, "utf8")).map((ref) => `${rel(abs)} (${ref})`),
    );
    expect(
      violations,
      "zakup Pro ma działać jak Basic także przy wyłączonym AI: przenieś warunek AI do bramki AI, nie do trasy zakupu",
    ).toEqual([]);
  });
});

describe("strażnik AI_IN_PLAN — przypadki kontrolne (fikstury)", () => {
  const FIXTURE = "src/app/api/subscriptions/checkout/route.ts";

  it.each([
    ["import isAIInPlanOpen", 'import { isAIInPlanOpen } from "@/lib/features";\nexport const x = isAIInPlanOpen();\n'],
    ["import pod inną nazwą", 'import { isAIInPlanOpen as aiOpen } from "@/lib/features";\nexport const x = aiOpen();\n'],
    ["AI_IN_PLAN_OPEN_VALUE", 'import { AI_IN_PLAN_OPEN_VALUE } from "@/lib/features";\nexport const x = AI_IN_PLAN_OPEN_VALUE;\n'],
    ["process.env.AI_IN_PLAN", "export const x = process.env.AI_IN_PLAN === 'on';\n"],
    ['process.env["AI_IN_PLAN"]', 'export const x = process.env["AI_IN_PLAN"];\n'],
  ])("czerwone: %s", (_name, source) => {
    expect(aiFlagReferences(FIXTURE, source)).not.toEqual([]);
  });

  it.each([
    ["komentarz z nazwą wyłącznika", "// isAIInPlanOpen i AI_IN_PLAN nie decydują o zakupie\nexport const x = 1;\n"],
    ["inna zmienna środowiska", "export const x = process.env.STRIPE_PRICE_PRO;\n"],
    ["inna funkcja z features", 'import { isPlanPurchaseOpen } from "@/lib/features";\nexport const x = isPlanPurchaseOpen();\n'],
  ])("zielone: %s", (_name, source) => {
    expect(aiFlagReferences(FIXTURE, source)).toEqual([]);
  });
});
