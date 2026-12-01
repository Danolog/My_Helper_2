/**
 * GET /api/payments — granice dni filtrów dateFrom/dateTo w kalendarzu salonu.
 *
 * Serwer (Cloud Run) działa w UTC. Dawniej koniec zakresu to `new Date(dateTo)`
 * + 1 dzień zegarem procesu: północ UTC dnia następnego, czyli 01:00/02:00 w
 * Warszawie — lista łapała płatności z nocy dnia następnego, a gubiła te
 * z 00:00–02:00 pierwszego dnia zakresu. Teraz zakres to pełne doby salonu
 * (Europe/Warsaw), także w dni zmiany czasu.
 */
import { NextRequest, NextResponse } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/api/payments/route";
import { logger } from "@/lib/logger";
import type { SQL } from "drizzle-orm";

const { queue, log, mockForSalon, mockRequireSalonStaff } = vi.hoisted(() => ({
  // Wyniki kolejnych zapytań `tx.select()` (FIFO).
  queue: [] as unknown[][],
  // Wyrenderowane warunki `where` kolejnych zapytań.
  log: { where: [] as { sql: string; params: unknown[] }[] },
  mockForSalon: vi.fn(),
  mockRequireSalonStaff: vi.fn(),
}));

vi.mock("@/lib/server/repository", () => ({
  forSalon: (...args: unknown[]) => mockForSalon(...args),
}));

vi.mock("@/lib/salon-context", () => ({
  requireSalonStaff: (...args: unknown[]) => mockRequireSalonStaff(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const dialect = new PgDialect();

function chain() {
  const builder: Record<string, unknown> = {};
  for (const method of ["from", "leftJoin", "orderBy"]) builder[method] = () => builder;
  builder.where = (cond: SQL) => {
    const q = dialect.sqlToQuery(cond);
    log.where.push({ sql: q.sql, params: q.params });
    return builder;
  };
  builder.then = (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(queue.shift() ?? []).then(resolve, reject);
  return builder;
}

const tx = { select: vi.fn(() => chain()) };

const SALON = "salon-1";

function get(query = "") {
  return GET(new NextRequest(`http://localhost/api/payments${query}`));
}

/** Parametry dat (ISO) z warunku zapytania, w kolejności: od, do. */
function dateParams(index: number): string[] {
  return log.where[index]!.params.filter(
    (p): p is string => typeof p === "string" && /^\d{4}-\d{2}-\d{2}T/.test(p)
  );
}

beforeEach(() => {
  queue.length = 0;
  log.where.length = 0;
  tx.select.mockClear();
  vi.mocked(logger.error).mockClear();
  mockForSalon.mockReset().mockImplementation((salonId: string) => ({
    salonId,
    raw: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  }));
  mockRequireSalonStaff.mockReset().mockResolvedValue({ ctx: { salonId: SALON } });
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/payments — zakres dat w kalendarzu salonu (proces w UTC)", () => {
  it("200: zadatki i abonament filtrowane od północy salonu do końca dnia salonu", async () => {
    const res = await get("?dateFrom=2026-11-01&dateTo=2026-11-10");

    expect(res.status).toBe(200);
    expect(log.where).toHaveLength(2);
    expect(log.where[0]!.sql).toContain('"deposit_payments"."created_at" >= $');
    expect(log.where[0]!.sql).toContain('"deposit_payments"."created_at" <= $');
    expect(log.where[1]!.sql).toContain('"subscription_payments"."created_at" >= $');
    expect(log.where[1]!.sql).toContain('"subscription_payments"."created_at" <= $');
    // 01.11 00:00 Warszawa (CET) = 31.10 23:00 UTC; 10.11 23:59:59.999 = 22:59:59.999 UTC.
    const expected = ["2026-10-31T23:00:00.000Z", "2026-11-10T22:59:59.999Z"];
    expect(dateParams(0)).toEqual(expected);
    expect(dateParams(1)).toEqual(expected);
  });

  it("granica doby: 23:30 w Warszawie w zakresie, 00:30 następnego dnia poza nim", async () => {
    await get("?type=deposit&dateTo=2026-11-10");

    const end = Date.parse(dateParams(0)[0]!);
    expect(Date.parse("2026-11-10T22:30:00.000Z")).toBeLessThanOrEqual(end);
    // 11.11 00:30 Warszawa = 10.11 23:30 UTC — stary kod (dateTo + 1 dzień w UTC) by ją wziął.
    expect(Date.parse("2026-11-10T23:30:00.000Z")).toBeGreaterThan(end);
  });

  it("pierwszy dzień zakresu: 00:30 w Warszawie (23:30 UTC dnia poprzedniego) już się liczy", async () => {
    await get("?type=subscription&dateFrom=2026-11-01");

    const start = Date.parse(dateParams(0)[0]!);
    expect(Date.parse("2026-10-31T23:30:00.000Z")).toBeGreaterThanOrEqual(start);
    expect(Date.parse("2026-10-31T22:30:00.000Z")).toBeLessThan(start);
  });

  it.each([
    ["29.03 (zmiana na czas letni, doba 23 h)", "2026-03-29", ["2026-03-28T23:00:00.000Z", "2026-03-29T21:59:59.999Z"]],
    ["25.10 (zmiana na czas zimowy, doba 25 h)", "2026-10-25", ["2026-10-24T22:00:00.000Z", "2026-10-25T22:59:59.999Z"]],
  ])("dzień zmiany czasu %s: pełna doba salonu", async (_label, day, expected) => {
    await get(`?dateFrom=${day}&dateTo=${day}`);

    expect(dateParams(0)).toEqual(expected);
    expect(dateParams(1)).toEqual(expected);
  });

  it("bez dateFrom/dateTo: brak warunków na created_at", async () => {
    await get();

    expect(log.where).toHaveLength(2);
    expect(log.where[0]!.sql).not.toContain("created_at");
    expect(log.where[1]!.sql).not.toContain("created_at");
  });
});

describe("GET /api/payments — strażnik i błędy", () => {
  it.each([
    [401, "Unauthorized"],
    [403, "Forbidden"],
    [404, "Salon not found"],
  ] as const)("%i ze strażnika salonu: bez odczytu", async (status, error) => {
    mockRequireSalonStaff.mockResolvedValue({
      error: NextResponse.json({ success: false, error }, { status }),
    });

    const res = await get("?dateFrom=2026-11-01&dateTo=2026-11-10");

    expect(res.status).toBe(status);
    expect(mockForSalon).not.toHaveBeenCalled();
  });

  it("500: błąd bazy -> stała treść i wpis w logu", async () => {
    mockForSalon.mockImplementation((salonId: string) => ({
      salonId,
      raw: () => Promise.reject(new Error("db down")),
    }));

    const res = await get("?dateFrom=2026-11-01");

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: "Failed to fetch payments" });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
