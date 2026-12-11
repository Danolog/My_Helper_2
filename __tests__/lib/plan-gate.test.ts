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

const { flags, mockReadAccess, mockReadAccessInTx } = vi.hoisted(() => ({
  flags: { enforced: true },
  mockReadAccess: vi.fn(),
  mockReadAccessInTx: vi.fn(),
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

// Odczyt subskrypcji w transakcji wołającego (to samo połączenie co blokada).
vi.mock("@/lib/server/salon-access-tx", () => ({
  readSalonAccessInTx: (...args: unknown[]) => mockReadAccessInTx(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { logger } from "@/lib/logger";
import {
  EMPLOYEE_LIMIT_REACHED_MESSAGE,
  PLAN_FEATURE_KEYS,
  PLAN_FEATURE_PRO_ONLY_MESSAGE,
  employeeLimitExceededForPlanMessage,
} from "@/lib/plan-access";
import { salonReadOnlyMessage } from "@/lib/salon-read-only";
import {
  EMPLOYEE_SLOT_LOCK_NAMESPACE,
  EMPLOYEE_SLOT_LOCK_TIMEOUT,
  countBookableStaff,
  employeeLimitExceededForPlanResponse,
  employeeSlotBusyResponse,
  planEmployeeLimit,
  getSalonPlanAccess,
  getSalonPlanScope,
  lockEmployeeSlots,
  planFeatureRefusal,
  requireEmployeeSlot,
  requirePlanFeature,
  requireWritablePlanFeature,
  salonHasPlanFeature,
  staffOverPlanLimit,
} from "@/lib/server/plan-gate";
import type { DbTx } from "@/lib/server/repository";
import { SUBSCRIPTION_LOCK_NAMESPACE } from "@/lib/subscription-lock-namespace";
import type { SalonAccess } from "@/lib/subscription-predicates";
import type { SQL } from "drizzle-orm";

const SALON = "salon-1";
const dialect = new PgDialect();

const UNTIL = new Date("2027-01-01T00:00:00.000Z");
const ACCESS: Record<string, SalonAccess> = {
  trialBasic: { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL, pilot: false },
  activeBasic: { state: "active", mode: "full", planSlug: "basic", until: UNTIL, pilot: false },
  activePro: { state: "active", mode: "full", planSlug: "pro", until: UNTIL, pilot: false },
  pastDueGracePro: { state: "past_due", mode: "full", planSlug: "pro", until: UNTIL, pilot: false },
  canceledBeforeEndBasic: { state: "canceled", mode: "full", planSlug: "basic", until: UNTIL, pilot: false },
  activeUnknown: { state: "active", mode: "full", planSlug: "gold", until: UNTIL, pilot: false },
  expired: { state: "expired", mode: "read_only", planSlug: null, until: null, pilot: false },
  unavailable: { state: "unavailable", mode: "read_only", planSlug: null, until: null, pilot: false },
};

/** Atrapa transakcji: `execute` (blokada) i `select … from … where` (liczba osób). */
function fakeTx(staff: number | Error, executeFailure: Error | null = null) {
  const calls: string[] = [];
  const where: { sql: string; params: unknown[] }[] = [];
  const executed: { sql: string; params: unknown[] }[] = [];
  const tx = {
    execute: vi.fn(async (q: SQL) => {
      calls.push("execute");
      executed.push(dialect.sqlToQuery(q));
      if (executeFailure && executed.length === 2) throw executeFailure;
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
  mockReadAccessInTx.mockReset();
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

  it("excludeEmployeeId: liczy pozostałe osoby (bez zmienianej osoby)", async () => {
    const { tx, where } = fakeTx(1);
    expect(await countBookableStaff(tx, SALON, { excludeEmployeeId: "emp-9" })).toBe(1);
    const q = where[0]!;
    expect(q.sql).toContain('"employees"."id" <> $5');
    expect(q.params).toEqual([SALON, true, "receptionist", "reception", "emp-9"]);
  });
});

describe("requireEmployeeSlot", () => {
  /** Odczyt zakresu planu (w transakcji) dopisuje się do kolejności operacji transakcji. */
  function scopeAfter(calls: string[], access: SalonAccess) {
    mockReadAccessInTx.mockImplementation(async () => {
      calls.push("scope");
      return access;
    });
  }

  it("przełącznik wyłączony: bez blokady, bez odczytu zakresu i bez liczenia", async () => {
    flags.enforced = false;
    const { tx, calls } = fakeTx(10);
    expect(await requireEmployeeSlot(tx, SALON)).toBeNull();
    expect(calls).toEqual([]);
    expect(mockReadAccessInTx).not.toHaveBeenCalled();
    expect(mockReadAccess).not.toHaveBeenCalled();
  });

  it.each([
    ["Pro", ACCESS.activePro],
    ["okres próbny", ACCESS.trialBasic],
  ])("%s: blokada salonu, zakres czytany pod nią, bez liczenia", async (_name, access) => {
    const { tx, calls } = fakeTx(10);
    scopeAfter(calls, access!);
    expect(await requireEmployeeSlot(tx, SALON)).toBeNull();
    expect(calls).toEqual(["execute", "execute", "scope"]);
  });

  it.each([0, 1])("Basic z %i osobami → null; limit czekania, blokada salonu, zakres, potem liczenie", async (staff) => {
    const { tx, calls, executed } = fakeTx(staff);
    scopeAfter(calls, ACCESS.activeBasic!);
    expect(await requireEmployeeSlot(tx, SALON)).toBeNull();
    expect(calls).toEqual(["execute", "execute", "scope", "select"]);
    expect(EMPLOYEE_SLOT_LOCK_TIMEOUT).toBe("5s");
    expect(executed[0]).toMatchObject({ sql: "set local lock_timeout = '5s'", params: [] });
    expect(executed[1]).toMatchObject({
      sql: `select pg_advisory_xact_lock(${EMPLOYEE_SLOT_LOCK_NAMESPACE}, hashtext($1))`,
      params: [SALON],
    });
  });

  it("excludeEmployeeId przechodzi do liczenia (reaktywacja i zmiana roli nie liczą zmienianej osoby)", async () => {
    const { tx, where } = fakeTx(1);
    mockReadAccessInTx.mockResolvedValue(ACCESS.activeBasic);
    expect(await requireEmployeeSlot(tx, SALON, { excludeEmployeeId: "emp-9" })).toBeNull();
    expect(where[0]!.params).toEqual([SALON, true, "receptionist", "reception", "emp-9"]);
  });

  it("zakres czytany w transakcji wołającego: to samo połączenie, bez drugiego połączenia z puli", async () => {
    const { tx } = fakeTx(0);
    mockReadAccessInTx.mockResolvedValue(ACCESS.activePro);
    expect(await requireEmployeeSlot(tx, SALON)).toBeNull();
    expect(mockReadAccessInTx).toHaveBeenCalledTimes(1);
    expect(mockReadAccessInTx).toHaveBeenCalledWith(tx, SALON);
    // `readSalonWriteAccess` bierze własne połączenie z puli — pod blokadą nie wolno.
    expect(mockReadAccess).not.toHaveBeenCalled();
  });

  it("błąd odczytu zakresu pod blokadą (`unavailable`) → limit Basic (fail-closed)", async () => {
    const { tx } = fakeTx(2);
    mockReadAccessInTx.mockResolvedValue(ACCESS.unavailable);
    const res = await requireEmployeeSlot(tx, SALON);
    expect(res?.status).toBe(403);
  });

  it("wyjątek odczytu zakresu pod blokadą → limit Basic (fail-closed)", async () => {
    const { tx } = fakeTx(2);
    mockReadAccessInTx.mockRejectedValue(new Error("db down"));
    const res = await requireEmployeeSlot(tx, SALON);
    expect(res?.status).toBe(403);
  });

  it("blokada zajęta dłużej niż limit (55P03) → błąd do wołającego, bez odczytu zakresu i liczenia", async () => {
    const lockTimeout = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    const { tx, calls } = fakeTx(0, lockTimeout);
    await expect(requireEmployeeSlot(tx, SALON)).rejects.toMatchObject({ code: "55P03" });
    expect(calls).toEqual(["execute", "execute"]);
    expect(mockReadAccessInTx).not.toHaveBeenCalled();
    expect(mockReadAccess).not.toHaveBeenCalled();
  });

  it.each([2, 3])("Basic z %i osobami → 403 EMPLOYEE_LIMIT_REACHED", async (staff) => {
    const { tx } = fakeTx(staff);
    mockReadAccessInTx.mockResolvedValue(ACCESS.activeBasic);
    const res = await requireEmployeeSlot(tx, SALON);
    expect(res?.status).toBe(403);
    expect(await res!.json()).toEqual({
      success: false,
      code: "EMPLOYEE_LIMIT_REACHED",
      limit: 2,
      error: EMPLOYEE_LIMIT_REACHED_MESSAGE,
    });
  });

  it("employeeSlotBusyResponse → 503 EMPLOYEE_SLOT_BUSY z prośbą o ponowienie i Retry-After", async () => {
    const res = employeeSlotBusyResponse();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual({
      success: false,
      code: "EMPLOYEE_SLOT_BUSY",
      error: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę.",
    });
  });

  it("przestrzeń blokady zgodna z atrapą bazy subskrypcji (`subscription-db-fake`)", async () => {
    const { EMPLOYEE_SLOT_LOCK_NAMESPACE_IN_FAKE } = await import("../api/subscription-db-fake");
    expect(EMPLOYEE_SLOT_LOCK_NAMESPACE_IN_FAKE).toBe(EMPLOYEE_SLOT_LOCK_NAMESPACE);
  });

  it("przestrzeń blokady inna niż subskrypcji, rezerwacji BLIK i bonów", () => {
    const taken = [...Object.values(SUBSCRIPTION_LOCK_NAMESPACE), 730_201, 730_301, 730_302];
    expect(taken).not.toContain(EMPLOYEE_SLOT_LOCK_NAMESPACE);
  });
});

describe("lockEmployeeSlots — blokada limitu osób dla zmiany planu", () => {
  it("sama blokada salonu (bez lock_timeout — ustawia go transakcja wołającego)", async () => {
    const { tx, calls, executed } = fakeTx(0);
    await lockEmployeeSlots(tx, SALON);
    expect(calls).toEqual(["execute"]);
    expect(executed[0]).toMatchObject({
      sql: `select pg_advisory_xact_lock(${EMPLOYEE_SLOT_LOCK_NAMESPACE}, hashtext($1))`,
      params: [SALON],
    });
  });
});

describe("planEmployeeLimit", () => {
  it("przełącznik włączony: basic i nieznany slug → 2, pro → null", () => {
    expect(planEmployeeLimit("basic")).toBe(2);
    expect(planEmployeeLimit("gold")).toBe(2);
    expect(planEmployeeLimit("pro")).toBeNull();
  });

  it("przełącznik wyłączony → null dla każdego planu", () => {
    flags.enforced = false;
    expect(planEmployeeLimit("basic")).toBeNull();
    expect(planEmployeeLimit("pro")).toBeNull();
  });
});

describe("staffOverPlanLimit — zejście do planu z limitem osób", () => {
  it("przełącznik wyłączony → null bez zapytania (limit nieaktywny)", async () => {
    flags.enforced = false;
    const { tx, calls } = fakeTx(5);
    expect(await staffOverPlanLimit(tx, SALON, "basic")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("plan pro → null bez zapytania (bez limitu)", async () => {
    const { tx, calls } = fakeTx(10);
    expect(await staffOverPlanLimit(tx, SALON, "pro")).toBeNull();
    expect(calls).toEqual([]);
  });

  it.each([0, 1, 2])("basic przy %i osobach → null (mieści się w limicie)", async (staff) => {
    const { tx } = fakeTx(staff);
    expect(await staffOverPlanLimit(tx, SALON, "basic")).toBeNull();
  });

  it.each([3, 7])("basic przy %i osobach → liczba osób i limit", async (staff) => {
    const { tx, calls } = fakeTx(staff);
    expect(await staffOverPlanLimit(tx, SALON, "basic")).toEqual({ staff, limit: 2 });
    expect(calls).toEqual(["select"]);
  });

  it("nieznany slug → limit Basic (fail-closed)", async () => {
    const { tx } = fakeTx(3);
    expect(await staffOverPlanLimit(tx, SALON, "gold")).toEqual({ staff: 3, limit: 2 });
  });
});

describe("employeeLimitExceededForPlanResponse", () => {
  it("409 EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN z liczbą osób i limitem", async () => {
    const res = employeeLimitExceededForPlanResponse({ staff: 3, limit: 2 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      success: false,
      code: "EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN",
      staff: 3,
      limit: 2,
      error: employeeLimitExceededForPlanMessage(3),
    });
  });

  it("nothingCharged dopisuje zdanie o braku obciążenia (zakup planu)", async () => {
    const res = employeeLimitExceededForPlanResponse({ staff: 4, limit: 2 }, { nothingCharged: true });
    expect((await res.json()).error).toBe(`${employeeLimitExceededForPlanMessage(4)} Nic nie zostało pobrane.`);
  });

  it("komunikat: liczba osób, limit Basic i dwa wyjścia (mniej osób albo Pro)", () => {
    expect(employeeLimitExceededForPlanMessage(3)).toBe(
      "Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów, a w salonie jest ich teraz 3. Wybierz plan Pro albo dezaktywuj nadmiarowe osoby w Pracownikach."
    );
  });
});
