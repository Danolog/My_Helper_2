/**
 * Rekomendacje tygodniowe i trendy AI przy procesie w UTC (Cloud Run): granice
 * tygodnia, miesiąca i dnia oraz etykiety okresu w kalendarzu salonu
 * (Europe/Warsaw), także w dni zmiany czasu i tuż po północy w Warszawie.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ weekRows: [] as unknown[] }));

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({
    raw: (fn: (tx: unknown) => unknown) => {
      const tx = {
        select: (fields?: Record<string, unknown>) => {
          // Tylko zapytanie o wizyty nadchodzącego tygodnia dostaje wiersze.
          const isWeekAppointments =
            !!fields && "appointmentId" in fields && "serviceDuration" in fields && "clientFirstName" in fields;
          const chain: Record<string, unknown> = {};
          for (const step of ["from", "innerJoin", "leftJoin", "where", "groupBy", "orderBy", "limit"]) {
            chain[step] = () => chain;
          }
          chain.then = (resolve: (r: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(isWeekAppointments ? [...m.weekRows] : []).then(resolve, reject);
          return chain;
        },
      };
      return fn(tx);
    },
  }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { getTrendsDateBoundaries } from "@/lib/ai/business/trends";
import {
  generateWeeklyRecommendations,
  getWeeklyDateBoundaries,
} from "@/lib/ai/business/weekly-recommendations";

const iso = (d: Date) => d.toISOString();

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  m.weekRows.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("getWeeklyDateBoundaries — tydzień od jutra w kalendarzu salonu", () => {
  it("proces naprawdę działa w UTC", () => {
    expect(new Date("2026-07-06T22:30:00Z").getDate()).toBe(6);
  });

  it("00:30 wt 07.07 w Warszawie (22:30Z pon): tydzień śr 08.07 – wt 14.07", () => {
    const b = getWeeklyDateBoundaries(new Date("2026-07-06T22:30:00Z"));
    expect(b.weekStartKey).toBe("2026-07-08");
    expect(iso(b.weekStart)).toBe("2026-07-07T22:00:00.000Z");
    expect(iso(b.weekEnd)).toBe("2026-07-14T21:59:59.999Z");
    expect(iso(b.prevWeekStart)).toBe("2026-06-30T22:00:00.000Z");
    expect(iso(b.thirtyDaysAgo)).toBe("2026-06-06T22:30:00.000Z");
  });

  it("23:30 pon 06.07 w Warszawie (21:30Z): jutro to wtorek 07.07", () => {
    const b = getWeeklyDateBoundaries(new Date("2026-07-06T21:30:00Z"));
    expect(b.weekStartKey).toBe("2026-07-07");
    expect(iso(b.weekStart)).toBe("2026-07-06T22:00:00.000Z");
  });

  it("tydzień przez zmianę czasu na zimowy (25.10.2026): start w CEST, koniec w CET", () => {
    const b = getWeeklyDateBoundaries(new Date("2026-10-24T10:00:00Z"));
    expect(iso(b.weekStart)).toBe("2026-10-24T22:00:00.000Z");
    expect(iso(b.weekEnd)).toBe("2026-10-31T22:59:59.999Z");
  });

  it("tydzień przez zmianę czasu na letni (29.03.2026): start w CET, koniec w CEST", () => {
    const b = getWeeklyDateBoundaries(new Date("2026-03-27T10:00:00Z"));
    expect(iso(b.weekStart)).toBe("2026-03-27T23:00:00.000Z");
    expect(iso(b.weekEnd)).toBe("2026-04-03T21:59:59.999Z");
  });
});

describe("generateWeeklyRecommendations — dni rozbicia to dni salonu", () => {
  function appt(id: string, startIso: string) {
    const startTime = new Date(startIso);
    return {
      appointmentId: id,
      startTime,
      endTime: new Date(startTime.getTime() + 30 * 60_000),
      status: "confirmed",
      clientId: `client-${id}`,
      clientFirstName: "Ewa",
      clientLastName: "Kowalska",
      employeeId: "emp-1",
      employeeFirstName: "Anna",
      employeeLastName: "Nowak",
      serviceName: "Strzyżenie",
      servicePrice: "100.00",
      serviceDuration: 30,
    };
  }

  it("wizyta 00:30 w Warszawie (22:30Z) trafia do swojego dnia, a nie do poprzedniego", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // pon 06.07.2026, 12:00 w Warszawie → tydzień wt 07.07 – pn 13.07
    vi.setSystemTime(new Date("2026-07-06T10:00:00Z"));
    m.weekRows.push(
      appt("a", "2026-07-07T22:30:00Z"), // śr 08.07, 00:30
      appt("b", "2026-07-08T21:30:00Z"), // śr 08.07, 23:30
      appt("c", "2026-07-06T22:15:00Z") // wt 07.07, 00:15
    );
    const result = await generateWeeklyRecommendations("salon-1");
    expect(result.dayBreakdown.map((d) => d.date)).toEqual([
      "2026-07-07",
      "2026-07-08",
      "2026-07-09",
      "2026-07-10",
      "2026-07-11",
      "2026-07-12",
      "2026-07-13",
    ]);
    const byDate = Object.fromEntries(result.dayBreakdown.map((d) => [d.date, d]));
    expect(byDate["2026-07-07"]).toMatchObject({ dayName: "Wtorek", appointmentCount: 1 });
    expect(byDate["2026-07-08"]).toMatchObject({ dayName: "Środa", appointmentCount: 2 });
    expect(result.summary.weekStart).toBe("7 lipca");
    expect(result.summary.weekEnd).toBe("13 lipca 2026");
    expect(result.weekRange).toEqual({
      start: "2026-07-06T22:00:00.000Z",
      end: "2026-07-13T21:59:59.999Z",
    });
  });
});

describe("getTrendsDateBoundaries — miesiąc i tydzień w kalendarzu salonu", () => {
  it("00:30 sob 01.08 w Warszawie (22:30Z 31.07): już sierpień", () => {
    const b = getTrendsDateBoundaries(new Date("2026-07-31T22:30:00Z"));
    expect(b.todayKey).toBe("2026-08-01");
    expect(iso(b.currentMonthStart)).toBe("2026-07-31T22:00:00.000Z");
    expect(b.previousMonthStartKey).toBe("2026-07-01");
    expect(iso(b.previousMonthStart)).toBe("2026-06-30T22:00:00.000Z");
    expect(iso(b.previousMonthEnd)).toBe("2026-07-31T21:59:59.999Z");
    expect(iso(b.threeMonthsAgoStart)).toBe("2026-05-31T22:00:00.000Z");
    // tydzień od poniedziałku 27.07
    expect(b.currentWeekStartKey).toBe("2026-07-27");
    expect(iso(b.currentWeekStart)).toBe("2026-07-26T22:00:00.000Z");
    expect([b.previousWeekStartKey, b.previousWeekEndKey]).toEqual(["2026-07-20", "2026-07-26"]);
    expect(iso(b.previousWeekStart)).toBe("2026-07-19T22:00:00.000Z");
    expect(iso(b.previousWeekEnd)).toBe("2026-07-26T21:59:59.999Z");
  });

  it("23:30 pt 31.07 w Warszawie (21:30Z): jeszcze lipiec", () => {
    const b = getTrendsDateBoundaries(new Date("2026-07-31T21:30:00Z"));
    expect(b.todayKey).toBe("2026-07-31");
    expect(iso(b.currentMonthStart)).toBe("2026-06-30T22:00:00.000Z");
  });

  it("tydzień po zmianie czasu na letni: pon 30.03 w CEST, poprzedni tydzień z dobą 23 h", () => {
    const b = getTrendsDateBoundaries(new Date("2026-03-30T10:00:00Z"));
    expect(iso(b.currentWeekStart)).toBe("2026-03-29T22:00:00.000Z");
    expect(iso(b.previousWeekStart)).toBe("2026-03-22T23:00:00.000Z");
    expect(iso(b.previousWeekEnd)).toBe("2026-03-29T21:59:59.999Z");
  });

  it("styczeń: poprzedni miesiąc to grudzień poprzedniego roku, w CET", () => {
    const b = getTrendsDateBoundaries(new Date("2026-01-15T12:00:00Z"));
    expect(b.previousMonthStartKey).toBe("2025-12-01");
    expect(iso(b.previousMonthStart)).toBe("2025-11-30T23:00:00.000Z");
    expect(iso(b.previousMonthEnd)).toBe("2025-12-31T22:59:59.999Z");
  });
});
