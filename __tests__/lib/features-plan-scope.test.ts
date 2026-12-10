/**
 * Widoczność stron panelu według planu: `isRouteEnabledForModules` z zakresem
 * planu z serwera (`planScope`). Widoczność = plan daje funkcję ORAZ moduł
 * jest włączony. Nieznany zakres (`null`: ładowanie, błąd) niczego nie ukrywa.
 */
import { describe, expect, it } from "vitest";
import {
  BASIC_REPORT_SLUGS,
  MODULES,
  isRouteEnabledForModules,
  planFeatureForModule,
  planFeatureForRoute,
  type ModulesState,
} from "@/lib/features";

const ALL_ON = Object.fromEntries(MODULES.map((m) => [m.key, true])) as ModulesState;
const ALL_OFF = Object.fromEntries(MODULES.map((m) => [m.key, false])) as ModulesState;

const ADVANCED_REPORTS = [
  "cancellations",
  "materials",
  "materials-profitloss",
  "employee-payroll",
  "employee-occupancy",
  "service-profitability",
  "promotions",
  "monthly-comparison",
  "yearly-comparison",
];

describe("planFeatureForModule", () => {
  it("magazyn, rabaty i raporty zaawansowane zależą od planu", () => {
    expect(planFeatureForModule("products")).toBe("inventory");
    expect(planFeatureForModule("promotions")).toBe("promotions");
    expect(planFeatureForModule("reportsAdvanced")).toBe("reportsAdvanced");
  });

  it("lista oczekujących i bony są w każdym planie", () => {
    expect(planFeatureForModule("waitingList")).toBeNull();
    expect(planFeatureForModule("giftVouchers")).toBeNull();
  });
});

describe("planFeatureForRoute", () => {
  it.each([
    ["/dashboard/products", "inventory"],
    ["/dashboard/products/abc", "inventory"],
    ["/dashboard/promotions", "promotions"],
    ["/dashboard/promo-codes", "promotions"],
  ])("%s → %s", (href, feature) => {
    expect(planFeatureForRoute(href)).toBe(feature);
  });

  it.each(ADVANCED_REPORTS)("raport zaawansowany %s → reportsAdvanced", (slug) => {
    expect(planFeatureForRoute(`/dashboard/reports/${slug}`)).toBe("reportsAdvanced");
  });

  it.each([...BASIC_REPORT_SLUGS])("raport podstawowy %s → bez planu", (slug) => {
    expect(planFeatureForRoute(`/dashboard/reports/${slug}`)).toBeNull();
  });

  it("hub raportów, kalendarz i pracownicy są w każdym planie", () => {
    expect(planFeatureForRoute("/dashboard/reports")).toBeNull();
    expect(planFeatureForRoute("/dashboard/calendar")).toBeNull();
    expect(planFeatureForRoute("/dashboard/employees")).toBeNull();
    expect(planFeatureForRoute("/dashboard/waiting-list")).toBeNull();
  });
});

describe("isRouteEnabledForModules z planem", () => {
  it("Basic: magazyn, rabaty i raporty zaawansowane znikają mimo włączonego modułu", () => {
    for (const href of ["/dashboard/products", "/dashboard/promotions", "/dashboard/promo-codes", "/dashboard/reports/cancellations"]) {
      expect(isRouteEnabledForModules(href, ALL_ON, "basic")).toBe(false);
    }
  });

  it("Basic: rdzeń, raporty podstawowe i moduły bez planu zostają", () => {
    for (const href of ["/dashboard", "/dashboard/reports/revenue", "/dashboard/waiting-list", "/dashboard/vouchers"]) {
      expect(isRouteEnabledForModules(href, ALL_ON, "basic")).toBe(true);
    }
  });

  it("Pro (także okres próbny — serwer daje wtedy zakres pro): pozycja widoczna przy włączonym module", () => {
    expect(isRouteEnabledForModules("/dashboard/products", ALL_ON, "pro")).toBe(true);
    expect(isRouteEnabledForModules("/dashboard/promo-codes", ALL_ON, "pro")).toBe(true);
  });

  it("Pro przy wyłączonym module: pozycja ukryta (przełącznik zostaje preferencją)", () => {
    expect(isRouteEnabledForModules("/dashboard/products", ALL_OFF, "pro")).toBe(false);
  });

  it("nieznany zakres (null, także domyślnie) działa jak przed planami", () => {
    expect(isRouteEnabledForModules("/dashboard/products", ALL_ON, null)).toBe(true);
    expect(isRouteEnabledForModules("/dashboard/products", ALL_ON)).toBe(true);
    expect(isRouteEnabledForModules("/dashboard/products", ALL_OFF, null)).toBe(false);
  });
});
