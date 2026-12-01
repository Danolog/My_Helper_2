/**
 * Urodziny „dziś” (cron /api/notifications/birthday) przy procesie w UTC:
 * dzień z kalendarza salonu (Europe/Warsaw). Między 00:00 a 01:00/02:00
 * w Warszawie dzień procesu to jeszcze wczoraj — wcześniej cron wybierał
 * wtedy urodziny z poprzedniego dnia, a „już wysłane dziś” liczył od północy UTC.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/notifications/birthday/route";
import { createMockRequest } from "./helpers";

const m = vi.hoisted(() => {
  const queue: unknown[][] = [];
  const chain = (): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    for (const step of ["select", "from", "where", "limit", "insert", "values", "returning"]) {
      c[step] = () => c;
    }
    c.then = (resolve: (rows: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(queue.shift() ?? []).then(resolve, reject);
    return c;
  };
  const tx = { select: () => chain(), insert: () => chain() };
  return { queue, tx, likePatterns: [] as string[], sqlParams: [] as unknown[] };
});

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...params: unknown[]) => {
      m.sqlParams.push(...params);
      return actual.sql(strings, ...params);
    },
    actual.sql
  );
  return {
    ...actual,
    sql,
    like: (...args: Parameters<typeof actual.like>) => {
      m.likePatterns.push(String(args[1]));
      return actual.like(...args);
    },
  };
});
vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "clientMarketing" ? false : actual.isModuleFrozen(key),
  };
});
vi.mock("@/lib/auth-middleware", () => ({ requireCronSecret: async () => null }));
vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (tx: typeof m.tx) => unknown) => fn(m.tx) }),
}));
vi.mock("@/lib/subscription", () => ({ isProPlan: async () => false }));

const SALON = "00000000-0000-4000-8000-00000000000a";
const CLIENT = {
  id: "c-1",
  firstName: "Ala",
  lastName: "Nowak",
  phone: "+48500100200",
  email: null,
  birthday: "1990-07-07",
};

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"] });
  m.queue.length = 0;
  m.likePatterns.length = 0;
  m.sqlParams.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("GET /api/notifications/birthday — dziś w kalendarzu salonu", () => {
  it.each([
    // 00:30 07.07 w Warszawie; proces w UTC widzi 06.07
    ["2026-07-06T22:30:00Z", "-07-07", "2026-07-07"],
    // 23:30 07.07 w Warszawie
    ["2026-07-07T21:30:00Z", "-07-07", "2026-07-07"],
    // zima: 00:30 01.01 w Warszawie = 23:30Z 31.12
    ["2026-12-31T23:30:00Z", "-01-01", "2027-01-01"],
  ])("teraz %s → urodziny %s, todayDate %s", async (now, suffix, todayDate) => {
    vi.setSystemTime(new Date(now));
    m.queue.push([{ id: SALON, settingsJson: null }], []);
    const res = await GET(new Request(`http://localhost/api/notifications/birthday?salonId=${SALON}`));
    expect(res.status).toBe(200);
    expect(m.likePatterns).toEqual([`%${suffix}`]);
    const body = (await res.json()) as { data: { todayDate: string } };
    expect(body.data.todayDate).toBe(todayDate);
  });

  it("400 bez salonId i z nieprawidłowym salonId", async () => {
    expect((await GET(new Request("http://localhost/api/notifications/birthday"))).status).toBe(400);
    expect((await GET(new Request("http://localhost/api/notifications/birthday?salonId=x"))).status).toBe(400);
  });
});

describe("POST /api/notifications/birthday — „już wysłane dziś” od północy salonu", () => {
  it.each([
    ["2026-07-06T22:30:00Z", "-07-07", "2026-07-06T22:00:00.000Z"],
    // 25.10.2026 zaczyna się jeszcze w CEST
    ["2026-10-25T12:00:00Z", "-10-25", "2026-10-24T22:00:00.000Z"],
    // 29.03.2026 zaczyna się jeszcze w CET
    ["2026-03-29T12:00:00Z", "-03-29", "2026-03-28T23:00:00.000Z"],
  ])("teraz %s → urodziny %s, próg %s", async (now, suffix, dayStartIso) => {
    vi.setSystemTime(new Date(now));
    // salon, klienci z urodzinami, już wysłane, insert
    m.queue.push([{ name: "Salon A", settingsJson: null }], [CLIENT], [], [{ id: "n-1", clientId: CLIENT.id }]);
    const res = await POST(
      createMockRequest("http://localhost/api/notifications/birthday", {
        method: "POST",
        body: { salonId: SALON },
      })
    );
    expect(res.status).toBe(200);
    expect(m.likePatterns).toEqual([`%${suffix}`]);
    expect(m.sqlParams).toContain(dayStartIso);
  });
});
