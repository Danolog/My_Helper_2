/**
 * Początek miesiąca w kalendarzu salonu przy procesie w UTC: limit AI
 * (checkAIBudget) i „nowi klienci w tym miesiącu” w sugestiach AI. Wcześniej
 * `new Date(rok, miesiąc, 1)` w strefie procesu — 1. dzień miesiąca zaczynał
 * się o 02:00/01:00 w Warszawie, a 00:30 1.08 w Warszawie liczyło się jako lipiec.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ gte: [] as Date[] }));

vi.mock("drizzle-orm", async (importActual) => {
  const actual = await importActual<typeof import("drizzle-orm")>();
  return {
    ...actual,
    gte: (...args: Parameters<typeof actual.gte>) => {
      if (args[1] instanceof Date) m.gte.push(args[1]);
      return actual.gte(...args);
    },
  };
});
vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({
    raw: (fn: (tx: unknown) => unknown) => {
      const chain: Record<string, unknown> = {};
      for (const step of ["select", "from", "innerJoin", "leftJoin", "where", "groupBy", "orderBy", "limit"]) {
        chain[step] = () => chain;
      }
      chain.then = (resolve: (r: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve([]).then(resolve, reject);
      return fn({ select: () => chain });
    },
  }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { generateBusinessSuggestions } from "@/lib/ai/business/suggestions";
import { checkAIBudget } from "@/lib/ai/usage-limits";

const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"] });
  m.gte.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("checkAIBudget — miesiąc limitu od północy salonu 1. dnia", () => {
  it.each([
    // 00:30 sob 01.08 w Warszawie: już sierpień
    ["2026-07-31T22:30:00Z", "2026-07-31T22:00:00.000Z"],
    // 23:30 pt 31.07 w Warszawie: jeszcze lipiec
    ["2026-07-31T21:30:00Z", "2026-06-30T22:00:00.000Z"],
    // zima, +01:00
    ["2026-01-15T12:00:00Z", "2025-12-31T23:00:00.000Z"],
    // listopad po zmianie czasu (25.10): 1.11 w CET
    ["2026-11-01T00:30:00Z", "2026-10-31T23:00:00.000Z"],
  ])("teraz %s → od %s", async (now, monthStart) => {
    vi.setSystemTime(new Date(now));
    await checkAIBudget("salon-1");
    expect(iso(m.gte)).toEqual([monthStart]);
  });
});

describe("generateBusinessSuggestions — nowi klienci od 1. dnia miesiąca salonu", () => {
  it("00:30 01.08 w Warszawie: próg to północ salonu 1.08", async () => {
    vi.setSystemTime(new Date("2026-07-31T22:30:00Z"));
    await generateBusinessSuggestions("salon-1");
    expect(iso(m.gte)).toContain("2026-07-31T22:00:00.000Z");
    // stary próg z new Date(2026, 6, 1) w UTC
    expect(iso(m.gte)).not.toContain("2026-07-01T00:00:00.000Z");
  });
});
