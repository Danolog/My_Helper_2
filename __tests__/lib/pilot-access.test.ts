/**
 * Pilotaż salonu: oznaczenie na wierszu subskrypcji (`pilotEndsAt`) daje
 * w okresie próbnym zakres Pro i pełne AI planu Pro. Jedna reguła
 * (`planScopeFor` → `aiPlanSlugFor`) dla bramki AI, limitów i `/current`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_IN_PLAN_OPEN_VALUE } from "@/lib/features";
import { aiPlanSlugFor, planScopeFor } from "@/lib/plan-access";
import { aiAccessFor, aiTierFor } from "@/lib/subscription";
import {
  SALON_ACCESS_UNAVAILABLE,
  resolveSalonAccess,
  type SalonSubscriptionAccessRow,
} from "@/lib/subscription-predicates";

vi.mock("@/lib/server/repository", () => ({ forSalon: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const NOW = new Date("2026-12-11T12:00:00.000Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

function row(overrides: Partial<SalonSubscriptionAccessRow> = {}): SalonSubscriptionAccessRow {
  return {
    status: "trialing",
    planSlug: "basic",
    trialEndsAt: at(60),
    currentPeriodStart: null,
    currentPeriodEnd: null,
    createdAt: at(-5),
    pilotEndsAt: at(60),
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("AI_IN_PLAN", AI_IN_PLAN_OPEN_VALUE);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("aiPlanSlugFor i aiTierFor — salon pilotażowy", () => {
  it("pilot w okresie próbnym na wierszu basic → plan AI pro, poziom full", () => {
    const access = { mode: "full", state: "trialing", planSlug: "basic", pilot: true };
    expect(aiPlanSlugFor(access)).toBe("pro");
    expect(aiTierFor({ ...access, mode: "full", state: "trialing", until: at(60) })).toBe("full");
  });

  it("zwykły okres próbny (bez pilotażu) → plan wiersza, tanie AI", () => {
    const access = { mode: "full" as const, state: "trialing" as const, planSlug: "basic", pilot: false, until: at(10) };
    expect(aiPlanSlugFor(access)).toBe("basic");
    expect(aiTierFor(access)).toBe("cheap");
  });

  it("aiAccessFor podaje bramce plan pro (limity Pro w checkAIBudget)", () => {
    const access = resolveSalonAccess([row()], NOW);
    expect(aiAccessFor(access)).toEqual({ tier: "full", planSlug: "pro", switchedOff: false });
  });

  it("wyłączony AI_IN_PLAN wyłącza AI także pilotowi", () => {
    vi.stubEnv("AI_IN_PLAN", "");
    const access = resolveSalonAccess([row()], NOW);
    expect(aiAccessFor(access).tier).toBe("none");
    expect(aiAccessFor(access).switchedOff).toBe(true);
  });

  it("pilot bez pełnego dostępu → brak AI i zakres basic (fail-closed)", () => {
    const access = { mode: "read_only", state: "expired", planSlug: null, pilot: true };
    expect(planScopeFor(access, true)).toBe("basic");
    expect(aiPlanSlugFor(access)).toBeNull();
  });

  it("przełącznik planów wyłączony: pilot (jak każdy salon) → pro; pełne AI nadal tylko przy pełnym dostępie", () => {
    const full = { mode: "full", state: "trialing", planSlug: "basic", pilot: true };
    const readOnly = { mode: "read_only", state: "expired", planSlug: null, pilot: true };
    expect(planScopeFor(full, false)).toBe("pro");
    expect(planScopeFor(readOnly, false)).toBe("pro");
    expect(aiPlanSlugFor(full)).toBe("pro");
    expect(aiPlanSlugFor(readOnly)).toBeNull();
  });

  it("gałąź pilota w planScopeFor działa niezależnie od reguły okresu próbnego", () => {
    // Stan spoza okresu próbnego z oznaczeniem — dziś nie powstaje z wierszy,
    // ale reguła zakresu nie może zależeć od tego, że pilot zawsze jest trialing.
    const access = { mode: "full", state: "active", planSlug: "basic", pilot: true };
    expect(planScopeFor(access, true)).toBe("pro");
    expect(aiPlanSlugFor(access)).toBe("pro");
  });
});

describe("resolveSalonAccess — pole pilot", () => {
  it("trialing przed końcem pilotażu → pilot", () => {
    expect(resolveSalonAccess([row()], NOW).pilot).toBe(true);
  });

  it("granica: pilotEndsAt równe now → koniec pilotażu (termin wyłączny)", () => {
    expect(resolveSalonAccess([row({ pilotEndsAt: NOW })], NOW).pilot).toBe(false);
    expect(resolveSalonAccess([row({ pilotEndsAt: new Date(NOW.getTime() + 1) })], NOW).pilot).toBe(true);
  });

  it("pilotaż po terminie przy trwającym okresie próbnym → bez pilota, zakres pro, tanie AI", () => {
    const access = resolveSalonAccess([row({ pilotEndsAt: at(-1), trialEndsAt: at(10) })], NOW);
    expect(access).toMatchObject({ mode: "full", state: "trialing", pilot: false });
    expect(planScopeFor(access, true)).toBe("pro");
    expect(aiTierFor(access)).toBe("cheap");
  });

  it("wyłączone oznaczenie (null) → bez pilota", () => {
    expect(resolveSalonAccess([row({ pilotEndsAt: null })], NOW).pilot).toBe(false);
  });

  it("okres próbny po terminie → tylko odczyt, bez pilota", () => {
    expect(resolveSalonAccess([row({ trialEndsAt: at(-1) })], NOW)).toMatchObject({ mode: "read_only", pilot: false });
  });

  it("po zakupie (active basic) oznaczenie nie działa → tanie AI planu Basic", () => {
    const access = resolveSalonAccess(
      [row({ status: "active", planSlug: "basic", currentPeriodEnd: at(30), pilotEndsAt: at(30) })],
      NOW
    );
    expect(access.pilot).toBe(false);
    expect(planScopeFor(access, true)).toBe("basic");
    expect(aiTierFor(access)).toBe("cheap");
  });

  it.each(["past_due", "canceled"])("%s z oznaczeniem → bez pilota", (status) => {
    expect(resolveSalonAccess([row({ status, currentPeriodEnd: at(3) })], NOW).pilot).toBe(false);
  });

  it("brak wierszy i błąd odczytu → bez pilota", () => {
    expect(resolveSalonAccess([], NOW).pilot).toBe(false);
    expect(SALON_ACCESS_UNAVAILABLE.pilot).toBe(false);
  });
});
