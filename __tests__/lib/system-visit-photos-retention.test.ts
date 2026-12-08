// @vitest-environment node
/**
 * `cleanupExpiredVisitPhotoAudit` (system/visit-photos-retention.ts) bez bazy: prawdziwy
 * budowniczy drizzle `pg-proxy` zapisuje renderowany SQL.
 * - partia: lock_timeout, blokada tabeli, sprawdzenie wyzwalacza `visit_photo_audit_events_guard`
 *   (istnieje i `tgenabled = 'O'`), dopiero potem DELETE z granicą liczoną przez bazę;
 * - wyzwalacz wyłączony albo go brak → brak DELETE, błąd ze stałym kodem i log z tym kodem;
 * - partie do wyczerpania.
 * Zachowanie na danych: __tests__/pg/visit-photo-audit.pg.test.ts.
 */
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, logger } = vi.hoisted(() => ({
  state: {
    captured: [] as Array<{ sql: string; params: unknown[] }>,
    /** Wynik sprawdzenia wyzwalacza: wiersz albo brak wiersza. */
    guardRows: [] as Array<{ guard_on: unknown }>,
    /** Kolejne partie: liczba usuniętych wierszy. */
    batches: [] as number[],
  },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/logger", () => ({ logger }));
vi.mock("@/lib/storage-private", () => ({ deletePrivate: vi.fn() }));
vi.mock("@/lib/server/system/db-system", () => {
  const db = drizzle(async (query: string, params: unknown[]) => {
    state.captured.push({ sql: query, params });
    if (query.includes("pg_catalog.pg_trigger")) return { rows: state.guardRows };
    if (query.startsWith('delete from "visit_photo_audit_events"')) {
      const n = state.batches.shift() ?? 0;
      return { rows: Array.from({ length: n }, (_, i) => [`id-${i}`]) };
    }
    return { rows: [] };
  });
  return { dbSystem: Object.assign(db, { transaction: (fn: (tx: unknown) => unknown) => fn(db) }) };
});

import { cleanupExpiredVisitPhotoAudit } from "@/lib/server/system/visit-photos-retention";

beforeEach(() => {
  vi.clearAllMocks();
  state.captured = [];
  state.guardRows = [{ guard_on: true }];
  state.batches = [];
});

const statements = () => state.captured.map((q) => q.sql);

describe("cleanupExpiredVisitPhotoAudit — kontrola wyzwalacza", () => {
  it("wyzwalacz włączony: blokada i sprawdzenie przed DELETE, granica 365 dni liczona przez bazę", async () => {
    state.batches = [3];
    await expect(cleanupExpiredVisitPhotoAudit()).resolves.toEqual({ deleted: 3, complete: true });
    const s = statements();
    const lock = s.findIndex((q) => q.includes("LOCK TABLE public.visit_photo_audit_events IN ROW EXCLUSIVE MODE"));
    const guard = s.findIndex((q) => q.includes("pg_catalog.pg_trigger"));
    const del = s.findIndex((q) => q.startsWith('delete from "visit_photo_audit_events"'));
    expect(s[0]).toContain("set local lock_timeout");
    expect(lock).toBeGreaterThan(0);
    expect(guard).toBeGreaterThan(lock);
    expect(del).toBeGreaterThan(guard);
    expect(s[guard]).toContain("tgname = 'visit_photo_audit_events_guard'");
    expect(s[guard]).toContain("tgenabled = 'O'");
    expect(s[del]).toContain("now() - make_interval(days =>");
    expect(state.captured[del]!.params).toContain(365);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ["wyzwalacz wyłączony", [{ guard_on: false }]],
    ["brak wyzwalacza (pusty wynik)", []],
    ["nieoczekiwany kształt wyniku", [{ guard_on: "t" }]],
  ])("%s → bez DELETE, błąd VISIT_PHOTO_AUDIT_GUARD_OFF, log ze stałym kodem", async (_name, rows) => {
    state.guardRows = rows;
    state.batches = [5];
    await expect(cleanupExpiredVisitPhotoAudit()).rejects.toMatchObject({ code: "VISIT_PHOTO_AUDIT_GUARD_OFF" });
    expect(statements().some((q) => q.startsWith("delete"))).toBe(false);
    expect(logger.error).toHaveBeenCalledWith("[VisitPhotos] audit retention refused", { code: "VISIT_PHOTO_AUDIT_GUARD_OFF" });
  });

  it("partie do wyczerpania: każda partia sprawdza wyzwalacz w swojej transakcji", async () => {
    state.batches = [1000, 2];
    await expect(cleanupExpiredVisitPhotoAudit()).resolves.toEqual({ deleted: 1002, complete: true });
    expect(statements().filter((q) => q.includes("pg_catalog.pg_trigger"))).toHaveLength(2);
    expect(logger.info).toHaveBeenCalledWith("[VisitPhotos] audit retention", { deleted: 1002 });
  });

  it("wyzwalacz wyłączony między partiami → druga partia odmawia, pierwsza zostaje", async () => {
    state.batches = [1000, 5];
    let calls = 0;
    Object.defineProperty(state, "guardRows", {
      configurable: true,
      get: () => (++calls === 1 ? [{ guard_on: true }] : [{ guard_on: false }]),
      set: () => undefined,
    });
    try {
      await expect(cleanupExpiredVisitPhotoAudit()).rejects.toMatchObject({ code: "VISIT_PHOTO_AUDIT_GUARD_OFF" });
      expect(statements().filter((q) => q.startsWith("delete"))).toHaveLength(1);
    } finally {
      Object.defineProperty(state, "guardRows", { configurable: true, writable: true, value: [{ guard_on: true }] });
    }
  });
});
