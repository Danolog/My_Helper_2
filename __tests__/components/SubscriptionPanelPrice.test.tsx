/**
 * Cena planu w panelu subskrypcji (decyzja 08.12).
 * Karta planu (nagłówek, „Cena po okresie próbnym”/„Kwota”, zaplanowane
 * obniżenie): cena netto z gwiazdką przez PlanNetPriceHeadline i jeden przypis
 * „* Ceny netto. Do ceny doliczamy 23% VAT.” na dole karty.
 * Zakup (komunikat okresu próbnego z wyborem planu i polem zgody): ceny przy
 * wyborze netto z gwiazdką (ten sam przypis karty), kwota zakupu brutto
 * z dopiskiem netto i VAT przez PlanPriceHeadline. Bez „PLN”.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import type {
  AllPlansMap,
  PlanData,
  ScheduledPlanData,
  SubscriptionData,
} from "@/app/dashboard/subscription/_types";

const flags = vi.hoisted(() => ({ purchaseOpen: true, withPro: true }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => flags.purchaseOpen };
});

vi.mock("@/lib/plan-catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-catalog")>();
  return {
    ...actual,
    isPlanOnSale: (slug: unknown) =>
      flags.withPro && slug === "pro" ? true : actual.isPlanOnSale(slug),
  };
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

const DAY_MS = 24 * 60 * 60 * 1000;
const FOOTNOTE = "* Ceny netto. Do ceny doliczamy 23% VAT.";
const FORBIDDEN = /PLN/;
const BASIC_PRICE = "60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)";
const PRO_PRICE = "97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)";
const BASIC_NET = "49 zł* / miesiąc";
const PRO_NET = "79 zł* / miesiąc";

const basic: PlanData = {
  id: "plan-basic",
  name: "Basic",
  slug: "basic",
  priceMonthly: "49.00",
  features: ["Kalendarz"],
  isActive: true,
};
const pro: PlanData = {
  id: "plan-pro",
  name: "Pro",
  slug: "pro",
  priceMonthly: "79.00",
  features: ["Wszystko z planu Basic", "Asystent"],
  isActive: true,
};

function subscription(overrides: Partial<SubscriptionData> = {}): SubscriptionData {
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
    ...overrides,
  };
}

function renderCard(
  sub: SubscriptionData,
  plan: PlanData,
  allPlans: AllPlansMap,
  scheduledPlan: ScheduledPlanData = null,
) {
  return render(
    <CurrentPlanCard
      subscription={sub}
      plan={plan}
      allPlans={allPlans}
      scheduledPlan={scheduledPlan}
      access={null}
      purchaseBlockedUntil={null}
      aiTier="none"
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

/** Tekst widoczny na ekranie: bez elementów sr-only. */
function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

beforeEach(() => {
  flags.purchaseOpen = true;
  flags.withPro = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CurrentPlanCard — ceny karty netto z gwiazdką, kwota zakupu brutto", () => {
  it("Basic w okresie próbnym, zakup otwarty: ceny karty „49 zł* / miesiąc”, przy przycisku zakupu brutto; jeden przypis o cenach netto", () => {
    renderCard(subscription(), basic, { basic });

    const prices = screen.getAllByTestId("plan-price");
    // Nagłówek karty i „Cena po okresie próbnym”.
    expect(prices).toHaveLength(2);
    for (const price of prices) {
      expect(visibleText(price)).toBe(BASIC_NET);
    }
    // Komunikat okresu próbnego z polem zgody i przyciskiem zakupu: kwota brutto.
    const trialNotice = screen.getByTestId("trial-notice");
    expect(within(trialNotice).queryByTestId("plan-price")).toBeNull();
    expect(visibleText(within(trialNotice).getByTestId("plan-price-gross"))).toBe(BASIC_PRICE);
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
    // Przypis stoi na dole karty, za cenami z gwiazdką.
    const footnote = screen.getByTestId("plan-price-footnote");
    for (const price of prices) {
      expect(price.compareDocumentPosition(footnote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("zakup zamknięty: komunikat okresu próbnego bez kwoty brutto, ceny netto i przypis karty zostają", () => {
    flags.purchaseOpen = false;
    renderCard(subscription(), basic, { basic });

    expect(within(screen.getByTestId("trial-notice")).queryByTestId("plan-price-gross")).toBeNull();
    expect(screen.queryByTestId("plan-price-gross")).toBeNull();
    expect(screen.getAllByTestId("plan-price")).toHaveLength(2);
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
  });

  it("brak „PLN” i ceny netto bez gwiazdki ani dopisku w karcie", () => {
    renderCard(subscription(), basic, { basic });
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
    expect(document.body.textContent).not.toMatch(/\b49 zł(?!\*| netto)/);
  });

  it("aktywna subskrypcja (bez okresu próbnego): „Kwota” brutto z dopiskiem netto i VAT, nagłówek netto z gwiazdką", () => {
    renderCard(
      subscription({ status: "active", trialEndsAt: null, currentPeriodEnd: "2026-12-31T00:00:00.000Z" }),
      basic,
      { basic },
    );
    expect(screen.getAllByTestId("plan-price").map(visibleText)).toEqual([BASIC_NET]);
    expect(visibleText(screen.getByTestId("plan-price-gross"))).toBe(BASIC_PRICE);
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
  });

  it("Pro z zaplanowanym obniżeniem: cena planu docelowego netto z gwiazdką, bez „PLN”", () => {
    renderCard(
      subscription({
        status: "active",
        planId: pro.id,
        trialEndsAt: null,
        currentPeriodEnd: "2026-12-31T00:00:00.000Z",
        scheduledPlanId: basic.id,
        scheduledChangeAt: "2026-12-31T00:00:00.000Z",
      }),
      pro,
      { basic, pro },
      {
        id: basic.id,
        name: basic.name,
        slug: basic.slug,
        priceMonthly: basic.priceMonthly,
        features: basic.features,
      },
    );

    const visible = screen.getAllByTestId("plan-price").map(visibleText);
    expect(visible).toContain(BASIC_NET);
    expect(visible).toContain(PRO_NET);
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
    const notice = screen.getByText(/Twój plan zostanie zmieniony na/);
    expect(visibleText(notice)).toContain(`na Basic za ${BASIC_NET} dnia`);
  });
});

describe("CurrentPlanCard — wybór planu przy zakupie w okresie próbnym", () => {
  it("ceny przy wyborze planu netto z gwiazdką (przypis karty), kwota zakupu brutto wybranego planu, bez „PLN”", async () => {
    const user = userEvent.setup();
    renderCard(subscription(), basic, { basic, pro });

    const trialNotice = screen.getByTestId("trial-notice");
    expect(visibleText(within(trialNotice).getByTestId("plan-choice-price-basic"))).toBe(BASIC_NET);
    expect(visibleText(within(trialNotice).getByTestId("plan-choice-price-pro"))).toBe(PRO_NET);
    expect(visibleText(within(trialNotice).getByTestId("plan-price-gross"))).toBe(BASIC_PRICE);

    await user.click(within(trialNotice).getByRole("radio", { name: /^Pro\b/ }));
    expect(visibleText(within(trialNotice).getByTestId("plan-price-gross"))).toBe(PRO_PRICE);
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(screen.queryByTestId("plan-price-gross-footnote")).toBeNull();
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });
});
