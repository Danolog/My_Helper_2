/**
 * Cron kolejki usunięć u dostawcy SMS i retencji 12 miesięcy (/api/cron/sms-deletions).
 *
 * Strażniki trasy:
 * - sekret crona: brak/zły → 401, brak skonfigurowanego → 500; wyjścia niewołane;
 * - kolejność: retencja, potem liczby (liczby obejmują wiersze retencji);
 * - zaległość > 31 dni i prośba bez potwierdzenia > 30 dni → logger.error ze stałymi
 *   komunikatami (filtr alertu w monitoring.sh), odpowiedź 200;
 * - brak zaległości → bez logu błędu;
 * - błąd retencji albo odczytu → osobny stały komunikat, 500; błąd retencji nie
 *   zatrzymuje odczytu liczb;
 * - log i odpowiedź bez identyfikatorów (same liczby);
 * - GET zachowuje się jak POST.
 * Zapytania: __tests__/lib/system-sms-retention.test.ts; dane: __tests__/pg/sms-retention.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const { retain, stats, logger, order } = vi.hoisted(() => ({
  retain: vi.fn(),
  stats: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  order: [] as string[],
}));
vi.mock("@/lib/logger", () => ({ logger }));
vi.mock("@/lib/server/system", () => ({
  retainSmsNotifications: (...a: unknown[]) => {
    order.push("retain");
    return retain(...a);
  },
  readSmsProviderDeletionStats: (...a: unknown[]) => {
    order.push("stats");
    return stats(...a);
  },
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { GET, POST } from "@/app/api/cron/sms-deletions/route";
import {
  SMS_DELETION_REQUESTS_UNCONFIRMED_LOG,
  SMS_DELETIONS_CHECK_FAILED_LOG,
  SMS_DELETIONS_OVERDUE_DAYS,
  SMS_DELETIONS_OVERDUE_LOG,
  SMS_RETENTION_FAILED_LOG,
} from "@/lib/server/retention/sms-provider-deletions";

const URL_ = "http://localhost/api/cron/sms-deletions";
const SECRET = "test-cron-secret";
const SALON = "33333333-3333-4333-8333-333333333333";

function cronRequest(method: "GET" | "POST" = "POST", secret: string | null = SECRET) {
  return createMockRequest(URL_, { method, headers: secret ? { authorization: `Bearer ${secret}` } : {} });
}

const EMPTY = { pending: 0, pendingWithoutId: 0, oldestPendingDays: 0, overdue: 0, unconfirmed: 0 };
const RETAINED = { deleted: 3, queued: 2, complete: true };

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  process.env.CRON_SECRET = SECRET;
  retain.mockResolvedValue(RETAINED);
  stats.mockResolvedValue(EMPTY);
});

describe("/api/cron/sms-deletions: bramki", () => {
  it.each([
    ["brak nagłówka", null],
    ["zły sekret", "wrong"],
  ])("%s → 401, wyjścia niewołane", async (_l, secret) => {
    const { status } = await parseResponse(await POST(cronRequest("POST", secret)));
    expect(status).toBe(401);
    expect(order).toEqual([]);
  });

  it("CRON_SECRET nieustawiony → 500, wyjścia niewołane", async () => {
    process.env.CRON_SECRET = "";
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(order).toEqual([]);
  });
});

describe("/api/cron/sms-deletions: przebieg", () => {
  it("retencja przed liczbami; bez zaległości → 200 bez logu błędu", async () => {
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(order).toEqual(["retain", "stats"]);
    expect(body).toEqual({ success: true, data: { retention: RETAINED, stats: EMPTY } });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("najstarszy bez prośby > 31 dni → stały komunikat zaległości z liczbami, 200", async () => {
    stats.mockResolvedValue({ ...EMPTY, pending: 5, overdue: 2, oldestPendingDays: 40 });
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(SMS_DELETIONS_OVERDUE_LOG, {
      overdue: 2,
      oldestPendingDays: 40,
      thresholdDays: 31,
    });
    expect(SMS_DELETIONS_OVERDUE_LOG).toBe("SMS provider deletions overdue");
    expect(SMS_DELETIONS_OVERDUE_DAYS).toBe(31);
  });

  it("prośba bez potwierdzenia > 30 dni → stały komunikat, 200", async () => {
    stats.mockResolvedValue({ ...EMPTY, unconfirmed: 4 });
    const { status } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(200);
    expect(logger.error).toHaveBeenCalledWith(SMS_DELETION_REQUESTS_UNCONFIRMED_LOG, { unconfirmed: 4, thresholdDays: 30 });
    expect(SMS_DELETION_REQUESTS_UNCONFIRMED_LOG).toBe("SMS provider deletion requests unconfirmed");
  });

  it("błąd retencji → stały komunikat, liczby i tak odczytane, 500", async () => {
    retain.mockRejectedValue(new Error(`db down ${SALON}`));
    stats.mockResolvedValue({ ...EMPTY, overdue: 1, oldestPendingDays: 32 });
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(order).toEqual(["retain", "stats"]);
    expect(body).toMatchObject({ success: false, error: "sms_retention_failed" });
    expect(logger.error).toHaveBeenCalledWith(SMS_RETENTION_FAILED_LOG, expect.anything());
    expect(logger.error).toHaveBeenCalledWith(SMS_DELETIONS_OVERDUE_LOG, expect.anything());
    expect(JSON.stringify(body)).not.toContain(SALON);
  });

  it("błąd odczytu liczb → stały komunikat, 500", async () => {
    stats.mockRejectedValue(new Error("boom"));
    const { status, body } = await parseResponse(await POST(cronRequest()));
    expect(status).toBe(500);
    expect(body).toMatchObject({ success: false, error: "sms_deletions_check_failed", retention: RETAINED });
    expect(logger.error).toHaveBeenCalledWith(SMS_DELETIONS_CHECK_FAILED_LOG, expect.anything());
  });

  it("GET zachowuje się jak POST", async () => {
    const { status } = await parseResponse(await GET(cronRequest("GET")));
    expect(status).toBe(200);
    expect(order).toEqual(["retain", "stats"]);
  });

  it("log informacyjny: same liczby", async () => {
    stats.mockResolvedValue({ ...EMPTY, pending: 2 });
    await POST(cronRequest());
    expect(logger.info).toHaveBeenCalledWith("SMS provider deletions checked", { ...EMPTY, pending: 2 });
    for (const [, meta] of vi.mocked(logger.info).mock.calls) {
      for (const v of Object.values((meta ?? {}) as Record<string, unknown>)) expect(typeof v).toBe("number");
    }
  });
});
