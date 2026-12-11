// @vitest-environment node
/**
 * Kody odmów planu i teksty tej samej odmowy w jednym miejscu
 * (`src/lib/plan-access.ts`, moduł bez importów — bezpieczny dla klienta
 * i serwera). Serwer (`plan-gate`, `bookable-staff`) i interfejs
 * (`plan-refusal`, zakup planu) importują je stamtąd; żaden inny plik nie
 * definiuje własnej kopii napisu kodu.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as planAccess from "@/lib/plan-access";
import * as planRefusal from "@/lib/plan-refusal";

const CODES = {
  EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE: "EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN",
  EMPLOYEE_SLOT_BUSY_CODE: "EMPLOYEE_SLOT_BUSY",
  PLAN_UPGRADE_REQUIRED_CODE: "PLAN_UPGRADE_REQUIRED",
  NON_PROVIDER_SERVICES_CODE: "NON_PROVIDER_SERVICES",
  EMPLOYEE_LIMIT_REACHED_CODE: "EMPLOYEE_LIMIT_REACHED",
} as const;

function sourceFiles(dir: string): string[] {
  return readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
    .map((f) => `${dir}/${f.split("\\").join("/")}`);
}

describe("kody odmów planu — jedno źródło", () => {
  it.each(Object.entries(CODES))("%s eksportuje @/lib/plan-access", (name, value) => {
    expect((planAccess as Record<string, unknown>)[name]).toBe(value);
  });

  it("plan-refusal nie ma własnych kopii kodów ani drugiego tekstu odmowy zakupu Basic", () => {
    const own = Object.keys(planRefusal);
    expect(own).not.toContain("EMPLOYEE_SLOT_BUSY_CODE");
    expect(own).not.toContain("EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE");
    expect(own).not.toContain("basicPlanStaffBlockText");
  });

  it.each(Object.values(CODES))("napis %s jest zdefiniowany tylko w src/lib/plan-access.ts", (value) => {
    const definition = new RegExp(`=\\s*["'\`]${value}["'\`]`);
    const definedIn = sourceFiles("src").filter((file) =>
      definition.test(readFileSync(join(process.cwd(), file), "utf8"))
    );
    expect(definedIn).toEqual(["src/lib/plan-access.ts"]);
  });
});

describe("employeeLimitExceededForPlanMessage — jeden tekst odmowy dla serwera i panelu", () => {
  it("z liczbą osób", () => {
    expect(planAccess.employeeLimitExceededForPlanMessage(3)).toBe("Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich teraz 3. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach.");
  });

  it("bez liczby osób (panel zna tylko kod odmowy)", () => {
    expect(planAccess.employeeLimitExceededForPlanMessage(null)).toBe(
      "Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich więcej. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach."
    );
  });
});
