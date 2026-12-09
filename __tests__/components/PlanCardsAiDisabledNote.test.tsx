/**
 * Zastrzeżenie o AI na kartach planów: gdy AI nie działa, karta nie może
 * sugerować, że działa. Tekst to istniejąca stała `AI_DISABLED_MESSAGE`
 * („Funkcje AI są obecnie wyłączone.”), ta sama co na stronach AI — bez
 * nowego zdania o AI i planie Pro.
 *
 * - Rejestracja i okno zakładania salonu nie mają kart planów: plan okresu
 *   próbnego ustawia serwer (kreator 4.0). Brak tekstu o AI w rejestracji
 *   pilnuje `__tests__/lib/ai-access-message.test.ts`.
 * - Karta obecnego planu w panelu (`CurrentPlanCard`): przy poziomie AI
 *   `none` każdy wiersz AI listy (`PLAN_AI_FEATURE_ROWS`) ma dopisek; przy
 *   `cheap` i `full` — żaden. Liczymy dopiski na liście funkcji karty, poza
 *   blokiem zakupu (`panel-purchase`): od PR5 zakup jest otwarty, a wybór
 *   planu w bloku zakupu ma własne listy funkcji z dopiskami.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import type { PlanData, SubscriptionData } from "@/app/dashboard/subscription/_types";
import { AI_DISABLED_MESSAGE, type AITier } from "@/lib/ai/plan-ai-limits";
import { PLAN_AI_FEATURE_ROWS, PLAN_FEATURES } from "@/lib/plan-features";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  // Panel bez planu z rejestracji w adresie: okno pokazuje wybór planu.
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

// Pola akceptacji dokumentów wyłączone jawnie — nie są przedmiotem testu.
vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/legal/documents")>();
  return {
    ...actual,
    legalAcceptanceForm: (
      published = false,
      documents: import("@/lib/legal/documents").LegalDocuments = actual.LEGAL_DOCUMENTS,
    ) => actual.legalAcceptanceForm(published, documents),
  };
});

const NOTE = "plan-ai-disabled-note";

afterEach(() => {
  vi.clearAllMocks();
});

describe("CurrentPlanCard — wiersze AI przy poziomie AI none, cheap i full", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const basic: PlanData = {
    id: "plan-basic",
    name: "Basic",
    slug: "basic",
    priceMonthly: "49.00",
    features: [...PLAN_FEATURES.basic],
    isActive: true,
  };
  const pro: PlanData = {
    id: "plan-pro",
    name: "Pro",
    slug: "pro",
    priceMonthly: "79.00",
    features: [...PLAN_FEATURES.pro],
    isActive: true,
  };

  function subscription(planId: string): SubscriptionData {
    const now = Date.now();
    return {
      id: "sub-row-1",
      salonId: "salon-1",
      planId,
      stripeSubscriptionId: null,
      stripeCustomerId: null,
      status: "trialing",
      trialEndsAt: new Date(now + 7 * DAY_MS).toISOString(),
      currentPeriodStart: null,
      currentPeriodEnd: null,
      canceledAt: null,
      scheduledPlanId: null,
      scheduledChangeAt: null,
      createdAt: new Date(now - 7 * DAY_MS).toISOString(),
    };
  }

  function renderCard(plan: PlanData, aiTier: AITier) {
    render(
      <CurrentPlanCard
        subscription={subscription(plan.id)}
        plan={plan}
        allPlans={{ basic, pro }}
        scheduledPlan={null}
        access={null}
        purchaseBlockedUntil={null}
        aiTier={aiTier}
        changePlanLoading={false}
        cancelLoading={false}
        cancelDowngradeLoading={false}
        onChangePlan={vi.fn()}
        onCancel={vi.fn()}
        onCancelDowngrade={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );
  }

  /** Poza blokiem zakupu (wybór planu ma własne listy funkcji). */
  function outsidePurchase(element: Element | null | undefined): boolean {
    return !element?.closest('[data-testid="panel-purchase"]');
  }

  /** Dopiski o AI na liście funkcji karty, bez bloku zakupu. */
  function cardNotes(): HTMLElement[] {
    return screen.queryAllByTestId(NOTE).filter((note) => outsidePurchase(note));
  }

  /** Wiersz listy funkcji karty (span z tekstem wiersza) — jego dopisek jest w środku. */
  function featureRow(feature: string): HTMLElement {
    const match = screen
      .getAllByText(
        (_content, element) =>
          element?.tagName === "SPAN" && element.firstChild?.textContent === feature && outsidePurchase(element),
      )
      .at(0);
    if (!match) throw new Error(`brak wiersza „${feature}”`);
    return match;
  }

  it.each([
    ["basic", basic],
    ["pro", pro],
  ] as const)("plan %s, poziom none: każdy wiersz AI ma AI_DISABLED_MESSAGE, pozostałe wiersze nie", (_slug, plan) => {
    renderCard(plan, "none");

    const aiRows = plan.features.filter((f) => PLAN_AI_FEATURE_ROWS.includes(f));
    const otherRows = plan.features.filter((f) => !PLAN_AI_FEATURE_ROWS.includes(f));
    expect(aiRows.length).toBeGreaterThan(0);
    expect(cardNotes()).toHaveLength(aiRows.length);
    for (const row of aiRows) {
      expect(within(featureRow(row)).getByTestId(NOTE)).toHaveTextContent(AI_DISABLED_MESSAGE);
    }
    for (const row of otherRows) {
      expect(within(featureRow(row)).queryByTestId(NOTE)).toBeNull();
    }
  });

  it.each(["cheap", "full"] as const)("poziom %s: bez zastrzeżenia przy wierszach AI", (tier) => {
    renderCard(tier === "full" ? pro : basic, tier);
    expect(cardNotes()).toEqual([]);
  });

  it("plan o nieznanej liście (bez wierszy AI), poziom none: bez zastrzeżenia", () => {
    renderCard({ ...basic, features: ["Kalendarz"] }, "none");
    expect(cardNotes()).toEqual([]);
  });
});
