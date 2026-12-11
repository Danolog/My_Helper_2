// @vitest-environment node
/**
 * Lista dozwolonych użytkowników atrapy `__tests__/helpers/plan-tiers-off.ts`
 * (recenzja #874, P1 a).
 *
 * Atrapa wyłącza przełącznik planów (`PLAN_TIERS_ENFORCED = false`), czyli stan,
 * którego po wdrożeniu nie ma na produkcji. Dostały ją 22 pliki tras, które
 * sprawdzają coś innego niż plan, a których atrapy bazy nie podają subskrypcji.
 * Kolejny plik z atrapą to świadoma decyzja w recenzji: dopisanie do tej listy.
 * Nowy test, któremu bramka planu odpowiada 403, ma podać subskrypcję w atrapie
 * bazy albo sprawdzać zakres Basic, a nie wyłączać plany.
 *
 * Dług nazwany w recenzji #874: próg spłaty = pierwszy błąd produkcyjny na którejś
 * z tych tras albo kolejny plik chcący atrapy poza listą.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TESTS_DIR = join(ROOT, "__tests__");
const HELPER = "__tests__/helpers/plan-tiers-off.ts";

const ALLOWED: readonly string[] = [
  "__tests__/api/appointment-materials.test.ts",
  "__tests__/api/available-slots.test.ts",
  "__tests__/api/employees-tenant.test.ts",
  "__tests__/api/employees.test.ts",
  "__tests__/api/product-categories-tenant.test.ts",
  "__tests__/api/products-tenant.test.ts",
  "__tests__/api/products.test.ts",
  "__tests__/api/promo-codes-frozen.test.ts",
  "__tests__/api/promo-codes-tenant.test.ts",
  "__tests__/api/promo-codes-validate.test.ts",
  "__tests__/api/promotions-check-routes.test.ts",
  "__tests__/api/promotions-tenant.test.ts",
  "__tests__/api/reports-comparison-salon-clock.test.ts",
  "__tests__/api/reports-employee-occupancy.test.ts",
  "__tests__/api/reports-role.test.ts",
  "__tests__/api/reports-salon-day-range.test.ts",
  "__tests__/api/salon-modules.test.ts",
  "__tests__/api/salon-settings-atomic-write.test.ts",
  "__tests__/api/salons-service-public.test.ts",
  "__tests__/lib/frozen-promotions-unfreeze.test.ts",
  "__tests__/lib/frozen-promotions.test.ts",
  "__tests__/lib/p5a2-notifications-salon-gateway.test.ts",
];

/** Wszystkie pliki .ts/.tsx w __tests__ (ścieżki względem katalogu repo, z `/`). */
function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    return /\.tsx?$/.test(entry.name) ? [relative(ROOT, path).split("\\").join("/")] : [];
  });
}

/** Odwołanie do modułu atrapy (import, dynamiczny import, vi.mock), bez względu na ścieżkę względną. */
const USES_HELPER = /["'`][^"'`]*helpers\/plan-tiers-off(?:\.ts)?["'`]/;

describe("atrapa plan-tiers-off: zamknięta lista plików", () => {
  const users = testFiles(TESTS_DIR)
    .filter((f) => f !== HELPER && f !== "__tests__/lint/plan-tiers-off-allowlist.test.ts")
    .filter((f) => USES_HELPER.test(readFileSync(join(ROOT, f), "utf8")))
    .sort();

  it("lista dozwolonych ma 22 pliki", () => {
    expect(ALLOWED).toHaveLength(22);
  });

  it("pliki używające atrapy to dokładnie lista dozwolonych (nowy plik = czerwony)", () => {
    expect(users).toEqual([...ALLOWED].sort());
  });

  it("wzorzec wykrywa import atrapy w obu postaciach (kontrola fałszywej zieleni)", () => {
    expect(USES_HELPER.test('(await import("../helpers/plan-tiers-off")).planAccessWithTiersOff(x)')).toBe(true);
    expect(USES_HELPER.test("import { planAccessWithTiersOff } from '../helpers/plan-tiers-off';")).toBe(true);
    expect(USES_HELPER.test('import { x } from "../helpers/waiting-list-provider";')).toBe(false);
  });
});
