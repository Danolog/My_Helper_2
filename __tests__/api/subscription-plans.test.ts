/**
 * GET /api/subscription-plans — listy funkcji pochodzą z kodu
 * (`src/lib/plan-features.ts`), nie z kolumny `features_json`.
 * Stare wiersze w bazie produkcyjnej obiecują wyłączone funkcje (B9).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "@/app/api/subscription-plans/route";
import { PLAN_FEATURES } from "@/lib/plan-features";

// vi.hoisted: `vi.mock` jest wynoszone nad importy, więc dane dla atrapy
// wyjścia systemowego muszą istnieć, zanim trasa zaimportuje rejestr.
const { rows, ensurePlansExist } = vi.hoisted(() => {
  const rows = [] as Array<Record<string, unknown>>;
  return { rows, ensurePlansExist: vi.fn(async () => rows) };
});

vi.mock("@/lib/server/system", () => ({ ensurePlansExist }));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const STALE = ["Asystent głosowy AI", "Publikacja postów social", "Drukarka fiskalna"];

function row(slug: string, featuresJson: unknown, priceMonthly = "49.00") {
  return {
    id: `id-${slug}`,
    name: slug,
    slug,
    priceMonthly,
    featuresJson,
    isActive: true,
  };
}

describe("GET /api/subscription-plans", () => {
  beforeEach(() => {
    rows.length = 0;
  });

  it("zwraca listy z PLAN_FEATURES, ignorując nieaktualne features_json w bazie", async () => {
    rows.push(row("basic", STALE), row("pro", STALE));
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    const bySlug = Object.fromEntries(
      body.data.map((p: { slug: string; features: string[] }) => [p.slug, p.features]),
    );
    expect(bySlug.basic).toEqual([...PLAN_FEATURES.basic]);
    expect(bySlug.pro).toEqual([...PLAN_FEATURES.pro]);
    expect(JSON.stringify(body)).not.toContain("głosowy");
  });

  it("ceny Basic i Pro z kodu, nie z wiersza: Pro 149.00 w bazie → 79.00, Basic 59.00 → 49.00", async () => {
    rows.push(row("basic", null, "59.00"), row("pro", null, "149.00"));
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    const bySlug = Object.fromEntries(
      body.data.map((p: { slug: string; priceMonthly: string }) => [p.slug, p.priceMonthly]),
    );
    expect(bySlug).toEqual({ basic: "49.00", pro: "79.00" });
    expect(JSON.stringify(body)).not.toContain("149");
  });

  it("plan spoza PLANS zachowuje cenę z bazy", async () => {
    rows.push(row("enterprise", null, "199.00"));
    const body = await (await GET()).json();
    expect(body.data[0].priceMonthly).toBe("199.00");
  });

  it("plan spoza PLAN_FEATURES zachowuje listę z bazy", async () => {
    rows.push(row("enterprise", ["Dedykowany opiekun"]));
    const body = await (await GET()).json();
    expect(body.data[0].features).toEqual(["Dedykowany opiekun"]);
  });

  it("plan spoza PLAN_FEATURES bez listy w bazie dostaje pustą tablicę", async () => {
    rows.push(row("enterprise", null));
    const body = await (await GET()).json();
    expect(body.data[0].features).toEqual([]);
  });

  it("slug będący nazwą odziedziczoną (constructor) nie wywraca trasy", async () => {
    rows.push(row("constructor", ["Dedykowany opiekun"]));
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data[0].features).toEqual(["Dedykowany opiekun"]);
  });

  it("trasa bierze plany z wyjścia systemowego ensurePlansExist", async () => {
    rows.push(row("basic", null));
    ensurePlansExist.mockClear();
    await GET();
    expect(ensurePlansExist).toHaveBeenCalledTimes(1);
    expect(ensurePlansExist).toHaveBeenCalledWith();
  });

  it("Basic przed Pro niezależnie od kolejności z bazy", async () => {
    rows.push(row("pro", null), row("basic", null));
    const body = await (await GET()).json();
    expect(body.data.map((p: { slug: string }) => p.slug)).toEqual(["basic", "pro"]);
  });

  it("błąd wyjścia systemowego -> 500", async () => {
    ensurePlansExist.mockRejectedValueOnce(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: "Failed to fetch subscription plans" });
  });
});
