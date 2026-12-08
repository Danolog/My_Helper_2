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

/** Napis zaczynający się od /pricing w cudzysłowie, apostrofie albo backticku. */
const PRICING_PATH = /["'`]\/pricing(?:[/?#"'`]|$)/m;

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

  it("żaden plik w src/app/dashboard nie ma ścieżki /pricing", () => {
    const offenders = files.filter((file) =>
      PRICING_PATH.test(readFileSync(join(process.cwd(), file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
