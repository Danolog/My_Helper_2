/**
 * Plan Pro kupuje się tak jak Basic, gdy AI jest włączone (AI_IN_PLAN = "on").
 *
 * - Panel subskrypcji w okresie próbnym (karta planu z blokiem zakupu, okres
 *   próbny z rejestracji na planie Basic, poziom AI `cheap`): opcja Pro z ceną
 *   netto z katalogu, po jej wyborze kwota brutto Pro, po zgodzie aktywny
 *   przycisk „Wykup subskrypcję”, który wysyła slug `pro`. Lista funkcji Pro
 *   bez dopisku o wyłączonym AI.
 * - Cennik `/pricing` (PricingPlans) i sekcja cennika strony głównej
 *   (DlaSalonowPricing; dawny `/dla-salonow` przekierowuje na `/`) przy
 *   `aiInPlanOpen` = true: karta Pro z ceną 79 zł netto i bez dopisku
 *   AI_DISABLED_MESSAGE.
 *
 * Zakup jest otwarty w prawdziwej konfiguracji (`isPlanPurchaseOpen()` bez
 * atrapy); ceny i listy funkcji z katalogu (PLANS, PLAN_FEATURES). Szczegóły
 * wyboru planu we wszystkich stanach sprawdza PurchasePlanChoice.test.tsx,
 * karty cennika przy obu stanach wyłącznika: PricingPageOnSale.test.tsx
 * i DlaSalonowPricingOnSale.test.tsx.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DlaSalonowPricing } from "@/app/(site)/dla-salonow/_components/DlaSalonowPricing";
import { PricingPlans } from "@/app/(site)/pricing/_components/PricingPlans";
import PricingPage from "@/app/(site)/pricing/page";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import type { PlanData, SubscriptionData } from "@/app/dashboard/subscription/_types";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { PLANS } from "@/lib/constants";
import { isPlanPurchaseOpen } from "@/lib/features";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { PLAN_FEATURES } from "@/lib/plan-features";
import { planPriceHeadline } from "@/lib/plan-price";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// Niezalogowany gość cennika.
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: null, isPending: false }),
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

// Animacje wejścia nie są przedmiotem testu.
vi.mock("framer-motion", () => ({
  motion: {
    div: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  },
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const BUY_BUTTON = /Wykup subskrypcję/;
const PRO_PRICE = PLANS.pro.priceMonthly.toFixed(2);
const PRO_NET_TEXT = `${PLANS.pro.priceMonthly} zł* / miesiąc`;
const AI_NOTE_PANEL = "plan-ai-disabled-note";
const AI_NOTE_SITE = "plan-extras-disabled-note";

const basic: PlanData = {
  id: "plan-basic",
  name: "Basic",
  slug: "basic",
  priceMonthly: PLANS.basic.priceMonthly.toFixed(2),
  features: [...PLAN_FEATURES.basic],
  isActive: true,
};
const pro: PlanData = {
  id: "plan-pro",
  name: "Pro",
  slug: "pro",
  priceMonthly: PRO_PRICE,
  features: [...PLAN_FEATURES.pro],
  isActive: true,
};

/** Okres próbny z rejestracji: wiersz na planie Basic, bez subskrypcji Stripe. */
function trialOnBasic(): SubscriptionData {
  const now = Date.now();
  return {
    id: "sub-row-1",
    salonId: "salon-1",
    planId: basic.id,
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

/** Tekst widoczny na ekranie: bez elementów sr-only. */
function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

function stubPlans() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url !== "/api/subscription-plans") return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ success: true, data: [basic, pro] }) };
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("panel subskrypcji, okres próbny (Basic, AI włączone): Pro do kupienia jak Basic", () => {
  function renderTrialCard() {
    const onChangePlan = vi.fn().mockResolvedValue(null);
    render(
      <CurrentPlanCard
        subscription={trialOnBasic()}
        plan={basic}
        allPlans={{ basic, pro }}
        scheduledPlan={null}
        access={null}
        purchaseBlockedUntil={null}
        aiTier="cheap"
        changePlanLoading={false}
        cancelLoading={false}
        cancelDowngradeLoading={false}
        onChangePlan={onChangePlan}
        onCancel={vi.fn()}
        onCancelDowngrade={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );
    return onChangePlan;
  }

  function proRadio() {
    return within(screen.getByRole("radiogroup", { name: "Wybierz plan" })).getByRole("radio", { name: /^Pro\b/ });
  }

  it("zakup planu jest otwarty w konfiguracji (założenie tej grupy)", () => {
    expect(isPlanPurchaseOpen()).toBe(true);
  });

  it("opcja Pro z ceną netto z katalogu, aktywna, a lista funkcji Pro bez dopisku o wyłączonym AI", () => {
    renderTrialCard();

    const radio = proRadio();
    expect(radio).toBeEnabled();
    expect(visibleText(screen.getByTestId("plan-choice-price-pro"))).toBe(PRO_NET_TEXT);
    expect(screen.getByTestId("plan-choice-features-pro")).toBeInTheDocument();
    expect(screen.queryByTestId(AI_NOTE_PANEL)).toBeNull();
    expect(screen.queryByText(AI_DISABLED_MESSAGE)).toBeNull();
  });

  it("po wyborze Pro: kwota brutto Pro; bez zgody przycisk nieaktywny, po zgodzie aktywny i wysyła slug pro", () => {
    const onChangePlan = renderTrialCard();

    fireEvent.click(proRadio());
    expect(proRadio()).toBeChecked();
    expect(visibleText(screen.getByTestId("plan-price-gross"))).toBe(planPriceHeadline(PRO_PRICE));
    expect(screen.queryByTestId("panel-purchase-price-missing")).toBeNull();

    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    expect(button).toBeEnabled();

    fireEvent.click(button);
    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith("pro", TERMS_VERSION);
  });
});

describe("cennik przy włączonym AI: karta Pro 79 zł netto bez dopisku o wyłączonym AI", () => {
  beforeEach(() => {
    stubPlans();
  });

  it("katalog: Pro kosztuje 79 zł netto (założenie tej grupy)", () => {
    expect(PLANS.pro.priceMonthly).toBe(79);
  });

  async function expectProCard() {
    const card = await screen.findByTestId("plan-card-pro");
    expect(within(card).getByText("Pro")).toBeInTheDocument();
    expect(within(card).getByTestId("plan-price").textContent).toBe(PRO_NET_TEXT);
    expect(within(card).queryByTestId(AI_NOTE_SITE)).toBeNull();
    expect(card.textContent).not.toContain(AI_DISABLED_MESSAGE);
    expect(screen.queryByTestId(AI_NOTE_SITE)).toBeNull();
  }

  it("/pricing (PricingPlans, aiInPlanOpen = true)", async () => {
    render(<PricingPlans aiInPlanOpen />);
    await expectProCard();
  });

  it('/pricing (strona, AI_IN_PLAN = "on" na serwerze)', async () => {
    vi.stubEnv("AI_IN_PLAN", "on");
    render(<PricingPage />);
    await expectProCard();
  });

  it("strona główna, dawny /dla-salonow (DlaSalonowPricing, aiInPlanOpen = true)", async () => {
    render(<DlaSalonowPricing aiInPlanOpen />);
    await expectProCard();
  });
});
