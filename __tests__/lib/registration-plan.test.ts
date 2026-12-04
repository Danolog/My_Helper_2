/**
 * Plan wybrany przy rejestracji przechodzi do okna zakładania salonu w adresie
 * panelu (`/dashboard?plan=<slug>`), żeby właściciel nie wybierał planu drugi raz.
 * Do adresu i z adresu przechodzą tylko plany w sprzedaży (prawdziwa lista
 * PLANS_ON_SALE: ["basic", "pro"]).
 */
import { describe, expect, it } from "vitest";
import {
  REGISTRATION_PLAN_PARAM,
  dashboardPathWithPlan,
  registrationPlanFromParam,
} from "@/lib/registration-plan";

describe("dashboardPathWithPlan", () => {
  it.each([
    ["basic", "/dashboard?plan=basic"],
    ["pro", "/dashboard?plan=pro"],
  ])("plan w sprzedaży %s → %s", (slug, expected) => {
    expect(dashboardPathWithPlan(slug)).toBe(expected);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["pusty napis", ""],
    ["plan spoza sprzedaży", "enterprise"],
    ["wielkie litery", "PRO"],
  ])("%s → /dashboard bez parametru", (_label, slug) => {
    expect(dashboardPathWithPlan(slug)).toBe("/dashboard");
  });

  it("nazwa parametru to plan", () => {
    expect(REGISTRATION_PLAN_PARAM).toBe("plan");
  });
});

describe("registrationPlanFromParam", () => {
  it.each(["basic", "pro"])("%s → ten sam plan", (slug) => {
    expect(registrationPlanFromParam(slug)).toBe(slug);
  });

  it.each([
    ["null (brak parametru)", null],
    ["undefined", undefined],
    ["pusty napis", ""],
    ["plan spoza sprzedaży", "gold"],
    ["wielkie litery", "Basic"],
    ["spacje wokół", " basic "],
  ])("%s → null", (_label, value) => {
    expect(registrationPlanFromParam(value)).toBeNull();
  });

  it("adres z dashboardPathWithPlan daje z powrotem ten sam plan", () => {
    const url = new URL(dashboardPathWithPlan("pro"), "http://localhost");
    expect(registrationPlanFromParam(url.searchParams.get(REGISTRATION_PLAN_PARAM))).toBe("pro");
  });
});
