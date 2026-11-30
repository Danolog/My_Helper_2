/**
 * checkAIBudget (@/lib/ai/usage-limits) — warunek salonu w WHERE.
 *
 * Zużycie AI liczone jest przez `forSalon(salonId).raw(...)` (RLS na bazie),
 * a zapytanie ma dodatkowo w WHERE równość `ai_generated_media.salon_id`
 * z salonId wołającego. Test bazy tego nie sprawdzi (RLS sam odcina cudze
 * wiersze), więc sprawdza to ten test.
 *
 * Atrapy: `eq`/`and` zwracają węzły (zob. ./salon-where-conditions), schema
 * prawdziwa, surowe `db` bez metod.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => {
  const calls = { from: [] as unknown[], where: [] as unknown[] };
  const rows = vi.fn((): unknown => []);
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        calls.from.push(table);
        return {
          where: (w: unknown) => {
            calls.where.push(w);
            return { groupBy: () => Promise.resolve(rows()) };
          },
        };
      },
    }),
  };
  const forSalon = vi.fn((salonId: string) => {
    if (!salonId) throw new Error("repository.forSalon: salonId wymagany");
    return { salonId, raw: (fn: (t: typeof tx) => unknown) => fn(tx) };
  });
  return { calls, rows, forSalon };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => m.forSalon(salonId),
}));
// Surowe `db` bez metod: odczyt z pominięciem `forSalon` nie trafi do atrapy.
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("drizzle-orm", async (importActual) => ({
  ...(await importActual<typeof import("drizzle-orm")>()),
  eq: (column: unknown, value: unknown) => ({ op: "eq", column, value }),
  and: (...conditions: unknown[]) => ({ op: "and", conditions }),
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { checkAIBudget } from "@/lib/ai/usage-limits";
import { aiGeneratedMedia } from "@/lib/schema";
import { expectSalonCondition } from "./salon-where-conditions";

const SALON_A = "salon-A";
const SALON_B = "salon-B";
/** Okno miesiąca: `gte(aiGeneratedMedia.createdAt, monthStart)`. */
const THIS_MONTH = { allowedFragments: ['"ai_generated_media"."created_at" >= $1'] };

beforeEach(() => {
  vi.clearAllMocks();
  m.calls.from.length = 0;
  m.calls.where.length = 0;
  m.rows.mockReturnValue([{ type: "image", provider: "google_imagen", count: 3 }]);
});

describe("checkAIBudget — warunek salonu w WHERE", () => {
  it("zużycie AI: WHERE ai_generated_media.salon_id = salonId wołającego", async () => {
    const result = await checkAIBudget(SALON_A, "image");

    expect(m.forSalon).toHaveBeenCalledTimes(1);
    expect(m.forSalon).toHaveBeenCalledWith(SALON_A);
    expect(m.calls.from).toEqual([aiGeneratedMedia]);
    expect(m.calls.where).toHaveLength(1);
    expectSalonCondition(m.calls.where[0], "ai_generated_media.salon_id", SALON_A, THIS_MONTH);
    expect(result.usage.imageCount).toBe(3);
  });

  it("inny wołający (salon B): warunek z salonem B", async () => {
    await checkAIBudget(SALON_B);

    expectSalonCondition(m.calls.where[0], "ai_generated_media.salon_id", SALON_B, THIS_MONTH);
  });
});
