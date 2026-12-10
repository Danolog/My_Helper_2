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
import { EMPLOYEE_ROLES, bookableEmployees } from "@/lib/employee-roles";
import { NON_PROVIDER_SERVICES_CODE as NON_PROVIDER_SERVICES_CODE_SHARED } from "@/lib/plan-access";
import { employees } from "@/lib/schema";
import {
  NON_PROVIDER_SERVICES_CODE,
  NON_PROVIDER_SERVICES_MESSAGE,
  bookableRoleCondition,
  canTakeBookings,
  employeeTakesBookings,
  nonProviderServicesResponse,
  receptionExcludedFromBooking,
} from "@/lib/server/bookable-staff";
import type { DbTx } from "@/lib/server/repository";
import { createChainMock } from "../api/helpers";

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

describe("employeeTakesBookings — rola wykonawcy odczytana w transakcji salonu", () => {
  function fakeTx(rows: unknown[]) {
    const chain = createChainMock(rows as never);
    const tx = { select: vi.fn(() => chain) } as unknown as DbTx;
    return { tx, chain };
  }

  it.each([
    ["employee", true],
    ["owner", true],
    [null, true],
    ["reception", false],
    ["receptionist", false],
  ])("rola %s → %s; warunek osoby i salonu", async (role, expected) => {
    const { tx, chain } = fakeTx([{ role }]);
    expect(await employeeTakesBookings(tx, "salon-1", "emp-1")).toBe(expected);
    const where = (chain.where as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    const q = dialect.sqlToQuery(where);
    expect(q.params).toEqual(["emp-1", "salon-1"]);
  });

  it("osoby nie ma w salonie → false", async () => {
    const { tx } = fakeTx([]);
    expect(await employeeTakesBookings(tx, "salon-1", "emp-x")).toBe(false);
  });
});

describe("bookableEmployees — wybór osoby do wizyty w panelu", () => {
  const LIST = [
    { id: "a", role: "employee" },
    { id: "r", role: "reception" },
    { id: "r2", role: "receptionist" },
    { id: "o", role: "owner" },
    { id: "n", role: null },
  ];

  it("przełącznik włączony: bez recepcji", () => {
    expect(bookableEmployees(LIST).map((e) => e.id)).toEqual(["a", "o", "n"]);
  });

  it("przełącznik włączony: obecny wykonawca wizyty zostaje na liście, nawet z rolą recepcji", () => {
    expect(bookableEmployees(LIST, "r").map((e) => e.id)).toEqual(["a", "r", "o", "n"]);
  });

  it("przełącznik wyłączony: lista bez zmian", () => {
    flags.enforced = false;
    expect(bookableEmployees(LIST)).toEqual(LIST);
  });
});

describe("kod NON_PROVIDER_SERVICES — jedno źródło", () => {
  it("trasa i interfejs używają kodu z `@/lib/plan-access`", () => {
    expect(NON_PROVIDER_SERVICES_CODE).toBe(NON_PROVIDER_SERVICES_CODE_SHARED);
  });
});
