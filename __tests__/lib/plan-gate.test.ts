// @vitest-environment node
/**
 * Bramka planu salonu po stronie serwera (`src/lib/server/plan-gate.ts`):
 * zakres z jednego odczytu subskrypcji, odmowy 403 `PLAN_UPGRADE_REQUIRED`
 * i `EMPLOYEE_LIMIT_REACHED`, liczenie osób przyjmujących klientów pod
 * blokadą salonu. Przełącznik `PLAN_TIERS_ENFORCED` podmienia atrapa modułu
 * (stan po wdrożeniu i dzisiejszy).
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { flags, mockReadAccess } = vi.hoisted(() => ({
  flags: { enforced: true },
  mockReadAccess: vi.fn(),
}));

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return flags.enforced;
    },
  };
});

vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: (...args: unknown[]) => mockReadAccess(...args),
  requireWritableSalon: vi.fn(),
  isOnlineBookingOpen: vi.fn(),
  salonFullAccessEndedAt: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { logger } from "@/lib/logger";
import { EMPLOYEE_LIMIT_REACHED_MESSAGE, PLAN_FEATURE_KEYS, PLAN_FEATURE_PRO_ONLY_MESSAGE } from "@/lib/plan-access";
import { salonReadOnlyMessage } from "@/lib/salon-read-only";
import {
  EMPLOYEE_SLOT_LOCK_NAMESPACE,
  countBookableStaff,
  getSalonPlanAccess,
  getSalonPlanScope,
  planFeatureRefusal,
  requireEmployeeSlot,
  requirePlanFeature,
  requireWritablePlanFeature,
  salonHasPlanFeature,
} from "@/lib/server/plan-gate";
import type { DbTx } from "@/lib/server/repository";
import { SUBSCRIPTION_LOCK_NAMESPACE } from "@/lib/subscription-lock-namespace";
import type { SalonAccess } from "@/lib/subscription-predicates";
import type { SQL } from "drizzle-orm";

const SALON = "salon-1";
const dialect = new PgDialect();

const UNTIL = new Date("2027-01-01T00:00:00.000Z");
const ACCESS: Record<string, SalonAccess> = {
  trialBasic: { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL },
  activeBasic: { state: "active", mode: "full", planSlug: "basic", until: UNTIL },
  activePro: { state: "active", mode: "full", planSlug: "pro", until: UNTIL },
  pastDueGracePro: { state: "past_due", mode: "full", planSlug: "pro", until: UNTIL },
  canceledBeforeEndBasic: { state: "canceled", mode: "full", planSlug: "basic", until: UNTIL },
  activeUnknown: { state: "active", mode: "full", planSlug: "gold", until: UNTIL },
  expired: { state: "expired", mode: "read_only", planSlug: null, until: null },
  unavailable: { state: "unavailable", mode: "read_only", planSlug: null, until: null },
};

/** Atrapa transakcji: `execute` (blokada) i `select … from … where` (liczba osób). */
function fakeTx(staff: number | Error) {
  const calls: string[] = [];
  const where: { sql: string; params: unknown[] }[] = [];
  const executed: { sql: string; params: unknown[] }[] = [];
  const tx = {
    execute: vi.fn(async (q: SQL) => {
      calls.push("execute");
      executed.push(dialect.sqlToQuery(q));
      return [];
    }),
    select: vi.fn(() => {
      calls.push("select");
      const builder = {
        from: () => builder,
        where: (cond: SQL) => {
          where.push(dialect.sqlToQuery(cond));
          return staff instanceof Error ? Promise.reject(staff) : Promise.resolve([{ value: staff }]);
        },
      };
      return builder;
    }),
  };
  return { tx: tx as unknown as DbTx, calls, where, executed };
}

beforeEach(() => {
  flags.enforced = true;
  mockReadAccess.mockReset();
  vi.mocked(logger.error).mockClear();
  vi.mocked(logger.info).mockClear();
});

describe("getSalonPlanAccess / getSalonPlanScope", () => {
  it.each([
    ["trialBasic", "pro"],
    ["activeBasic", "basic"],
    ["activePro", "pro"],
    ["pastDueGracePro", "pro"],
    ["canceledBeforeEndBasic", "basic"],
    ["activeUnknown", "basic"],
    ["expired", "basic"],
    ["unavailable", "basic"],
  ])("przełącznik włączony: %s → %s", async (key, scope) => {
    mockReadAccess.mockResolvedValue(ACCESS[key]);
    expect(await getSalonPlanScope(SALON)).toBe(scope);
    expect(mockReadAccess).toHaveBeenCalledWith(SALON);
  });

  it.each([
    ["trialBasic", "pro"],
    ["activeBasic", "pro"],
    ["activeUnknown", "pro"],
    ["expired", "pro"],
    ["unavailable", "pro"],
  ])("przełącznik wyłączony: %s → %s", async (key, scope) => {
    flags.enforced = false;
    mockReadAccess.mockResolvedValue(ACCESS[key]);
    expect(await getSalonPlanScope(SALON)).toBe(scope);
  });

  it("jeden odczyt subskrypcji zwraca dostęp i zakres", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.activePro);
    expect(await getSalonPlanAccess(SALON)).toEqual({ access: ACCESS.activePro, scope: "pro" });
    expect(mockReadAccess).toHaveBeenCalledTimes(1);
  });

  it("wyjątek przy odczycie, przełącznik włączony → basic i stan unavailable, bez wyjątku (fail-closed)", async () => {
    mockReadAccess.mockRejectedValue(new Error("db down"));
    const result = await getSalonPlanAccess(SALON);
    expect(result.scope).toBe("basic");
    expect(result.access).toMatchObject({ state: "unavailable", mode: "read_only" });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("wyjątek przy odczycie, przełącznik wyłączony → pro (zachowanie sprzed planów), stan unavailable zamyka zapis", async () => {
    flags.enforced = false;
    mockReadAccess.mockRejectedValue(new Error("db down"));
    const result = await getSalonPlanAccess(SALON);
    expect(result.scope).toBe("pro");
    expect(result.access).toMatchObject({ state: "unavailable", mode: "read_only" });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe("planFeatureRefusal / requirePlanFeature", () => {
  it.each(PLAN_FEATURE_KEYS)("Pro przepuszcza %s", (feature) => {
    expect(planFeatureRefusal("pro", feature)).toBeNull();
  });

  it.each(PLAN_FEATURE_KEYS)("Basic: 403 PLAN_UPGRADE_REQUIRED dla %s", async (feature) => {
    const res = planFeatureRefusal("basic", feature)!;
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      success: false,
      code: "PLAN_UPGRADE_REQUIRED",
      feature,
      error: PLAN_FEATURE_PRO_ONLY_MESSAGE,
    });
  });

  it("salon Basic → 403 z nazwą funkcji i wpisem w logu", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.activeBasic);
    const res = await requirePlanFeature(SALON, "inventory");
    expect(res?.status).toBe(403);
    expect((await res!.json()).feature).toBe("inventory");
    expect(logger.info).toHaveBeenCalledWith("Salon request refused: plan feature", {
      salonId: SALON,
      feature: "inventory",
      state: "active",
    });
  });

  it.each(["trialBasic", "activePro", "pastDueGracePro"])("%s → null (dostęp)", async (key) => {
    mockReadAccess.mockResolvedValue(ACCESS[key]);
    expect(await requirePlanFeature(SALON, "reportsAdvanced")).toBeNull();
  });

  it("przełącznik włączony: tryb tylko do odczytu → 403 PLAN_UPGRADE_REQUIRED przy odczycie funkcji Pro", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.expired);
    const res = await requirePlanFeature(SALON, "promotions");
    expect(res?.status).toBe(403);
    expect((await res!.json()).code).toBe("PLAN_UPGRADE_REQUIRED");
  });

  it.each(["expired", "unavailable"])("przełącznik wyłączony: %s → null przy odczycie (dzisiejsze zachowanie)", async (key) => {
    flags.enforced = false;
    mockReadAccess.mockResolvedValue(ACCESS[key]);
    expect(await requirePlanFeature(SALON, "promotions")).toBeNull();
  });

  it("przełącznik włączony: błąd odczytu → 403 (fail-closed)", async () => {
    mockReadAccess.mockRejectedValue(new Error("db down"));
    expect((await requirePlanFeature(SALON, "promotions"))?.status).toBe(403);
  });

  it("przełącznik wyłączony: salon Basic z pełnym dostępem przechodzi (dzisiejsze zachowanie)", async () => {
    flags.enforced = false;
    mockReadAccess.mockResolvedValue(ACCESS.activeBasic);
    expect(await requirePlanFeature(SALON, "inventory")).toBeNull();
  });
});

describe("salonHasPlanFeature — publiczne trasy z neutralną odpowiedzią", () => {
  it("salon Basic → false, bez wpisu w logu (anonimowe żądania nie zapychają logu)", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.activeBasic);
    expect(await salonHasPlanFeature(SALON, "promotions")).toBe(false);
    expect(mockReadAccess).toHaveBeenCalledWith(SALON);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it.each(["trialBasic", "activePro", "pastDueGracePro"])("%s → true", async (key) => {
    mockReadAccess.mockResolvedValue(ACCESS[key]);
    expect(await salonHasPlanFeature(SALON, "promotions")).toBe(true);
  });

  it("przełącznik włączony: błąd odczytu → false (fail-closed)", async () => {
    mockReadAccess.mockRejectedValue(new Error("db down"));
    expect(await salonHasPlanFeature(SALON, "promotions")).toBe(false);
  });

  it("przełącznik wyłączony: salon Basic → true (dzisiejsze zachowanie)", async () => {
    flags.enforced = false;
    mockReadAccess.mockResolvedValue(ACCESS.activeBasic);
    expect(await salonHasPlanFeature(SALON, "promotions")).toBe(true);
  });
});

describe("requireWritablePlanFeature — jeden odczyt, tryb tylko do odczytu pierwszy", () => {
  it("tylko do odczytu → 403 SALON_READ_ONLY z komunikatem personelu", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.expired);
    const res = await requireWritablePlanFeature(SALON, "inventory");
    expect(res?.status).toBe(403);
    expect(await res!.json()).toEqual({
      success: false,
      code: "SALON_READ_ONLY",
      error: salonReadOnlyMessage("expired", "staff"),
    });
    expect(mockReadAccess).toHaveBeenCalledTimes(1);
  });

  it.each(["expired", "unavailable"])("przełącznik wyłączony: %s → nadal 403 SALON_READ_ONLY", async (key) => {
    flags.enforced = false;
    mockReadAccess.mockResolvedValue(ACCESS[key]);
    const res = await requireWritablePlanFeature(SALON, "inventory");
    expect(res?.status).toBe(403);
    expect((await res!.json()).code).toBe("SALON_READ_ONLY");
  });

  it("przełącznik wyłączony: wyjątek przy odczycie → nadal 403 SALON_READ_ONLY", async () => {
    flags.enforced = false;
    mockReadAccess.mockRejectedValue(new Error("db down"));
    const res = await requireWritablePlanFeature(SALON, "inventory");
    expect(res?.status).toBe(403);
    expect((await res!.json()).code).toBe("SALON_READ_ONLY");
  });

  it("odbiorca public dostaje neutralny komunikat", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.unavailable);
    const res = await requireWritablePlanFeature(SALON, "promotions", "public");
    expect((await res!.json()).error).toBe(salonReadOnlyMessage("unavailable", "public"));
  });

  it("pełny dostęp na Basic → 403 PLAN_UPGRADE_REQUIRED", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.activeBasic);
    const res = await requireWritablePlanFeature(SALON, "promotions");
    expect(res?.status).toBe(403);
    expect((await res!.json()).code).toBe("PLAN_UPGRADE_REQUIRED");
    expect(mockReadAccess).toHaveBeenCalledTimes(1);
  });

  it("pełny dostęp na Pro i w okresie próbnym → null", async () => {
    mockReadAccess.mockResolvedValue(ACCESS.activePro);
    expect(await requireWritablePlanFeature(SALON, "promotions")).toBeNull();
    mockReadAccess.mockResolvedValue(ACCESS.trialBasic);
    expect(await requireWritablePlanFeature(SALON, "promotions")).toBeNull();
  });
});

describe("countBookableStaff", () => {
  it("liczy aktywne osoby salonu z rolą przyjmującą (bez recepcji)", async () => {
    const { tx, where } = fakeTx(3);
    expect(await countBookableStaff(tx, SALON)).toBe(3);
    expect(where).toHaveLength(1);
    const q = where[0]!;
    expect(q.sql).toContain('"employees"."salon_id" = $1');
    expect(q.sql).toContain('"employees"."is_active" = $2');
    expect(q.sql).toContain('"employees"."role" not in ($3, $4)');
    expect(q.params).toEqual([SALON, true, "receptionist", "reception"]);
  });

  it("liczba jako napis (count z Postgresa) → liczba", async () => {
    const { tx } = fakeTx("2" as unknown as number);
    expect(await countBookableStaff(tx, SALON)).toBe(2);
  });

  it("błąd zapytania przechodzi do wołającego (transakcja się wycofa)", async () => {
    const { tx } = fakeTx(new Error("boom"));
    await expect(countBookableStaff(tx, SALON)).rejects.toThrow("boom");
  });
});

describe("requireEmployeeSlot", () => {
  it("Pro: bez limitu, bez blokady i bez liczenia", async () => {
    const { tx, calls } = fakeTx(10);
    expect(await requireEmployeeSlot(tx, SALON, "pro")).toBeNull();
    expect(calls).toEqual([]);
  });

  it.each([0, 1])("Basic z %i osobami → null; blokada salonu przed liczeniem", async (staff) => {
    const { tx, calls, executed } = fakeTx(staff);
    expect(await requireEmployeeSlot(tx, SALON, "basic")).toBeNull();
    expect(calls).toEqual(["execute", "select"]);
    expect(executed[0]).toMatchObject({
      sql: `select pg_advisory_xact_lock(${EMPLOYEE_SLOT_LOCK_NAMESPACE}, hashtext($1))`,
      params: [SALON],
    });
  });

  it.each([2, 3])("Basic z %i osobami → 403 EMPLOYEE_LIMIT_REACHED", async (staff) => {
    const { tx } = fakeTx(staff);
    const res = await requireEmployeeSlot(tx, SALON, "basic");
    expect(res?.status).toBe(403);
    expect(await res!.json()).toEqual({
      success: false,
      code: "EMPLOYEE_LIMIT_REACHED",
      limit: 2,
      error: EMPLOYEE_LIMIT_REACHED_MESSAGE,
    });
  });

  it("przestrzeń blokady inna niż subskrypcji, rezerwacji BLIK i bonów", () => {
    const taken = [...Object.values(SUBSCRIPTION_LOCK_NAMESPACE), 730_201, 730_301, 730_302];
    expect(taken).not.toContain(EMPLOYEE_SLOT_LOCK_NAMESPACE);
  });
});
