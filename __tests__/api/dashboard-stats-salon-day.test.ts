/**
 * GET /api/dashboard/stats przy procesie w UTC (Cloud Run): „dziś”, 30 dni i
 * bieżący miesiąc liczone od północy salonu (Europe/Warsaw), a dzień tygodnia
 * grafiku z kalendarza salonu. Wcześniej data była warszawska, ale północ
 * `new Date(y, m, d)` w strefie procesu — „dziś” zaczynało się o 02:00.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/dashboard/stats/route";

const m = vi.hoisted(() => {
  const queue: unknown[][] = [];
  const chain = (): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    for (const step of ["select", "from", "where", "leftJoin", "innerJoin", "orderBy", "limit"]) {
      c[step] = () => c;
    }
    c.then = (resolve: (rows: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(queue.shift() ?? []).then(resolve, reject);
    return c;
  };
  return {
    queue,
    db: { select: () => chain() },
    getSession: vi.fn(),
    bounds: { gte: [] as Date[], lte: [] as Date[] },
    eqArgs: [] as unknown[],
  };
});

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    gte: (...args: Parameters<typeof actual.gte>) => {
      if (args[1] instanceof Date) m.bounds.gte.push(args[1]);
      return actual.gte(...args);
    },
    lte: (...args: Parameters<typeof actual.lte>) => {
      if (args[1] instanceof Date) m.bounds.lte.push(args[1]);
      return actual.lte(...args);
    },
    eq: (...args: Parameters<typeof actual.eq>) => {
      m.eqArgs.push(args[1]);
      return actual.eq(...args);
    },
  };
});
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

async function callAt(nowIso: string, employees: unknown[] = [{ id: "emp-1" }]) {
  vi.setSystemTime(new Date(nowIso));
  // salon właściciela, potem 5 zapytań równoległych, potem grafik dnia
  m.queue.push([{ id: SALON }], [], employees, [], [], [], []);
  return GET(new Request(`http://localhost/api/dashboard/stats?salonId=${SALON}`));
}

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"] });
  m.queue.length = 0;
  m.bounds.gte.length = 0;
  m.bounds.lte.length = 0;
  m.eqArgs.length = 0;
  m.getSession.mockResolvedValue({
    user: { id: "owner-a", email: "owner-a@test.pl", name: "owner-a" },
    session: { id: "s-owner-a", userId: "owner-a" },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GET /api/dashboard/stats — granice w kalendarzu salonu", () => {
  it("lato, środek dnia: dziś, 30 dni i miesiąc od północy salonu", async () => {
    const res = await callAt("2026-07-15T10:00:00Z");
    expect(res.status).toBe(200);
    // dziś, miesiąc, 30 dni, nowi klienci
    expect(iso(m.bounds.gte)).toEqual([
      "2026-07-14T22:00:00.000Z",
      "2026-06-30T22:00:00.000Z",
      "2026-06-14T22:00:00.000Z",
      "2026-06-14T22:00:00.000Z",
    ]);
    expect(iso(m.bounds.lte)).toEqual([
      "2026-07-15T21:59:59.999Z",
      "2026-07-31T21:59:59.999Z",
      "2026-07-15T21:59:59.999Z",
    ]);
  });

  it("granica doby: 00:30 w Warszawie (22:30Z) to już nowy dzień i nowy miesiąc", async () => {
    // pt 31.07 22:30Z = sob 01.08 00:30 w Warszawie
    await callAt("2026-07-31T22:30:00Z");
    expect(iso(m.bounds.gte).slice(0, 2)).toEqual([
      "2026-07-31T22:00:00.000Z",
      "2026-07-31T22:00:00.000Z",
    ]);
    expect(iso(m.bounds.lte).slice(0, 2)).toEqual([
      "2026-08-01T21:59:59.999Z",
      "2026-08-31T21:59:59.999Z",
    ]);
    // grafik dnia: sobota (6), a nie piątek procesu
    expect(m.eqArgs).toContain(6);
  });

  it("23:30 w Warszawie (21:30Z) to nadal ten sam dzień salonu", async () => {
    await callAt("2026-07-31T21:30:00Z");
    expect(iso(m.bounds.gte)[0]).toBe("2026-07-30T22:00:00.000Z");
    expect(m.eqArgs).toContain(5);
  });

  it("dzień zmiany czasu 25.10.2026: doba 25 h", async () => {
    await callAt("2026-10-25T12:00:00Z");
    expect(iso(m.bounds.gte)[0]).toBe("2026-10-24T22:00:00.000Z");
    expect(iso(m.bounds.lte)[0]).toBe("2026-10-25T22:59:59.999Z");
    // październik kończy się w CET
    expect(iso(m.bounds.lte)[1]).toBe("2026-10-31T22:59:59.999Z");
  });

  it("dzień zmiany czasu 29.03.2026: doba 23 h", async () => {
    await callAt("2026-03-29T12:00:00Z");
    expect(iso(m.bounds.gte)[0]).toBe("2026-03-28T23:00:00.000Z");
    expect(iso(m.bounds.lte)[0]).toBe("2026-03-29T21:59:59.999Z");
  });

  it("400 bez salonId, 401 bez sesji, 403 cudzy salon", async () => {
    expect((await GET(new Request("http://localhost/api/dashboard/stats"))).status).toBe(400);

    m.getSession.mockResolvedValueOnce(null);
    expect((await GET(new Request(`http://localhost/api/dashboard/stats?salonId=${SALON}`))).status).toBe(401);

    m.queue.push([]);
    expect((await GET(new Request(`http://localhost/api/dashboard/stats?salonId=${SALON}`))).status).toBe(403);
  });
});
