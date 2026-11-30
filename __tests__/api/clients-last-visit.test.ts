/**
 * „Ostatnia wizyta” klientki = najpóźniejsza wizyta, która już się odbyła:
 * termin nie później niż teraz, status inny niż anulowana i nieobecność.
 *
 * Wcześniej oba miejsca liczyły MAX(start_time) ze wszystkich wizyt salonu:
 * - lista klientów (`GET /api/clients`, kolumna i filtr „Ostatnia wizyta”)
 *   pokazywała przyszłą albo anulowaną wizytę jako ostatnią;
 * - „tęsknimy” (`/api/notifications/we-miss-you`) nie uznawał za nieaktywną
 *   klientki z umówioną przyszłą wizytą, a klientkę ze świeżo anulowaną albo
 *   nieodbytą wizytą — uznawał za aktywną.
 *
 * Brama salonu to prawdziwy budowniczy zapytań drizzle (`pg-proxy`), który
 * zamiast bazy zapisuje SQL i parametry; test czyta warunek podzapytania
 * wizyt w wyrenderowanym SQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Captured = { sql: string; params: unknown[] };

const h = vi.hoisted(() => ({
  /** UUID v4 — „tęsknimy” odrzuca salonId spoza formatu (400). */
  salonId: "00000000-0000-4000-8000-00000000000a",
  captured: [] as Array<{ sql: string; params: unknown[] }>,
  throwingPool: (name: string) =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return undefined;
          throw new Error(`${name} użyte w trasie salonu (${String(prop)})`);
        },
      }
    ),
}));

vi.mock("@/lib/db", () => ({ db: h.throwingPool("db") }));
vi.mock("@/lib/server/repository", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  const tx = drizzle(async (sql: string, params: unknown[]) => {
    h.captured.push({ sql, params });
    return { rows: [] };
  });
  return {
    forSalon: (salonId: string) => ({
      salonId,
      raw: async (fn: (t: unknown) => unknown) => fn(tx),
    }),
  };
});
vi.mock("@/lib/auth-middleware", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/auth-middleware")>()),
  requireAuth: vi.fn().mockResolvedValue({
    session: { user: { id: "user-1" } },
    user: { id: "user-1" },
  }),
}));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: vi.fn().mockResolvedValue({
    salonId: h.salonId,
    role: "owner",
    employeeId: null,
    userId: "user-1",
  }),
}));
// Moduł „tęsknimy” jest zamrożony (pilnuje tego frozen-routes-guard);
// tu sprawdzamy zapytanie samej trasy.
vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "clientMarketing" ? false : actual.isModuleFrozen(key),
  };
});
// Bramka CRON_SECRET zostaje prawdziwa; moduł sesji bez adaptera.
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { GET as listClients } from "@/app/api/clients/route";
import { GET as weMissYouGet } from "@/app/api/notifications/we-miss-you/route";
import { createMockRequest, parseResponse } from "./helpers";

const SALON = h.salonId;

const SECRET = "test-cron-secret";

/** Warunek WHERE podzapytania ostatniej wizyty (agregacja po kliencie). */
function lastVisitWhere(q: Captured): string {
  const m = /from "appointments" where (.+?) group by "appointments"\."client_id"/.exec(q.sql);
  expect(m, `brak podzapytania ostatniej wizyty w: ${q.sql}`).not.toBeNull();
  return m![1]!;
}

/**
 * Podzapytanie liczy tylko wizyty odbyte: start_time <= chwila zapytania
 * (parametr z przedziału wywołania) i status poza anulowaną/nieobecnością.
 */
function expectPastVisitsOnly(q: Captured, before: Date, after: Date) {
  const where = lastVisitWhere(q);

  const start = /"appointments"\."start_time" <= \$(\d+)/.exec(where);
  expect(start, `brak "start_time" <= teraz w: ${where}`).not.toBeNull();
  const at = new Date(String(q.params[Number(start![1]) - 1])).getTime();
  expect(at).toBeGreaterThanOrEqual(before.getTime());
  expect(at).toBeLessThanOrEqual(after.getTime());

  expect(where, "wykluczenie anulowanych i nieobecności").toContain(
    `"appointments"."status" NOT IN ('cancelled', 'no_show')`
  );

  // Warunek salonu w podzapytaniu zostaje (kontrakt raw()).
  const salon = /"appointments"\."salon_id" = \$(\d+)/.exec(where);
  expect(salon, where).not.toBeNull();
  expect(q.params[Number(salon![1]) - 1]).toBe(SALON);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = SECRET;
  h.captured.length = 0;
});

describe("ostatnia wizyta bez przyszłych, anulowanych i nieodbytych", () => {
  it("GET /api/clients: kolumna lastVisit z wizyt odbytych", async () => {
    const before = new Date();
    const { status } = await parseResponse(
      await listClients(createMockRequest("http://localhost/api/clients"))
    );
    const after = new Date();
    expect(status).toBe(200);
    expect(h.captured).toHaveLength(1);
    expectPastVisitsOnly(h.captured[0]!, before, after);
  });

  it("GET /api/clients z filtrem lastVisitTo: filtr działa na tej samej ostatniej wizycie", async () => {
    const before = new Date();
    const { status } = await parseResponse(
      await listClients(createMockRequest("http://localhost/api/clients?lastVisitTo=2026-01-31"))
    );
    const after = new Date();
    expect(status).toBe(200);
    const q = h.captured[0]!;
    expectPastVisitsOnly(q, before, after);
    expect(q.sql).toMatch(/ where \("clients"\."salon_id" = \$\d+ and "last_visit" <= \$\d+\)/);
  });

  it("GET /api/notifications/we-miss-you: nieaktywność liczona od wizyt odbytych", async () => {
    const before = new Date();
    const { status } = await parseResponse(
      await weMissYouGet(
        createMockRequest(`http://localhost/api/notifications/we-miss-you?salonId=${SALON}`, {
          headers: { authorization: `Bearer ${SECRET}` },
        })
      )
    );
    const after = new Date();
    expect(status).toBe(200);
    const q = h.captured.find((c) => /from "appointments"/.test(c.sql));
    expect(q, "zapytanie nieaktywnych klientów").toBeDefined();
    expectPastVisitsOnly(q!, before, after);
  });
});
