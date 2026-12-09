/**
 * Panel subskrypcji: wiersz subskrypcji bez planu (plan = null, np. plan usunięty)
 * i zawiadomienie o zaległej płatności na stronie panelu.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import SubscriptionPage from "@/app/dashboard/subscription/page";
import { pastDueNoticeText } from "@/app/dashboard/subscription/_types";
import type { SubscriptionData } from "@/app/dashboard/subscription/_types";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const state = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock("@/app/dashboard/subscription/_hooks/use-subscription-data", () => ({
  useSubscriptionData: () => state.value,
}));
vi.mock("@/app/dashboard/subscription/_components/activation-toast", () => ({
  ActivationToast: () => null,
}));
vi.mock("@/app/dashboard/subscription/_components/payment-history-card", () => ({
  PaymentHistoryCard: () => null,
}));

function subscription(status: string): SubscriptionData {
  return {
    id: "sub-1",
    salonId: "salon-1",
    planId: "plan-gone",
    stripeSubscriptionId: "sub_test_1",
    stripeCustomerId: "cus_1",
    status,
    trialEndsAt: null,
    currentPeriodStart: "2026-11-19T12:00:00.000Z",
    currentPeriodEnd: "2026-12-19T12:00:00.000Z",
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    createdAt: "2026-10-19T12:00:00.000Z",
  };
}

function setState(overrides: Record<string, unknown>) {
  state.value = {
    subscription: null,
    plan: null,
    allPlans: {},
    scheduledPlan: null,
    access: null,
    purchaseBlockedUntil: null,
    aiTier: "none",
    loading: false,
    error: null,
    expirationData: null,
    cancelLoading: false,
    changePlanLoading: false,
    cancelDowngradeLoading: false,
    fetchSubscription: vi.fn(),
    handleCancel: vi.fn(),
    handleChangePlan: vi.fn(),
    handleCancelDowngrade: vi.fn(),
    setLoading: vi.fn(),
    ...overrides,
  };
}

describe("panel subskrypcji bez odczytanego planu", () => {
  it("pokazuje status, informację o braku planu i kontakt, bez przycisków", () => {
    setState({ subscription: subscription("active") });
    render(<SubscriptionPage />);

    expect(screen.getByTestId("plan-unreadable")).toBeInTheDocument();
    expect(screen.getAllByText(/Nie można odczytać planu/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Aktywna/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(SUPPORT_CONTACT))).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("past_due bez planu: pokazuje zawiadomienie o zaległej płatności", () => {
    setState({ subscription: subscription("past_due") });
    render(<SubscriptionPage />);

    expect(screen.getByText(pastDueNoticeText(null, null))).toBeInTheDocument();
  });
});

describe("zawiadomienie o zaległej płatności na stronie /dashboard/subscription", () => {
  it("past_due z planem: zawiadomienie widoczne na stronie", () => {
    setState({
      subscription: subscription("past_due"),
      plan: {
        id: "plan-gone",
        name: "Basic",
        slug: "basic",
        priceMonthly: "49.00",
        features: [],
        isActive: true,
      },
    });
    render(<SubscriptionPage />);

    expect(screen.getByText(pastDueNoticeText(null, null))).toBeInTheDocument();
  });
});
