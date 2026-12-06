// @vitest-environment node
/**
 * `retainSmsNotifications` i `readSmsProviderDeletionStats` (system/sms-retention.ts) bez bazy:
 * prawdziwy budowniczy drizzle `pg-proxy` zapisuje renderowany SQL.
 * - partia: lock_timeout, wybór SMS-ów starszych niż 12 miesięcy (warunek bazy, FOR UPDATE
 *   SKIP LOCKED, limit), kolejka per salon (`retention_12m`, jawny salon, te same id),
 *   dopiero potem DELETE tych samych id;
 * - pusta partia: bez kolejki i bez DELETE;
 * - partie do wyczerpania i limit przebiegu (`complete: false`);
 * - liczby: progi 31 i 30 dni w SQL, wynik liczbowy, log bez identyfikatorów.
 * Zachowanie na danych: __tests__/pg/sms-retention.pg.test.ts.
 */
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, logger } = vi.hoisted(() => ({
  state: {
    captured: [] as Array<{ sql: string; params: unknown[] }>,
    /** Kolejne partie: wiersze [id, salon_id] wyboru. */
    batches: [] as Array<Array<[string, string]>>,
    statsRow: [] as unknown[],
  },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/logger", () => ({ logger }));
vi.mock("@/lib/server/system/db-system", () => {
  let current: Array<[string, string]> = [];
  const db = drizzle(async (query: string, params: unknown[]) => {
    state.captured.push({ sql: query, params });
    if (/^select "id", "salon_id" from "notifications"/.test(query)) {
      current = state.batches.shift() ?? [];
      return { rows: current };
    }
    if (query.startsWith("INSERT INTO public.sms_provider_deletions")) {
      const ids = new Set(params.slice(1).map(String));
      return { rows: current.filter(([id]) => ids.has(id)).map(([id]) => [id]) };
    }
    if (query.startsWith('delete from "notifications"')) return { rows: current.map(([id]) => [id]) };
    if (query.startsWith("select count(*)")) return { rows: [state.statsRow] };
    return { rows: [] };
  });
  return { dbSystem: Object.assign(db, { transaction: (fn: (tx: unknown) => unknown) => fn(db) }) };
});

import { readSmsProviderDeletionStats, retainSmsNotifications } from "@/lib/server/system/sms-retention";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  state.captured = [];
  state.batches = [];
  state.statsRow = [];
});

const statements = () => state.captured.map((q) => q.sql);

describe("retainSmsNotifications — partia", () => {
  it("kolejka per salon przed DELETE tych samych id, w jednej transakcji, warunek wieku po stronie bazy", async () => {
    state.batches = [[["n-1", S1], ["n-2", S2], ["n-3", S1]]];

    const result = await retainSmsNotifications();

    expect(result).toEqual({ deleted: 3, queued: 3, complete: true });
    const s = statements();
    expect(s[0]).toBe("set local lock_timeout = '5s'");
    expect(s[1]).toMatch(/^select "id", "salon_id" from "notifications" where \("notifications"\."type" = \$1 and "notifications"\."created_at" < \(now\(\) AT TIME ZONE 'UTC'\) - interval '12 months'\) order by "notifications"\."created_at", "notifications"\."id" limit \$2 for update skip locked$/);
    expect(state.captured[1]!.params).toEqual(["sms", 500]);

    const inserts = state.captured.filter((q) => q.sql.startsWith("INSERT INTO public.sms_provider_deletions"));
    expect(inserts).toHaveLength(2);
    for (const q of inserts) {
      expect(q.sql).toContain("'retention_12m'");
      expect(q.sql).toContain("AND n.salon_id = $1");
      expect(q.sql).toContain("AND n.created_at < (now() AT TIME ZONE 'UTC') - interval '12 months'");
      expect(q.sql).toContain("ON CONFLICT (notification_id) DO NOTHING");
    }
    expect(inserts.map((q) => q.params)).toEqual([
      [S1, "n-1", "n-3"],
      [S2, "n-2"],
    ]);

    const del = s.findIndex((x) => x.startsWith('delete from "notifications"'));
    const lastInsert = s.lastIndexOf(inserts[1]!.sql);
    expect(del).toBeGreaterThan(lastInsert);
    expect(s[del]).toContain('"notifications"."type" = $');
    expect(state.captured[del]!.params).toEqual(["n-1", "n-2", "n-3", "sms"]);
  });

  it("pusta partia: bez kolejki i bez DELETE, zera", async () => {
    await expect(retainSmsNotifications()).resolves.toEqual({ deleted: 0, queued: 0, complete: true });
    expect(statements().some((x) => x.includes("sms_provider_deletions"))).toBe(false);
    expect(statements().some((x) => x.startsWith("delete"))).toBe(false);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("pełne partie powtarzane do niepełnej; limit przebiegu → complete: false", async () => {
    const full = (k: number) => Array.from({ length: 500 }, (_, i) => [`n-${k}-${i}`, S1] as [string, string]);
    state.batches = [full(1), full(2), [["n-x", S1]]];
    await expect(retainSmsNotifications()).resolves.toEqual({ deleted: 1001, queued: 1001, complete: true });

    state.batches = Array.from({ length: 25 }, (_, k) => full(k));
    const capped = await retainSmsNotifications();
    expect(capped).toEqual({ deleted: 10_000, queued: 10_000, complete: false });
    expect(state.batches).toHaveLength(5);
  });

  it("log: same liczby, bez identyfikatorów wiadomości i salonów", async () => {
    state.batches = [[["n-1", S1]]];
    await retainSmsNotifications();
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).toContain('"deleted":1');
    expect(logged).not.toContain("n-1");
    expect(logged).not.toContain(S1);
  });
});

describe("readSmsProviderDeletionStats", () => {
  it("progi 31 i 30 dni w SQL, wynik liczbowy", async () => {
    state.statsRow = [4, 1, 33, 2, 1];
    await expect(readSmsProviderDeletionStats()).resolves.toEqual({
      pending: 4,
      pendingWithoutId: 1,
      oldestPendingDays: 33,
      overdue: 2,
      unconfirmed: 1,
    });
    const q = statements().find((x) => x.startsWith("select count(*)"))!;
    expect(q).toContain("interval '31 days'");
    expect(q).toContain("interval '30 days'");
    expect(q).toContain('from "sms_provider_deletions"');
    expect(q).not.toMatch(/provider_message_id"?\s*,|select "provider_message_id"/);
  });

  it("pusta kolejka (null z agregatu) → zera", async () => {
    state.statsRow = [0, 0, 0, 0, 0];
    await expect(readSmsProviderDeletionStats()).resolves.toEqual({
      pending: 0,
      pendingWithoutId: 0,
      oldestPendingDays: 0,
      overdue: 0,
      unconfirmed: 0,
    });
  });
});
