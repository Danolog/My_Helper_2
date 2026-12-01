/**
 * Rekomendacje na jutro (@/lib/ai/business/daily-recommendations) przy procesie
 * w UTC (Cloud Run): „jutro” i godzina szczytu liczone na zegarze salonu
 * (Europe/Warsaw), także w dni zmiany czasu i tuż po północy w Warszawie.
 *
 * Atrapa `forSalon(...).raw(tx => ...)` zwraca wiersze według tabeli z `.from(...)`.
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

import {
  generateDailyRecommendations,
  getDailyDateBoundaries,
} from "@/lib/ai/business/daily-recommendations";
import { appointments } from "@/lib/schema";

let seq = 0;

/** Wiersz jutrzejszej wizyty (kształt selectu z daily-recommendations.ts). */
function appt(startIso: string) {
  seq += 1;
  const startTime = new Date(startIso);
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

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"] });
  m.rowsByTable.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("getDailyDateBoundaries — jutro w kalendarzu salonu", () => {
  it("proces naprawdę działa w UTC", () => {
    expect(new Date("2026-07-06T22:30:00Z").getDate()).toBe(6);
  });

  it("00:30 we wtorek w Warszawie (w UTC jeszcze poniedziałek): jutro to środa", () => {
    const b = getDailyDateBoundaries(new Date("2026-07-06T22:30:00Z"));
    expect(b.tomorrowStart.toISOString()).toBe("2026-07-07T22:00:00.000Z");
    expect(b.tomorrowEnd.toISOString()).toBe("2026-07-08T21:59:59.999Z");
    expect(b.tomorrowDayOfWeek).toBe(3);
    expect(b.tomorrowDayName).toBe("Sroda");
  });

  it("23:30 w poniedziałek w Warszawie: jutro to wtorek od północy salonu", () => {
    const b = getDailyDateBoundaries(new Date("2026-07-06T21:30:00Z"));
    expect(b.tomorrowStart.toISOString()).toBe("2026-07-06T22:00:00.000Z");
    expect(b.tomorrowEnd.toISOString()).toBe("2026-07-07T21:59:59.999Z");
    expect(b.tomorrowDayOfWeek).toBe(2);
  });

  it("jutro = 29.03.2026 (zmiana na czas letni): doba ma 23 h", () => {
    const b = getDailyDateBoundaries(new Date("2026-03-28T12:00:00Z"));
    expect(b.tomorrowStart.toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(b.tomorrowEnd.toISOString()).toBe("2026-03-29T21:59:59.999Z");
    expect(b.tomorrowDayOfWeek).toBe(0);
  });

  it("jutro = 25.10.2026 (zmiana na czas zimowy): doba ma 25 h", () => {
    const b = getDailyDateBoundaries(new Date("2026-10-24T12:00:00Z"));
    expect(b.tomorrowStart.toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(b.tomorrowEnd.toISOString()).toBe("2026-10-25T22:59:59.999Z");
    expect(b.tomorrowDayOfWeek).toBe(0);
  });
});

describe("generateDailyRecommendations — godzina szczytu i data na zegarze salonu", () => {
  async function run(nowIso: string, startIsos: string[]) {
    vi.setSystemTime(new Date(nowIso));
    m.rowsByTable.set(appointments, startIsos.map(appt));
    return generateDailyRecommendations("salon-1");
  }

  it("lato: trzy wizyty o 08:00Z to szczyt o 10:00, a data i dzień to środa 8 lipca", async () => {
    const result = await run("2026-07-06T22:30:00Z", [
      "2026-07-08T07:00:00Z",
      "2026-07-08T08:00:00Z",
      "2026-07-08T08:00:00Z",
      "2026-07-08T08:00:00Z",
    ]);

    const peak = result.recommendations.find((r) => r.id === "peak-hour");
    expect(peak?.title).toBe("Szczyt wizyt o 10:00");
    expect(peak?.timeSlot).toBe("10:00");
    expect(result.summary.date).toBe("8 lipca 2026");
    expect(result.summary.dayOfWeek).toBe("Sroda");
    expect(result.summary.firstAppointment).toBe("09:00");
    expect(result.tomorrowDate).toBe("2026-07-07T22:00:00.000Z");
  });

  it("29.03.2026 (czas letni od 03:00): 08:00Z to szczyt o 10:00", async () => {
    const result = await run("2026-03-28T12:00:00Z", [
      "2026-03-29T08:00:00Z",
      "2026-03-29T08:10:00Z",
      "2026-03-29T08:20:00Z",
    ]);
    expect(result.recommendations.find((r) => r.id === "peak-hour")?.title).toBe(
      "Szczyt wizyt o 10:00"
    );
    expect(result.summary.date).toBe("29 marca 2026");
    expect(result.summary.dayOfWeek).toBe("Niedziela");
  });

  it("25.10.2026 (czas zimowy od 03:00): 09:00Z to szczyt o 10:00", async () => {
    const result = await run("2026-10-24T12:00:00Z", [
      "2026-10-25T09:00:00Z",
      "2026-10-25T09:15:00Z",
      "2026-10-25T09:30:00Z",
    ]);
    expect(result.recommendations.find((r) => r.id === "peak-hour")?.title).toBe(
      "Szczyt wizyt o 10:00"
    );
    expect(result.summary.date).toBe("25 października 2026");
  });

  it("wizyty tuż po północy salonu (22:30Z) liczą się do godziny 0, nie 22", async () => {
    const result = await run("2026-07-06T12:00:00Z", [
      "2026-07-06T22:10:00Z",
      "2026-07-06T22:20:00Z",
      "2026-07-06T22:30:00Z",
    ]);
    expect(result.recommendations.find((r) => r.id === "peak-hour")?.title).toBe(
      "Szczyt wizyt o 0:00"
    );
  });

  it("mniej niż 3 wizyty w jednej godzinie: bez rekomendacji szczytu", async () => {
    const result = await run("2026-07-06T12:00:00Z", [
      "2026-07-07T07:00:00Z",
      "2026-07-07T08:00:00Z",
      "2026-07-07T09:00:00Z",
    ]);
    expect(result.recommendations.find((r) => r.id === "peak-hour")).toBeUndefined();
  });

  it("brak wizyt: rekomendacja pustego grafiku z datą salonu", async () => {
    const result = await run("2026-07-06T22:30:00Z", []);
    const empty = result.recommendations.find((r) => r.id === "empty-schedule");
    expect(empty?.description).toContain("(8 lipca 2026)");
  });
});
