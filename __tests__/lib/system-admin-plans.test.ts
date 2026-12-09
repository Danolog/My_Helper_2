// @vitest-environment node
/**
 * Wyjście systemowe `listSalonPlansForAdmin` (`src/lib/server/system/admin-plans.ts`).
 *
 * Pula systemowa to prawdziwy budowniczy drizzle (`pg-proxy`), który zapisuje
 * renderowany SQL i parametry; wiersze odczytu podaje test. Pula żądań
 * (`@/lib/db`) rzuca przy każdym użyciu.
 *
 * - jedno zapytanie, tylko odczyt, jawne kolumny (bez danych właściciela);
 * - dołączany wyłącznie wiersz bieżący (`trialing`/`active`);
 * - identyfikatory Stripe i zaplanowanego planu nie wychodzą — tylko flagi.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listSalonPlansForAdmin } from "@/lib/server/system/admin-plans";

vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, p) {
        if (p === "then") return undefined;
        throw new Error(`wyjście systemowe użyło db (${String(p)}) zamiast dbSystem`);
      },
    }
  ),
}));

const sys = vi.hoisted(() => ({
  captured: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as unknown[][],
}));

vi.mock("@/lib/server/system/db-system", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  const dbSystem = drizzle(async (sql: string, params: unknown[]) => {
    sys.captured.push({ sql, params });
    return { rows: sys.rows };
  });
  return { dbSystem };
});

/** Wiersz w trybie tablicowym pg-proxy, w kolejności kolumn odczytu. */
function row(o: {
  id: string;
  name: string;
  slug: string | null;
  planSlug: string | null;
  status: string | null;
  trialEndsAt: string | null;
  stripeSubscriptionId: string | null;
  scheduledPlanId: string | null;
  scheduledChangeAt?: string | null;
}): unknown[] {
  return [
    o.id,
    o.name,
    o.slug,
    o.planSlug,
    o.status,
    o.trialEndsAt,
    o.stripeSubscriptionId,
    o.scheduledPlanId,
    o.scheduledChangeAt ?? null,
  ];
}

beforeEach(() => {
  sys.captured.length = 0;
  sys.rows = [];
});

describe("system/admin-plans.ts: listSalonPlansForAdmin()", () => {
  it("mapuje plan, status, koniec okresu próbnego i flagi; bez identyfikatorów Stripe w wyniku", async () => {
    sys.rows = [
      row({
        id: "s1",
        name: "Alfa",
        slug: "alfa",
        planSlug: "basic",
        status: "trialing",
        trialEndsAt: "2026-12-10 10:00:00",
        stripeSubscriptionId: null,
        scheduledPlanId: null,
      }),
      row({
        id: "s2",
        name: "Beta",
        slug: null,
        planSlug: "pro",
        status: "active",
        trialEndsAt: null,
        stripeSubscriptionId: "sub_live_1",
        scheduledPlanId: "plan-basic",
      }),
      row({
        id: "s3",
        name: "Gamma",
        slug: "gamma",
        planSlug: null,
        status: null,
        trialEndsAt: null,
        stripeSubscriptionId: null,
        scheduledPlanId: null,
      }),
    ];

    const result = await listSalonPlansForAdmin();

    expect(result).toEqual([
      {
        id: "s1",
        name: "Alfa",
        slug: "alfa",
        plan: "basic",
        status: "trialing",
        trialEndsAt: new Date("2026-12-10T10:00:00.000Z"),
        hasStripe: false,
        hasScheduledChange: false,
      },
      {
        id: "s2",
        name: "Beta",
        slug: null,
        plan: "pro",
        status: "active",
        trialEndsAt: null,
        hasStripe: true,
        hasScheduledChange: true,
      },
      // Salon bez bieżącej subskrypcji.
      {
        id: "s3",
        name: "Gamma",
        slug: "gamma",
        plan: null,
        status: null,
        trialEndsAt: null,
        hasStripe: false,
        hasScheduledChange: false,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("sub_live_1");
    expect(JSON.stringify(result)).not.toContain("plan-basic");
  });

  it("dawna symulacja sim_* → hasStripe false (ten sam predykat co trasa przełącznika)", async () => {
    sys.rows = [
      row({
        id: "s1",
        name: "Alfa",
        slug: "alfa",
        planSlug: "pro",
        status: "active",
        trialEndsAt: null,
        stripeSubscriptionId: "sim_123",
        scheduledPlanId: "plan-basic",
      }),
    ];
    const [entry] = await listSalonPlansForAdmin();
    expect(entry).toEqual(expect.objectContaining({ hasStripe: false, hasScheduledChange: true }));
    expect(JSON.stringify(entry)).not.toContain("sim_123");
  });

  it("hasScheduledChange: sama data → true, sam plan → true, żadne z dwóch → false", async () => {
    const base = { name: "N", slug: "n", planSlug: "pro", status: "active", trialEndsAt: null, stripeSubscriptionId: null };
    sys.rows = [
      row({ ...base, id: "a", scheduledPlanId: null, scheduledChangeAt: "2026-12-20 10:00:00" }),
      row({ ...base, id: "b", scheduledPlanId: "plan-basic", scheduledChangeAt: null }),
      row({ ...base, id: "c", scheduledPlanId: null, scheduledChangeAt: null }),
    ];
    const result = await listSalonPlansForAdmin();
    expect(result.map((e) => [e.id, e.hasScheduledChange])).toEqual([
      ["a", true],
      ["b", true],
      ["c", false],
    ]);
    expect(JSON.stringify(result)).not.toContain("2026-12-20");
  });

  it("nieznany slug planu → plan null", async () => {
    sys.rows = [
      row({
        id: "s1",
        name: "Alfa",
        slug: "alfa",
        planSlug: "enterprise",
        status: "active",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        scheduledPlanId: null,
      }),
    ];
    const [entry] = await listSalonPlansForAdmin();
    expect(entry?.plan).toBeNull();
  });

  it("jedno zapytanie SELECT: jawne kolumny, wiersz bieżący trialing/active w warunku złączenia, sortowanie po nazwie", async () => {
    await listSalonPlansForAdmin();

    expect(sys.captured).toHaveLength(1);
    const [q] = sys.captured;
    expect(q!.sql).toMatch(/^select /i);
    expect(q!.sql).toContain('left join "salon_subscriptions" on ("salon_subscriptions"."salon_id" = "salons"."id" and "salon_subscriptions"."status" in ($1, $2))');
    expect(q!.sql).toContain('left join "subscription_plans" on "subscription_plans"."id" = "salon_subscriptions"."plan_id"');
    expect(q!.sql).toMatch(/order by "salons"\."name" asc, "salons"\."id" asc$/);
    expect(q!.params).toEqual(["trialing", "active"]);
    // Bez danych właściciela i ustawień salonu.
    for (const col of ['"email"', '"phone"', '"owner_id"', '"settings_json"', '"address"']) {
      expect(q!.sql).not.toContain(col);
    }
  });

  it("pusta baza → pusta lista", async () => {
    await expect(listSalonPlansForAdmin()).resolves.toEqual([]);
  });

  it("błąd bazy → propaguje", async () => {
    const { dbSystem } = await import("@/lib/server/system/db-system");
    const spy = vi.spyOn(dbSystem, "select").mockImplementationOnce(() => {
      throw new Error("db down");
    });
    await expect(listSalonPlansForAdmin()).rejects.toThrow("db down");
    spy.mockRestore();
  });
});
