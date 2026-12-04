/**
 * Odmiana liczebników w tytułach AI biznesowego (alert niskiego stanu magazynu,
 * rekomendacja dzienna o wizytach na jutro). Atrapa `forSalon(...).raw(tx => ...)`
 * zwraca wiersze według tabeli z `.from(...)`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const rowsByTable = new Map<unknown, unknown[]>();
  const tx = {
    select: () => {
      let table: unknown;
      const chain: Record<string, unknown> = {};
      for (const step of ["innerJoin", "leftJoin", "where", "groupBy", "orderBy", "limit"]) {
        chain[step] = () => chain;
      }
      chain.from = (t: unknown) => {
        table = t;
        return chain;
      };
      chain.then = (resolve: (v: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(rowsByTable.get(table) ?? []).then(resolve, reject);
      return chain;
    },
  };
  return { rowsByTable, tx };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (t: typeof m.tx) => unknown) => fn(m.tx) }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { generateBusinessAlerts } from "@/lib/ai/business/alerts";
import { generateDailyRecommendations } from "@/lib/ai/business/daily-recommendations";
import { appointments, products } from "@/lib/schema";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-06T12:00:00Z"));
  m.rowsByTable.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

function product(i: number) {
  return { name: `Produkt ${i}`, quantity: "1", minQuantity: "5", unit: "szt" };
}

let seq = 0;
function appt(hourUtc: number) {
  seq += 1;
  const startTime = new Date(Date.UTC(2026, 6, 7, hourUtc, 0, 0));
  return {
    appointmentId: `appt-${seq}`,
    startTime,
    endTime: new Date(startTime.getTime() + 30 * 60_000),
    status: "confirmed",
    clientId: `client-${seq}`,
    clientFirstName: "Ewa",
    clientLastName: "Kowalska",
    clientPhone: null,
    employeeId: `emp-${seq}`,
    employeeFirstName: "Anna",
    employeeLastName: "Nowak",
    serviceName: "Strzyżenie",
    servicePrice: "100.00",
    serviceDuration: 30,
  };
}

describe("alert niskiego stanu magazynu — odmiana", () => {
  it.each([
    [1, "1 produkt z niskim stanem magazynowym"],
    [3, "3 produkty z niskim stanem magazynowym"],
    [12, "12 produktów z niskim stanem magazynowym"],
    [22, "22 produkty z niskim stanem magazynowym"],
  ])("%i produktów", async (n, expected) => {
    m.rowsByTable.set(products, Array.from({ length: n }, (_, i) => product(i)));
    const result = await generateBusinessAlerts("salon-1");
    expect(result.alerts.find((a) => a.id === "low-stock")?.title).toBe(expected);
  });
});

describe("rekomendacja dzienna o wizytach na jutro — odmiana", () => {
  it.each([
    [1, "1 wizyta zaplanowana na jutro", "zaplanowano 1 wizytę z"],
    [2, "2 wizyty zaplanowane na jutro", "zaplanowano 2 wizyty z"],
    [5, "5 wizyt zaplanowanych na jutro", "zaplanowano 5 wizyt z"],
    [22, "22 wizyty zaplanowane na jutro", "zaplanowano 22 wizyty z"],
  ])("%i wizyt", async (n, expected, desc) => {
    m.rowsByTable.set(appointments, Array.from({ length: n }, (_, i) => appt(8 + (i % 8))));
    const result = await generateDailyRecommendations("salon-1");
    const rec = result.recommendations.find((r) => r.id === "schedule-overview");
    expect(rec?.title).toBe(expected);
    expect(rec?.description).toContain(desc);
  });
});
