/**
 * Zakup planu w panelu dla salonu bez subskrypcji (NoSubscription) i z
 * subskrypcją anulowaną (PlanActions) — jeden blok PanelPurchase (projekt
 * Ethana do #826, uwagi Ryana pkt 1–2).
 *
 * Dla obu stanów: kwota brutto nad polem zgody, bez zaznaczenia zgody przycisk
 * nieaktywny, po zgodzie onChangePlan(SOLD_PLAN_SLUG, wersja) raz, odmowa 409
 * TERMS_VERSION_MISMATCH odznacza zgodę, brak zdania o przepadających dniach
 * okresu próbnego, przy zamkniętym zakupie zdanie kontaktowe bez przycisku.
 * Anulowana z terminem odmowy nowego zakupu: data, bez przycisku i bez pola zgody.
 * W żadnym stanie panel nie prowadzi na /pricing.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { NoSubscription } from "@/app/dashboard/subscription/_components/no-subscription";
import { PRICE_MISSING_CONTACT_TEXT, PURCHASE_CLOSED_CONTACT_TEXT } from "@/app/dashboard/subscription/_components/panel-purchase";
import { PlanActions } from "@/app/dashboard/subscription/_components/plan-actions";
import { formatDate } from "@/app/dashboard/subscription/_types";
import type { ChangePlanHandler, PlanData, SubscriptionData } from "@/app/dashboard/subscription/_types";
import { PLANS } from "@/lib/constants";
import { TERMS_VERSION_MISMATCH_CODE, TRIAL_FORFEIT_ON_PURCHASE_TEXT } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { planPriceHeadline } from "@/lib/plan-price";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const flags = vi.hoisted(() => ({ purchaseOpen: true, real: false }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  flags.real = actual.isPlanPurchaseOpen();
  return { ...actual, isPlanPurchaseOpen: () => flags.purchaseOpen };
});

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

vi.stubEnv("TZ", "Europe/Warsaw");

afterAll(() => {
  vi.unstubAllEnvs();
});

const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const BUY_BUTTON = /Wykup subskrypcję/;
/** Cena planu w sprzedaży z PLANS (to samo źródło co seed listy planów). */
const SOLD_PRICE = PLANS[SOLD_PLAN_SLUG].priceMonthly.toFixed(2);

const soldPlan: PlanData = {
  id: "plan-sold",
  name: "Basic",
  slug: SOLD_PLAN_SLUG,
  priceMonthly: SOLD_PRICE,
  features: [],
  isActive: true,
};

function canceledSubscription(): SubscriptionData {
  return {
    id: "sub-row-1",
    salonId: "salon-1",
    planId: soldPlan.id,
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    status: "canceled",
    trialEndsAt: null,
    currentPeriodStart: "2026-10-01T00:00:00.000Z",
    currentPeriodEnd: "2026-11-01T00:00:00.000Z",
    canceledAt: "2026-10-15T00:00:00.000Z",
    scheduledPlanId: null,
    scheduledChangeAt: null,
    createdAt: "2026-09-01T00:00:00.000Z",
  };
}

type Renderer = (onChangePlan: ChangePlanHandler) => void;

const STATES: Array<[name: string, render: Renderer]> = [
  [
    "brak subskrypcji",
    (onChangePlan) =>
      render(<NoSubscription allPlans={{ [SOLD_PLAN_SLUG]: soldPlan }} aiTier="none" changePlanLoading={false} onChangePlan={onChangePlan} />),
  ],
  [
    "subskrypcja anulowana",
    (onChangePlan) =>
      render(
        <PlanActions
          subscription={canceledSubscription()}
          plan={soldPlan}
          allPlans={{ [SOLD_PLAN_SLUG]: soldPlan }}
          purchaseBlockedUntil={null}
          aiTier="none"
          changePlanLoading={false}
          cancelLoading={false}
          onChangePlan={onChangePlan}
          onCancel={vi.fn()}
          onRefresh={vi.fn()}
        />,
      ),
  ],
];

function noPricingLink() {
  expect(document.querySelector('a[href="/pricing"]')).toBeNull();
  expect(document.querySelector('a[href^="/pricing"]')).toBeNull();
}

beforeEach(() => {
  flags.purchaseOpen = true;
});

describe.each(STATES)("PanelPurchase — %s, zakup otwarty (atrapa)", (_name, renderState) => {
  it("kwota brutto z PLANS nad polem zgody, bez zdania o przepadających dniach okresu próbnego", () => {
    renderState(vi.fn().mockResolvedValue(null));

    const price = screen.getByTestId("plan-price-gross");
    expect(price.textContent).toBe(planPriceHeadline(SOLD_PRICE));
    const consent = screen.getByTestId("checkout-terms-consent");
    expect(price.compareDocumentPosition(consent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
    expect(screen.queryByText(TRIAL_FORFEIT_ON_PURCHASE_TEXT)).toBeNull();
    expect(screen.queryByText(/po okresie próbnym/)).toBeNull();
    noPricingLink();
  });

  it("bez zgody przycisk nieaktywny i nic nie wysyła", () => {
    const onChangePlan = vi.fn().mockResolvedValue(null);
    renderState(onChangePlan);

    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onChangePlan).not.toHaveBeenCalled();
  });

  it("po zgodzie klik woła onChangePlan raz z SOLD_PLAN_SLUG i wersją regulaminu", () => {
    const onChangePlan = vi.fn().mockResolvedValue(null);
    renderState(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith(SOLD_PLAN_SLUG, TERMS_VERSION);
  });

  it("409 TERMS_VERSION_MISMATCH: zgoda odznaczona, przycisk znów nieaktywny", async () => {
    const onChangePlan = vi.fn().mockResolvedValue(TERMS_VERSION_MISMATCH_CODE);
    renderState(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked());
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });

  it("inna odmowa niż wersja regulaminu: zgoda zostaje zaznaczona", async () => {
    const onChangePlan = vi.fn().mockResolvedValue("BILLING_DATA_MISSING");
    renderState(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(onChangePlan).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).toBeChecked();
  });
});

describe.each(STATES)("PanelPurchase — %s, zakup otwarty (wartość z modułu)", (_name, renderState) => {
  beforeEach(() => {
    flags.purchaseOpen = flags.real;
  });

  // Wyzwalacz: od PR5 zakup jest otwarty; zaczerwieni się po wycofaniu przełącznika.
  it("prawdziwy isPlanPurchaseOpen() zwraca true (zakup otwarty od PR5)", () => {
    expect(flags.real).toBe(true);
  });

  it("przycisk zakupu, pole zgody i kwota brutto, bez zdania kontaktowego", () => {
    renderState(vi.fn().mockResolvedValue(null));

    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeInTheDocument();
    expect(screen.getByTestId("checkout-terms-consent")).toBeInTheDocument();
    expect(screen.getByTestId("plan-price-gross")).toBeInTheDocument();
    expect(screen.queryByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeNull();
    noPricingLink();
  });
});

describe.each(STATES)("PanelPurchase — %s, zakup zamknięty (atrapa)", (_name, renderState) => {
  beforeEach(() => {
    flags.purchaseOpen = false;
  });

  it("zdanie kontaktowe, bez przycisku zakupu, pola zgody i kwoty brutto", () => {
    renderState(vi.fn());

    expect(screen.getByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: BUY_BUTTON })).toBeNull();
    expect(screen.queryByTestId("checkout-terms-consent")).toBeNull();
    expect(screen.queryByTestId("plan-price-gross")).toBeNull();
    noPricingLink();
  });
});

describe("PanelPurchase — brak subskrypcji, lista planów bez ceny", () => {
  it.each([undefined, "abc"])("cena %s: bez kwoty, zdanie z kontaktem, przycisk nieaktywny i nic nie wysyła", (price) => {
    const onChangePlan = vi.fn().mockResolvedValue(null);
    render(<NoSubscription allPlans={{ [SOLD_PLAN_SLUG]: { ...soldPlan, priceMonthly: price as string } }} aiTier="none" changePlanLoading={false} onChangePlan={onChangePlan} />);

    expect(screen.queryByTestId("plan-price-gross")).toBeNull();
    expect(screen.getByText(PRICE_MISSING_CONTACT_TEXT)).toBeInTheDocument();
    expect(PRICE_MISSING_CONTACT_TEXT).toContain(SUPPORT_CONTACT);
    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onChangePlan).not.toHaveBeenCalled();
  });
});

describe("PanelPurchase — anulowana z terminem odmowy nowego zakupu", () => {
  const BLOCKED_UNTIL = "2026-12-19T12:00:00.000Z";

  it("data nowego zakupu, bez przycisku zakupu, pola zgody i zdania kontaktowego", () => {
    render(
      <PlanActions
        subscription={canceledSubscription()}
        plan={soldPlan}
        allPlans={{ [SOLD_PLAN_SLUG]: soldPlan }}
        purchaseBlockedUntil={BLOCKED_UNTIL}
        aiTier="none"
        changePlanLoading={false}
        cancelLoading={false}
        onChangePlan={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText(`Nowy zakup będzie możliwy po ${formatDate(BLOCKED_UNTIL)}.`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: BUY_BUTTON })).toBeNull();
    expect(screen.queryByTestId("checkout-terms-consent")).toBeNull();
    expect(screen.queryByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeNull();
    noPricingLink();
  });
});

describe("PanelPurchase — okres próbny bez daty końca (PlanActions)", () => {
  it("blok zakupu bez zdania o przepadających dniach: dostęp liczy taki okres jako wygasły", () => {
    render(
      <PlanActions
        subscription={{ ...canceledSubscription(), status: "trialing", trialEndsAt: null, canceledAt: null }}
        plan={soldPlan}
        allPlans={{ [SOLD_PLAN_SLUG]: soldPlan }}
        purchaseBlockedUntil={null}
        aiTier="none"
        changePlanLoading={false}
        cancelLoading={false}
        onChangePlan={vi.fn()}
        onCancel={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByTestId("checkout-terms-consent")).toBeInTheDocument();
    expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
    expect(screen.queryByText(TRIAL_FORFEIT_ON_PURCHASE_TEXT)).toBeNull();
  });
});
