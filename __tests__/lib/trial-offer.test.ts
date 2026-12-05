/**
 * Teksty o okresie próbnym (src/lib/trial-offer.ts): nazwa planu okresu
 * próbnego pochodzi z SOLD_PLAN_SLUG (ten sam plan, który zakłada serwer),
 * zdanie nie obiecuje planu Pro ani pełnego AI, a dopisek dla pozostałych
 * planów nie podaje terminu. Grupa z atrapą przełącza SOLD_PLAN_SLUG na "pro",
 * żeby pokazać, że tekst idzie za stałą, a nie jest wpisany na sztywno.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TRIAL_DAYS } from "@/lib/constants";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";
import { PLAN_AFTER_TRIAL_TEXT, trialOfferText, trialPlanName } from "@/lib/trial-offer";

const hoisted = vi.hoisted(() => ({ sold: { real: "", current: "" } }));

vi.mock("@/lib/plan-catalog", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-catalog")>();
  hoisted.sold.real = actual.SOLD_PLAN_SLUG;
  hoisted.sold.current = actual.SOLD_PLAN_SLUG;
  return {
    ...actual,
    get SOLD_PLAN_SLUG() {
      return hoisted.sold.current;
    },
  };
});

afterEach(() => {
  hoisted.sold.current = hoisted.sold.real;
});

describe("trialOfferText — stan dzisiejszy (SOLD_PLAN_SLUG z modułu)", () => {
  it("plan okresu próbnego to basic", () => {
    expect(hoisted.sold.real).toBe("basic");
    expect(trialPlanName()).toBe("Basic");
  });

  it("zdanie: liczba dni z TRIAL_DAYS i plan Basic", () => {
    expect(TRIAL_DAYS).toBe(14);
    expect(trialOfferText()).toBe("14 dni okresu próbnego na planie Basic, bez zobowiązań.");
  });

  it("zdanie nie obiecuje planu Pro ani AI w okresie próbnym", () => {
    expect(trialOfferText()).not.toMatch(/\bPro\b|\bAI\b|pełne/i);
  });
});

describe("trialOfferText — SOLD_PLAN_SLUG przełączony (atrapa)", () => {
  it('SOLD_PLAN_SLUG "pro": nazwa planu w zdaniu idzie za stałą', () => {
    hoisted.sold.current = "pro";
    expect(trialPlanName()).toBe("Pro");
    expect(trialOfferText()).toBe(`${TRIAL_DAYS} dni okresu próbnego na planie Pro, bez zobowiązań.`);
  });

  it("każdy plan w sprzedaży ma nazwę (brak undefined w zdaniu)", () => {
    for (const slug of PLANS_ON_SALE) {
      hoisted.sold.current = slug;
      expect(trialPlanName(), slug).toMatch(/^[A-Z][a-z]+$/);
      expect(trialOfferText(), slug).not.toContain("undefined");
    }
  });
});

describe("PLAN_AFTER_TRIAL_TEXT — dopisek na karcie planu innego niż plan okresu próbnego", () => {
  it("mówi o wyborze po okresie próbnym", () => {
    expect(PLAN_AFTER_TRIAL_TEXT).toBe("Do wyboru po okresie próbnym.");
  });

  it("bez terminu (cyfr, miesięcy, „wkrótce”) i bez nazwy planu ani AI", () => {
    expect(PLAN_AFTER_TRIAL_TEXT).not.toMatch(/\d|stycz|lut|mar|kwie|maj|czerw|lip|sierp|wrze|paź|listop|grud|wkrótce|niedługo/i);
    expect(PLAN_AFTER_TRIAL_TEXT).not.toMatch(/\bPro\b|\bAI\b|asystent/i);
  });
});
