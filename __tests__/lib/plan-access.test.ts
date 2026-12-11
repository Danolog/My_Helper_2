/**
 * Zakres planu salonu (`planScopeFor`) i funkcje planu (`planAllows`):
 * macierz stan dostępu × plan wiersza × funkcja, przy przełączniku
 * `PLAN_TIERS_ENFORCED` włączonym i wyłączonym. Stany dostępu liczy prawdziwe
 * `resolveSalonAccess` z wierszy subskrypcji, jak w bramkach serwera.
 */
import { describe, expect, it } from "vitest";
import {
  BASIC_EMPLOYEE_LIMIT,
  EMPLOYEE_LIMIT_REACHED_MESSAGE,
  PLAN_FEATURE_KEYS,
  PLAN_TIERS_ENFORCED,
  employeeLimitFor,
  parsePlanScope,
  planAllows,
  planScopeFor,
  type PlanFeature,
  type PlanScope,
} from "@/lib/plan-access";
import {
  SALON_ACCESS_UNAVAILABLE,
  resolveSalonAccess,
  type SalonAccess,
  type SalonSubscriptionAccessRow,
} from "@/lib/subscription-predicates";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const DAY = 86_400_000;
const FUTURE = new Date(NOW.getTime() + 5 * DAY);
const PAST = new Date(NOW.getTime() - 30 * DAY);

function access(status: string, planSlug: string, dates: Partial<SalonSubscriptionAccessRow> = {}): SalonAccess {
  return resolveSalonAccess(
    [
      {
        status,
        planSlug,
        trialEndsAt: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        pilotEndsAt: null,
        ...dates,
      },
    ],
    NOW
  );
}

/** Stany z pełnym dostępem: `stan` → funkcja budująca dostęp dla planu. */
const FULL_STATES = {
  trialing: (plan) => access("trialing", plan, { trialEndsAt: FUTURE }),
  active: (plan) => access("active", plan, { currentPeriodEnd: FUTURE }),
  "past_due w okresie łaski": (plan) => access("past_due", plan, { currentPeriodEnd: new Date(NOW.getTime() - DAY) }),
  "canceled przed końcem okresu": (plan) => access("canceled", plan, { currentPeriodEnd: FUTURE }),
} satisfies Record<string, (plan: string) => SalonAccess>;

/** Stany tylko do odczytu (i błąd odczytu). */
const READ_ONLY_STATES = {
  "trial po terminie": (plan) => access("trialing", plan, { trialEndsAt: PAST }),
  "past_due po okresie łaski": (plan) => access("past_due", plan, { currentPeriodEnd: PAST }),
  "canceled po końcu okresu": (plan) => access("canceled", plan, { currentPeriodEnd: PAST }),
  "status nieznany": (plan) => access("incomplete", plan),
  "brak subskrypcji": () => resolveSalonAccess([], NOW),
  "błąd odczytu": () => ({ ...SALON_ACCESS_UNAVAILABLE }),
} satisfies Record<string, (plan: string) => SalonAccess>;

const PLANS = ["basic", "pro", "enterprise", "Pro", ""];

/** Oczekiwany zakres przy włączonym przełączniku (reguła z planu wdrożenia). */
function expectedEnforced(state: string, plan: string): PlanScope {
  if (state === "trialing") return "pro";
  return plan === "pro" ? "pro" : "basic";
}

describe("planScopeFor — przełącznik włączony (stan po wdrożeniu)", () => {
  for (const [state, build] of Object.entries(FULL_STATES)) {
    it.each(PLANS)(`${state}, plan %j`, (plan) => {
      const a = build(plan);
      expect(a.mode).toBe("full");
      expect(planScopeFor(a, true)).toBe(expectedEnforced(state, plan));
    });
  }

  for (const [state, build] of Object.entries(READ_ONLY_STATES)) {
    it.each(PLANS)(`${state} (tylko do odczytu), plan %j → basic`, (plan) => {
      const a = build(plan);
      expect(a.mode).toBe("read_only");
      expect(planScopeFor(a, true)).toBe("basic");
    });
  }

  it("okres próbny na wierszu basic (rejestracja zakłada basic) → pro", () => {
    expect(planScopeFor(FULL_STATES.trialing("basic"), true)).toBe("pro");
  });

  it("nieznany slug przy opłaconej subskrypcji → basic (deny by default)", () => {
    expect(planScopeFor(FULL_STATES.active("gold"), true)).toBe("basic");
    expect(planScopeFor({ mode: "full", state: "active", planSlug: null, pilot: false }, true)).toBe("basic");
  });

  it("tryb inny niż full (także nieznany napis) → basic", () => {
    expect(planScopeFor({ mode: "FULL", state: "active", planSlug: "pro", pilot: false }, true)).toBe("basic");
  });
});

describe("planScopeFor — przełącznik wyłączony (zachowanie sprzed planów)", () => {
  for (const [state, build] of Object.entries(FULL_STATES)) {
    it.each(PLANS)(`${state}, plan %j → pro`, (plan) => {
      expect(planScopeFor(build(plan), false)).toBe("pro");
    });
  }

  for (const [state, build] of Object.entries(READ_ONLY_STATES)) {
    it.each(PLANS)(`${state}, plan %j → pro (przełącznik jedyną krawędzią zmiany zachowania)`, (plan) => {
      const a = build(plan);
      expect(a.mode).toBe("read_only");
      expect(planScopeFor(a, false)).toBe("pro");
    });
  }

  it("tryb inny niż full (także nieznany napis) → pro", () => {
    expect(planScopeFor({ mode: "FULL", state: "active", planSlug: null, pilot: false }, false)).toBe("pro");
  });

  it("bez drugiego argumentu bierze PLAN_TIERS_ENFORCED", () => {
    const a = FULL_STATES.active("basic");
    expect(planScopeFor(a)).toBe(planScopeFor(a, PLAN_TIERS_ENFORCED));
  });

  it("przełącznik jest włączony razem z regulaminem i listami funkcji (plan-tiers-terms.test.ts)", () => {
    expect(PLAN_TIERS_ENFORCED).toBe(true);
  });
});

describe("planAllows — macierz stan × plan × funkcja", () => {
  const all = { ...FULL_STATES, ...READ_ONLY_STATES };
  for (const [state, build] of Object.entries(all)) {
    for (const plan of ["basic", "pro", "enterprise"]) {
      it.each(PLAN_FEATURE_KEYS)(`${state}, plan ${plan}, funkcja %s`, (feature) => {
        const a = build(plan);
        const scope = planScopeFor(a, true);
        const expected = a.mode === "full" && (state === "trialing" || plan === "pro");
        expect(planAllows(scope, feature)).toBe(expected);
        // Wyłączony przełącznik: każda funkcja w każdym stanie (zapis zamyka tryb, nie zakres).
        expect(planAllows(planScopeFor(a, false), feature)).toBe(true);
      });
    }
  }

  it("Basic nie ma żadnej funkcji zależnej od planu, Pro ma wszystkie", () => {
    for (const feature of PLAN_FEATURE_KEYS) {
      expect(planAllows("basic", feature)).toBe(false);
      expect(planAllows("pro", feature)).toBe(true);
    }
  });

  it("zakres albo funkcja spoza listy → false", () => {
    expect(planAllows("enterprise" as PlanScope, "inventory")).toBe(false);
    expect(planAllows("toString" as PlanScope, "inventory")).toBe(false);
    expect(planAllows("pro", "sms" as PlanFeature)).toBe(false);
  });

  it("lista funkcji jest kompletna i bez powtórzeń", () => {
    expect([...PLAN_FEATURE_KEYS].sort()).toEqual(["inventory", "promotions", "reportsAdvanced", "unlimitedEmployees"]);
  });
});

describe("limit osób i parsePlanScope", () => {
  it("Basic: limit 2, Pro: bez limitu", () => {
    expect(BASIC_EMPLOYEE_LIMIT).toBe(2);
    expect(employeeLimitFor("basic")).toBe(2);
    expect(employeeLimitFor("pro")).toBeNull();
  });

  it("komunikat limitu podaje liczbę z BASIC_EMPLOYEE_LIMIT", () => {
    expect(EMPLOYEE_LIMIT_REACHED_MESSAGE).toContain(`najwyżej ${BASIC_EMPLOYEE_LIMIT} osoby`);
  });

  it.each([
    ["pro", "pro"],
    ["basic", "basic"],
    ["PRO", "basic"],
    [undefined, "basic"],
    [null, "basic"],
    [1, "basic"],
  ])("parsePlanScope(%j) → %s", (value, expected) => {
    expect(parsePlanScope(value)).toBe(expected);
  });
});
