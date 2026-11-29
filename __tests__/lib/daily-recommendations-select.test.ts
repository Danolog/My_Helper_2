/**
 * Rekomendacje dzienne (@/lib/ai/business/daily-recommendations) nie czytają
 * notatek wizyt: rekomendacje ich nie używają, a dane kartoteki klienta czyta
 * z warstwy AI tylko podsumowanie wizyty (zob. __tests__/lint/client-record-ai-guard.test.ts).
 *
 * Atrapa `forSalon(...).raw(tx => ...)` zapisuje listę kolumn każdego selectu
 * razem z tabelą z `.from(...)`; schema prawdziwa, więc kolumny porównywane
 * są z obiektami kolumn drizzle.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => {
  interface Query {
    columns: Record<string, unknown> | undefined;
    from: unknown;
  }
  const queries: Query[] = [];
  const tx = {
    select: (columns?: Record<string, unknown>) => {
      const query: Query = { columns, from: undefined };
      queries.push(query);
      const chain: Record<string, unknown> = {};
      for (const step of ["innerJoin", "leftJoin", "where", "groupBy", "orderBy", "limit"]) {
        chain[step] = () => chain;
      }
      chain.from = (table: unknown) => {
        query.from = table;
        return chain;
      };
      chain.then = (resolve: (v: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve([]).then(resolve, reject);
      return chain;
    },
  };
  return { queries, tx };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (t: typeof m.tx) => unknown) => fn(m.tx) }),
}));
// Surowe `db` bez metod: zapytanie z pominięciem `forSalon` nie trafi do atrapy.
vi.mock("@/lib/db", () => ({ db: {} }));

import { generateDailyRecommendations } from "@/lib/ai/business/daily-recommendations";
import { appointments, clients } from "@/lib/schema";

beforeEach(() => {
  m.queries.length = 0;
});

describe("daily-recommendations — odczyt bez notatek wizyt", () => {
  it("select jutrzejszych wizyt nie wybiera appointments.notes", async () => {
    await generateDailyRecommendations("salon-1");

    const appointmentQuery = m.queries.find((q) => q.from === appointments);
    expect(appointmentQuery?.columns).toBeDefined();
    expect(Object.keys(appointmentQuery!.columns!)).not.toContain("notes");
    expect(Object.values(appointmentQuery!.columns!)).not.toContain(appointments.notes);
    // Pola, z których rekomendacje faktycznie korzystają, zostają.
    expect(appointmentQuery!.columns).toMatchObject({
      startTime: appointments.startTime,
      status: appointments.status,
      clientFirstName: clients.firstName,
    });
  });

  it("żaden select nie wybiera notatek, preferencji ani alergii z kartoteki", async () => {
    await generateDailyRecommendations("salon-1");

    expect(m.queries.length).toBeGreaterThan(0);
    const forbidden = [appointments.notes, clients.notes, clients.preferences, clients.allergies];
    for (const query of m.queries) {
      expect(query.columns, "select bez listy kolumn czyta cały wiersz").toBeDefined();
      for (const column of forbidden) {
        expect(Object.values(query.columns!)).not.toContain(column);
      }
    }
  });

  it("bez wizyt jutro zwraca rekomendację pustego grafiku", async () => {
    const result = await generateDailyRecommendations("salon-1");

    expect(result.success).toBe(true);
    expect(result.summary.totalAppointments).toBe(0);
    expect(result.recommendations.map((r) => r.id)).toContain("empty-schedule");
  });
});
