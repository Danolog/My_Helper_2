/**
 * Panel nie prowadzi na /pricing (projekt Ethana i uwagi Ryana do #826).
 *
 * Zalogowany salon na /pricing dostaje tylko odnośnik z powrotem do panelu
 * (`/dashboard/subscription`), bo zakup z polem zgody odbywa się w panelu
 * (regulamin pkt 12.2). Odnośnik z panelu na /pricing tworzyłby pętlę: salon
 * bez subskrypcji albo z anulowaną nie miałby gdzie kupić. Zakup we wszystkich
 * stanach panelu daje komponent PanelPurchase.
 *
 * Strażnik skanuje wszystkie pliki .ts/.tsx w `src/app/dashboard` i odrzuca
 * każdy napis ze ścieżką /pricing (href, router.push, redirect, adres z
 * parametrami). Bramka przed przełączeniem `isPlanPurchaseOpen`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DASHBOARD_DIR = "src/app/dashboard";

/**
 * Ścieżka /pricing w napisie: zaraz po cudzysłowie, apostrofie, backticku,
 * po interpolacji (`${origin}/pricing`) albo po pełnym adresie
 * ("https://host/pricing"); plus konkatenacja "/" + "pricing". Komentarze
 * (spacja przed ukośnikiem) i nazwy typu /pricing-old nie pasują.
 */
const PRICING_PATH =
  /(?:["'`}]|https?:\/\/[^\s"'`]+)\/pricing(?![\w-])|["'`]\/\s*["'`]\s*\+\s*["'`]pricing(?![\w-])/m;

function dashboardFiles(): string[] {
  return readdirSync(join(process.cwd(), DASHBOARD_DIR), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
    .map((f) => `${DASHBOARD_DIR}/${f.split("\\").join("/")}`)
    .sort();
}

describe("panel bez odnośników do /pricing", () => {
  const files = dashboardFiles();

  it("skan widzi pliki panelu, w tym komponenty zakupu", () => {
    expect(files).toContain("src/app/dashboard/subscription/_components/no-subscription.tsx");
    expect(files).toContain("src/app/dashboard/subscription/_components/plan-actions.tsx");
    expect(files).toContain("src/app/dashboard/subscription/_components/panel-purchase.tsx");
  });

  it("wzorzec łapie href, router.push i adres z parametrem, a przepuszcza inne ścieżki", () => {
    expect(PRICING_PATH.test('<Link href="/pricing">')).toBe(true);
    expect(PRICING_PATH.test("router.push('/pricing')")).toBe(true);
    expect(PRICING_PATH.test("href={`/pricing?plan=${slug}`}")).toBe(true);
    expect(PRICING_PATH.test('redirect("/pricing#plany")')).toBe(true);
    expect(PRICING_PATH.test('href="/dashboard/subscription"')).toBe(false);
    expect(PRICING_PATH.test('href="/pricing-old"')).toBe(false);
  });

  it("wzorzec łapie warianty z interpolacją, pełnym adresem i konkatenacją", () => {
    expect(PRICING_PATH.test("href={`${origin}/pricing`}")).toBe(true);
    expect(PRICING_PATH.test("href={`${origin}/pricing?plan=basic`}")).toBe(true);
    expect(PRICING_PATH.test("const u = `${process.env.NEXT_PUBLIC_APP_URL}/pricing#plany`;")).toBe(true);
    expect(PRICING_PATH.test('const u = NEXT_PUBLIC_APP_URL + "/pricing";')).toBe(true);
    expect(PRICING_PATH.test('const u = base + "/pricing/";')).toBe(true);
    expect(PRICING_PATH.test('const u = "https://example.test/pricing";')).toBe(true);
    expect(PRICING_PATH.test('const u = new URL("/pricing", origin);')).toBe(true);
    expect(PRICING_PATH.test('const u = "/" + "pricing";')).toBe(true);
  });

  it("wzorzec przepuszcza komentarze, inne ścieżki i nazwy zawierające pricing", () => {
    expect(PRICING_PATH.test(" * /pricing: cennik odsyła salon z powrotem do panelu.")).toBe(false);
    expect(PRICING_PATH.test("// strona /pricing nie jest linkowana")).toBe(false);
    expect(PRICING_PATH.test("href={`${origin}/dashboard/subscription`}")).toBe(false);
    expect(PRICING_PATH.test("href={`${origin}/pricing-old`}")).toBe(false);
    expect(PRICING_PATH.test('const u = "https://example.test/pricing-old";')).toBe(false);
    expect(PRICING_PATH.test('import { EmployeePricingCard } from "./_components/employee-pricing-card";')).toBe(false);
    expect(PRICING_PATH.test('data-testid="employee-pricing-section"')).toBe(false);
  });

  it("żaden plik w src/app/dashboard nie ma ścieżki /pricing", () => {
    const offenders = files.filter((file) =>
      PRICING_PATH.test(readFileSync(join(process.cwd(), file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
