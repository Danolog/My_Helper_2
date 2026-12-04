/**
 * Zastrzeżenie o AI na kartach planów: gdy AI nie działa, karta nie może
 * sugerować, że działa. Tekst to istniejąca stała `AI_DISABLED_MESSAGE`
 * („Funkcje AI są obecnie wyłączone.”), ta sama co na stronach AI — bez
 * nowego zdania o AI i planie Pro.
 *
 * - Wybór planu przy rejestracji (`StepPlanSelection`) i okno zakładania
 *   salonu (`CreateSalonPrompt`): zastrzeżenie na karcie Pro, gdy wyłącznik
 *   `AI_IN_PLAN` jest zamknięty (`aiInPlanOpen` false albo brak wartości).
 *   Karta Basic go nie ma — jej skrót listy nie mówi o AI.
 * - Karta obecnego planu w panelu (`CurrentPlanCard`): przy poziomie AI
 *   `none` każdy wiersz AI listy (`PLAN_AI_FEATURE_ROWS`) ma dopisek; przy
 *   `cheap` i `full` — żaden.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import type { PlanData, SubscriptionData } from "@/app/dashboard/subscription/_types";
import { StepPlanSelection } from "@/components/auth/_components/StepPlanSelection";
import type { Plan } from "@/components/auth/_hooks/use-registration";
import { CreateSalonPrompt } from "@/components/dashboard/create-salon-prompt";
import { AI_DISABLED_MESSAGE, type AITier } from "@/lib/ai/plan-ai-limits";
import { PLANS } from "@/lib/constants";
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
const PRO_BADGE = "Z asystentem AI";

afterEach(() => {
  vi.clearAllMocks();
});

describe("StepPlanSelection — zastrzeżenie o AI na karcie Pro", () => {
  // Listy jak z GET /api/subscription-plans (featuresFor): pełne, z wierszami AI.
  const basicPlan: Plan = {
    id: "p1",
    name: "Basic",
    slug: "basic",
    priceMonthly: "49.00",
    features: [...PLAN_FEATURES.basic],
    isActive: true,
  };
  const proPlan: Plan = {
    id: "p2",
    name: "Pro",
    slug: "pro",
    priceMonthly: "79.00",
    features: [...PLAN_FEATURES.pro],
    isActive: true,
  };

  function renderSelection(aiInPlanOpen?: boolean) {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={false}
        basicPlan={basicPlan}
        proPlan={proPlan}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
        aiInPlanOpen={aiInPlanOpen}
      />,
    );
  }

  it("AI wyłączone (aiInPlanOpen false): karta Pro ma AI_DISABLED_MESSAGE, karta Basic nie", () => {
    renderSelection(false);

    const note = screen.getByTestId(NOTE);
    expect(note).toHaveTextContent(AI_DISABLED_MESSAGE);
    expect(screen.getByTestId("plan-card-pro")).toContainElement(note);
    expect(within(screen.getByTestId("plan-card-basic")).queryByTestId(NOTE)).toBeNull();
    expect(screen.getAllByTestId(NOTE)).toHaveLength(1);
  });

  it("brak wartości aiInPlanOpen: zastrzeżenie widoczne (stan wyłącznika nieznany)", () => {
    renderSelection(undefined);
    expect(within(screen.getByTestId("plan-card-pro")).getByTestId(NOTE)).toHaveTextContent(
      AI_DISABLED_MESSAGE,
    );
  });

  it("AI włączone (aiInPlanOpen true): bez zastrzeżenia", () => {
    renderSelection(true);
    expect(screen.queryByTestId(NOTE)).toBeNull();
    expect(document.body.textContent).not.toContain(AI_DISABLED_MESSAGE);
  });

  it("karta Pro pokazuje wiersze AI z listy — a przy wyłączonym AI razem z zastrzeżeniem", () => {
    renderSelection(false);
    const card = screen.getByTestId("plan-card-pro");
    const shownAIRows = PLAN_AI_FEATURE_ROWS.filter((row) => card.textContent?.includes(row));
    expect(shownAIRows.length).toBeGreaterThan(0);
    expect(within(card).getByTestId(NOTE)).toBeInTheDocument();
  });

  // Plakietka mówi o AI wprost, więc stoi tylko przy otwartym AI (recenzja CRCO #638, pkt 3a).
  it.each([false, undefined])("aiInPlanOpen %s: karta Pro bez plakietki „Z asystentem AI”", (open) => {
    renderSelection(open);
    expect(screen.queryByText(PRO_BADGE)).toBeNull();
  });

  it("aiInPlanOpen true: karta Pro z plakietką „Z asystentem AI”", () => {
    renderSelection(true);
    expect(within(screen.getByTestId("plan-card-pro")).getByText(PRO_BADGE)).toBeInTheDocument();
  });

  it("bez planu Pro (Pro poza sprzedażą): bez zastrzeżenia", () => {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={false}
        basicPlan={basicPlan}
        proPlan={undefined}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
        aiInPlanOpen={false}
      />,
    );
    expect(screen.queryByTestId(NOTE)).toBeNull();
  });
});

describe("CreateSalonPrompt — zastrzeżenie o AI na karcie Pro", () => {
  const PRO_CARD = new RegExp(`^${PLANS.pro.name}`);
  const BASIC_CARD = new RegExp(`^${PLANS.basic.name}`);

  function renderPrompt(aiInPlanOpen?: boolean) {
    render(
      <CreateSalonPrompt
        onCreated={vi.fn()}
        aiInPlanOpen={aiInPlanOpen}
      />,
    );
  }

  it("AI wyłączone: karta Pro ma AI_DISABLED_MESSAGE, karta Basic nie", () => {
    renderPrompt(false);

    const note = screen.getByTestId(NOTE);
    expect(note).toHaveTextContent(AI_DISABLED_MESSAGE);
    expect(screen.getByRole("button", { name: PRO_CARD })).toContainElement(note);
    expect(within(screen.getByRole("button", { name: BASIC_CARD })).queryByTestId(NOTE)).toBeNull();
    expect(screen.getAllByTestId(NOTE)).toHaveLength(1);
  });

  it("brak wartości aiInPlanOpen (okno ze strony klienckiej): zastrzeżenie widoczne", () => {
    renderPrompt(undefined);
    expect(screen.getByTestId(NOTE)).toHaveTextContent(AI_DISABLED_MESSAGE);
  });

  it("AI włączone: bez zastrzeżenia", () => {
    renderPrompt(true);
    expect(screen.queryByTestId(NOTE)).toBeNull();
  });

  // Plakietka „AI” z koroną tylko przy otwartym AI (recenzja CRCO #638, pkt 3a).
  it.each([false, undefined])("aiInPlanOpen %s: karta Pro bez plakietki „AI”", (open) => {
    renderPrompt(open);
    expect(within(screen.getByRole("button", { name: PRO_CARD })).queryByText("AI")).toBeNull();
  });

  it("aiInPlanOpen true: karta Pro z plakietką „AI”", () => {
    renderPrompt(true);
    expect(within(screen.getByRole("button", { name: PRO_CARD })).getByText("AI")).toBeInTheDocument();
  });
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
        downgradeLoading={false}
        cancelLoading={false}
        cancelDowngradeLoading={false}
        onChangePlan={vi.fn()}
        onDowngrade={vi.fn()}
        onCancel={vi.fn()}
        onCancelDowngrade={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );
  }

  /** Wiersz listy funkcji (span z tekstem wiersza) — jego dopisek jest w środku. */
  function featureRow(feature: string): HTMLElement {
    const match = screen
      .getAllByText((_content, element) => element?.tagName === "SPAN" && element.firstChild?.textContent === feature)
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
    expect(screen.getAllByTestId(NOTE)).toHaveLength(aiRows.length);
    for (const row of aiRows) {
      expect(within(featureRow(row)).getByTestId(NOTE)).toHaveTextContent(AI_DISABLED_MESSAGE);
    }
    for (const row of otherRows) {
      expect(within(featureRow(row)).queryByTestId(NOTE)).toBeNull();
    }
  });

  it.each(["cheap", "full"] as const)("poziom %s: bez zastrzeżenia przy wierszach AI", (tier) => {
    renderCard(tier === "full" ? pro : basic, tier);
    expect(screen.queryByTestId(NOTE)).toBeNull();
  });

  it("plan o nieznanej liście (bez wierszy AI), poziom none: bez zastrzeżenia", () => {
    renderCard({ ...basic, features: ["Kalendarz"] }, "none");
    expect(screen.queryByTestId(NOTE)).toBeNull();
  });
});
