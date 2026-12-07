/**
 * Cron wygasania nieopłaconych zamówień bonów (/api/cron/voucher-orders-expiry, PR bony B2).
 *
 * Strażniki trasy:
 * - sekret crona: brak/zły → 401, brak skonfigurowanego → 500; wyjście i przebieg niewołane;
 * - 200 z liczbami przebiegu (bez id i danych kupujących), GET jak POST;
 * - błąd odczytu listy albo przebiegu → 500 ze stałym komunikatem;
 * - co najmniej jeden bon z błędem bazy → 500 z liczbami (reszta przetworzona).
 * Przebieg: __tests__/lib/voucher-expiry.test.ts; baza: __tests__/pg/vouchers-order.pg.test.ts (testy 10–11).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const h = vi.hoisted(() => ({
  findSalons: vi.fn(),
  find: vi.fn(),
  run: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/server/system", () => ({ findSalonsWithExpiredVoucherOrders: h.findSalons, findExpiredVoucherOrders: h.find }));
vi.mock("@/lib/server/voucher-expiry", () => ({ runVoucherOrdersExpiry: h.run }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { GET, POST } from "@/app/api/cron/voucher-orders-expiry/route";

const URL_ = "http://localhost/api/cron/voucher-orders-expiry";
const SECRET = "test-cron-secret";
const SALON = "33333333-3333-4333-8333-333333333333";
const VOUCHER = "44444444-4444-4444-8444-444444444444";
const REFS = [{ salonId: SALON, voucherId: VOUCHER }];
const RESULT = { found: 1, expired: 1, skippedReadOnly: 0, skippedChanged: 0, failed: 0, emailsSent: 1, emailsNotSent: 0 };

function cronRequest(method: "GET" | "POST" = "POST", secret: string | null = SECRET) {
  return createMockRequest(URL_, { method, headers: secret ? { authorization: `Bearer ${secret}` } : {} });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = SECRET;
  h.findSalons.mockResolvedValue([{ salonId: SALON, count: 1 }]);
  h.find.mockResolvedValue(REFS);
  // Przebieg woła źródło jak prawdziwy runVoucherOrdersExpiry (salony → zamówienia).
  h.run.mockImplementation(async (source: { listSalons: () => Promise<{ salonId: string }[]>; listOrders: (ids: string[]) => Promise<unknown> }) => {
    const salons = await source.listSalons();
    await source.listOrders(salons.map((s) => s.salonId));
    return RESULT;
  });
});

describe("/api/cron/voucher-orders-expiry: bramki", () => {
  it.each([
    ["brak nagłówka", null],
    ["zły sekret", "wrong"],
  ])("%s → 401, bez odczytu listy i przebiegu", async (_l, secret) => {
    const { status } = await parseResponse(await POST(cronRequest("POST", secret)));
    expect(status).toBe(401);
    expect(h.findSalons).not.toHaveBeenCalled();
    expect(h.find).not.toHaveBeenCalled();
    expect(h.run).not.toHaveBeenCalled();
  });

  it("CRON_SECRET nieustawiony → 500, bez odczytu listy", async () => {
    process.env.CRON_SECRET = "";
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(h.findSalons).not.toHaveBeenCalled();
    expect(h.run).not.toHaveBeenCalled();
  });
});

describe("/api/cron/voucher-orders-expiry: przebieg", () => {
  it.each(["POST", "GET"] as const)("%s: listy z wyjść systemowych → przebieg, 200 z liczbami bez id", async (method) => {
    const handler = method === "GET" ? GET : POST;
    const { status, body: data } = await parseResponse(await handler(cronRequest(method)));
    expect(status).toBe(200);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.findSalons).toHaveBeenCalledTimes(1);
    // Zamówienia tylko salonów przekazanych przez przebieg, z domyślnym limitem wyjścia.
    expect(h.find).toHaveBeenCalledWith([SALON]);
    expect(data).toEqual({ success: true, ...RESULT });
    expect(JSON.stringify(data)).not.toContain(VOUCHER);
    expect(JSON.stringify(h.logger.info.mock.calls)).not.toContain(VOUCHER);
  });

  it("pusta lista → 200, bez logu przebiegu", async () => {
    h.run.mockResolvedValue({ ...RESULT, found: 0, expired: 0, emailsSent: 0 });
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(h.logger.info).not.toHaveBeenCalled();
  });

  it("pominięte salony tylko do odczytu i nieudane e-maile → nadal 200", async () => {
    h.run.mockResolvedValue({ ...RESULT, expired: 0, skippedReadOnly: 1, emailsSent: 0, emailsNotSent: 2 });
    const { status, body: data } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(data).toMatchObject({ success: true, skippedReadOnly: 1, emailsNotSent: 2 });
  });

  it("same pominięcia (found 0, skippedReadOnly > 0) → log przebiegu z liczbami", async () => {
    h.run.mockResolvedValue({ ...RESULT, found: 0, expired: 0, emailsSent: 0, skippedReadOnly: 3 });
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(h.logger.info).toHaveBeenCalledWith("[Cron] Voucher orders expiry", expect.objectContaining({ skippedReadOnly: 3 }));
  });

  it("bon z błędem bazy → 500 z liczbami", async () => {
    h.run.mockResolvedValue({ ...RESULT, failed: 1 });
    const { status, body: data } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(data).toMatchObject({ success: false, failed: 1, expired: 1 });
  });

  it("błąd odczytu listy → 500 ze stałym komunikatem, bez treści błędu", async () => {
    h.findSalons.mockRejectedValue(new Error("db down kupujaca@example.invalid"));
    const { status, body: data } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(data).toEqual({ success: false, error: "Nie udało się wygasić zamówień bonów" });
    expect(h.find).not.toHaveBeenCalled();
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain("kupujaca@example.invalid");
  });

  it("błąd przebiegu → 500", async () => {
    h.run.mockRejectedValue(new Error("boom"));
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
  });
});
