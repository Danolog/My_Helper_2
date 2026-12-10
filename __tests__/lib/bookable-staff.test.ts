// @vitest-environment node
/**
 * Kto może przyjmować rezerwacje (`src/lib/server/bookable-staff.ts`): rola
 * nieprzyjmująca klientów (recepcja, `NON_PROVIDER_ROLES`) nie jest wykonawcą
 * wizyty — nie ma wolnych terminów, nie dostaje wizyt ani usług. Reguła
 * obowiązuje razem z planami (`PLAN_TIERS_ENFORCED`); przy wyłączonym
 * przełączniku zachowanie sprzed zmiany (recepcja z grafikiem i usługami nadal
 * rezerwowalna), bo panel pozwalał dotąd przypisać recepcji usługi.
 */
import { and, eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPLOYEE_ROLES } from "@/lib/employee-roles";
import { employees } from "@/lib/schema";
import {
  NON_PROVIDER_SERVICES_CODE,
  NON_PROVIDER_SERVICES_MESSAGE,
  bookableRoleCondition,
  canTakeBookings,
  nonProviderServicesResponse,
  receptionExcludedFromBooking,
} from "@/lib/server/bookable-staff";

const flags = vi.hoisted(() => ({ enforced: true }));
vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return flags.enforced;
    },
  };
});

const dialect = new PgDialect();

beforeEach(() => {
  flags.enforced = true;
});

describe("bookableRoleCondition", () => {
  it("przełącznik włączony: warunek wyklucza role recepcji", () => {
    const cond = bookableRoleCondition();
    expect(cond).toBeDefined();
    const q = dialect.sqlToQuery(and(eq(employees.isActive, true), cond)!);
    expect(q.sql).toContain('"employees"."role" not in ($2, $3)');
    expect(q.params).toEqual([true, "receptionist", "reception"]);
  });

  it("przełącznik wyłączony: brak warunku (zachowanie sprzed zmiany)", () => {
    flags.enforced = false;
    expect(bookableRoleCondition()).toBeUndefined();
    expect(receptionExcludedFromBooking()).toBe(false);
  });
});

describe("canTakeBookings", () => {
  it.each([
    ["employee", true],
    ["owner", true],
    [null, true],
    ["reception", false],
    ["receptionist", false],
  ])("przełącznik włączony: %s → %s", (role, expected) => {
    expect(canTakeBookings(role)).toBe(expected);
  });

  it("przełącznik wyłączony: recepcja też (dzisiejsze zachowanie)", () => {
    flags.enforced = false;
    expect(canTakeBookings("reception")).toBe(true);
  });
});

describe("nonProviderServicesResponse", () => {
  it("400 NON_PROVIDER_SERVICES z polskim komunikatem", async () => {
    const res = nonProviderServicesResponse();
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      success: false,
      code: NON_PROVIDER_SERVICES_CODE,
      error: NON_PROVIDER_SERVICES_MESSAGE,
    });
  });
});

describe("EMPLOYEE_ROLES — stała lista ról (walidacja Zod)", () => {
  it("cztery role zapisywane przez panel: owner, employee, receptionist, reception", () => {
    expect([...EMPLOYEE_ROLES]).toEqual(["owner", "employee", "receptionist", "reception"]);
  });
});
