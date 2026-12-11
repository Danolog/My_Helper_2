/**
 * Rabat pilotażowy w panelu subskrypcji (teksty prawne pilotażu, §3):
 * - karta planu w czasie pilotażu: zdanie o pilotażu i cenach po nim zamiast
 *   zdania o okresie próbnym (§3.1);
 * - okno zakupu: kwota po rabacie z ceną od 7. opłaty (§3.2), dopisek o cenie
 *   z rabatem w polu zgody (§3.3), w trakcie pilotażu zdanie o przepadających
 *   dniach pilotażu (§3.4);
 * - bez rabatu z serwera (`pilotDiscount` null) — zwykłe teksty (§3.5).
 * Oferta rabatu pochodzi wyłącznie z odpowiedzi serwera (`parsePilotDiscount`).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PilotDiscountProvider,
  parsePilotDiscount,
  pilotOfferRunning,
  type PilotDiscountOffer,
} from "@/app/dashboard/subscription/_components/pilot-discount";
import { TrialNotice } from "@/app/dashboard/subscription/_components/trial-notice";
import type { AllPlansMap, PlanData, SubscriptionData } from "@/app/dashboard/subscription/_types";
import {
  PILOT_DISCOUNT_CONSENT_TEXT,
  PILOT_FORFEIT_ON_PURCHASE_TEXT,
  TRIAL_FORFEIT_ON_PURCHASE_TEXT,
} from "@/lib/legal/checkout-consent";
import { pilotDiscountDeadlineText, pilotPriceHeadline, pilotTrialNoticeText, planPriceHeadline } from "@/lib/plan-price";

const flags = vi.hoisted(() => ({ purchaseOpen: true }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => flags.purchaseOpen };
});

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.stubEnv("TZ", "Europe/Warsaw");

afterAll(() => {
  vi.unstubAllEnvs();
});

const DAY_MS = 24 * 60 * 60 * 1000;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;

function plan(slug: "basic" | "pro", price: string): PlanData {
  return { id: `plan-${slug}`, name: slug === "pro" ? "Pro" : "Basic", slug, priceMonthly: price, features: [], isActive: true };
}

const ALL_PLANS: AllPlansMap = { basic: plan("basic", "49.00"), pro: plan("pro", "79.00") };

function trialSubscription(trialEndsAt: Date): SubscriptionData {
  return {
    id: "sub-row-1",
    salonId: "salon-1",
    planId: "plan-basic",
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    status: "trialing",
    trialEndsAt: trialEndsAt.toISOString(),
    currentPeriodStart: null,
    currentPeriodEnd: null,
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    createdAt: new Date(Date.now() - 30 * DAY_MS).toISOString(),
  };
}

function renderNotice(subscription: SubscriptionData, offer: PilotDiscountOffer | null, aiTier: "full" | "cheap" | "none" = "full") {
  render(
    <PilotDiscountProvider value={offer}>
      <TrialNotice
        subscription={subscription}
        plan={ALL_PLANS.basic!}
        allPlans={ALL_PLANS}
        aiTier={aiTier}
        changePlanLoading={false}
        onChangePlan={vi.fn().mockResolvedValue(null)}
      />
    </PilotDiscountProvider>,
  );
}

beforeEach(() => {
  flags.purchaseOpen = true;
});

describe("parsePilotDiscount — oferta tylko z odpowiedzi serwera z prawem do rabatu", () => {
  const OK = { eligible: true, pilotEndsAt: "2027-02-10T22:59:59.999Z", until: "2027-03-12T22:59:59.999Z" };

  it("eligible true z datami → oferta", () => {
    expect(parsePilotDiscount(OK)).toEqual({ pilotEndsAt: OK.pilotEndsAt, until: OK.until });
  });

  it.each([
    ["brak pola", undefined],
    ["null", null],
    ["eligible false", { ...OK, eligible: false }],
    ["eligible jako tekst", { ...OK, eligible: "true" }],
    ["brak daty końca pilotażu", { ...OK, pilotEndsAt: null }],
    ["zła data okna", { ...OK, until: "jutro" }],
  ])("%s → null (zwykłe ceny)", (_n, value) => {
    expect(parsePilotDiscount(value)).toBeNull();
  });

  it("pilotOfferRunning: do końca pilotażu wyłącznie, bez oferty false", () => {
    const offer = { pilotEndsAt: "2027-02-10T22:59:59.999Z", until: "2027-03-12T22:59:59.999Z" };
    expect(pilotOfferRunning(offer, new Date("2027-02-10T22:59:59.998Z"))).toBe(true);
    expect(pilotOfferRunning(offer, new Date("2027-02-10T22:59:59.999Z"))).toBe(false);
    expect(pilotOfferRunning(null)).toBe(false);
  });
});

describe("TrialNotice z rabatem pilotażowym — pilotaż trwa", () => {
  const pilotEnd = new Date(Date.now() + 20 * DAY_MS);
  const offer = { pilotEndsAt: pilotEnd.toISOString(), until: new Date(pilotEnd.getTime() + 30 * DAY_MS).toISOString() };

  it("karta: zdanie o pilotażu z datą końca (zegar salonu) zamiast zdania o okresie próbnym (§3.1)", () => {
    renderNotice(trialSubscription(pilotEnd), offer);
    const endText = pilotEnd.toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });
    expect(screen.getByText(pilotTrialNoticeText(endText, true))).toBeInTheDocument();
    expect(screen.queryByText(/w okresie próbnym. Okres próbny kończy się/)).toBeNull();
  });

  it("bez pełnego AI (aiTier cheap/none): zdanie o pilotażu bez „z pełnym AI”", () => {
    for (const tier of ["cheap", "none"] as const) {
      renderNotice(trialSubscription(pilotEnd), offer, tier);
      const endText = pilotEnd.toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });
      expect(screen.getByText(pilotTrialNoticeText(endText, false))).toBeInTheDocument();
      expect(screen.queryByText(/z pełnym AI/)).toBeNull();
      cleanup();
    }
  });

  it("termin rabatu w oknie zakupu: data końca okna na zegarze salonu", () => {
    renderNotice(trialSubscription(pilotEnd), offer);
    const untilText = new Date(offer.until).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });
    expect(screen.getByTestId("panel-purchase-pilot-deadline").textContent).toBe(pilotDiscountDeadlineText(untilText));
  });

  it("okno zakupu: kwota po rabacie z ceną od 7. opłaty (§3.2), dopisek w zgodzie (§3.3), dni pilotażu (§3.4)", () => {
    renderNotice(trialSubscription(pilotEnd), offer);
    expect(screen.getByTestId("plan-price-pilot").textContent).toBe(pilotPriceHeadline("49.00"));
    expect(screen.queryByTestId("plan-price-gross")).toBeNull();
    expect(screen.getByTestId("checkout-pilot-discount-consent").textContent).toBe(PILOT_DISCOUNT_CONSENT_TEXT);
    expect(screen.getByTestId("checkout-trial-forfeit").textContent).toBe(PILOT_FORFEIT_ON_PURCHASE_TEXT);
  });

  it("wybór Pro: kwota po rabacie Pro; zmiana planu czyści zgodę (zmienia się kwota)", () => {
    renderNotice(trialSubscription(pilotEnd), offer);
    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("radio", { name: /Pro/ }));
    expect(screen.getByTestId("plan-price-pilot").textContent).toBe(pilotPriceHeadline("79.00"));
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked();
  });
});

describe("TrialNotice z rabatem pilotażowym — pilotaż zakończony, okno rabatu trwa", () => {
  it("okres próbny wygasł (tylko odczyt): kwota po rabacie i dopisek w zgodzie, bez zdania o przepadających dniach", () => {
    const pilotEnd = new Date(Date.now() - 5 * DAY_MS);
    renderNotice(trialSubscription(pilotEnd), {
      pilotEndsAt: pilotEnd.toISOString(),
      until: new Date(pilotEnd.getTime() + 30 * DAY_MS).toISOString(),
    });
    expect(screen.getByTestId("plan-price-pilot").textContent).toBe(pilotPriceHeadline("49.00"));
    expect(screen.getByTestId("checkout-pilot-discount-consent")).toBeInTheDocument();
    expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
    expect(screen.queryByText(/^Pilotaż: do/)).toBeNull();
    const untilText = new Date(pilotEnd.getTime() + 30 * DAY_MS).toLocaleDateString("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });
    expect(screen.getByTestId("panel-purchase-pilot-deadline").textContent).toBe(pilotDiscountDeadlineText(untilText));
  });

  it("pilotaż wyłączony przy trwającym okresie próbnym: zwykłe zdanie o dniach okresu próbnego, kwota po rabacie", () => {
    const pilotEnd = new Date(Date.now() - DAY_MS);
    renderNotice(trialSubscription(new Date(Date.now() + 10 * DAY_MS)), {
      pilotEndsAt: pilotEnd.toISOString(),
      until: new Date(pilotEnd.getTime() + 30 * DAY_MS).toISOString(),
    });
    expect(screen.getByTestId("checkout-trial-forfeit").textContent).toBe(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
    expect(screen.getByTestId("plan-price-pilot")).toBeInTheDocument();
    expect(screen.queryByText(/^Pilotaż: do/)).toBeNull();
  });
});

describe("TrialNotice bez rabatu z serwera (§3.5)", () => {
  it("zwykła kwota, zgoda bez dopisku, zdanie o dniach okresu próbnego", () => {
    renderNotice(trialSubscription(new Date(Date.now() + 10 * DAY_MS)), null);
    expect(screen.getByTestId("plan-price-gross").textContent).toBe(planPriceHeadline("49.00"));
    expect(screen.queryByTestId("plan-price-pilot")).toBeNull();
    expect(screen.queryByTestId("checkout-pilot-discount-consent")).toBeNull();
    expect(screen.getByTestId("checkout-trial-forfeit").textContent).toBe(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
    expect(screen.queryByText(/^Pilotaż: do/)).toBeNull();
    expect(screen.queryByTestId("panel-purchase-pilot-deadline")).toBeNull();
    expect(screen.queryByText(/przysługuje przy zakupie/)).toBeNull();
  });
});
