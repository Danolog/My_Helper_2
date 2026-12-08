/**
 * Cena planu w panelu subskrypcji: karta planu (nagłówek, „Cena po okresie
 * próbnym”, komunikat okresu próbnego, zaplanowane obniżenie) i okna zmiany
 * planu. Wszędzie kwota brutto z dopiskiem netto i VAT przez PlanPriceHeadline,
 * przypis o cenach brutto w tej samej karcie lub w tym samym oknie, bez „PLN”.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import { PlanActions } from "@/app/dashboard/subscription/_components/plan-actions";
import type {
  AllPlansMap,
  PlanData,
  ScheduledPlanData,
  SubscriptionData,
} from "@/app/dashboard/subscription/_types";
import { logger } from "@/lib/logger";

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
const FOOTNOTE = "Ceny brutto, zawierają 23% VAT.";
const FORBIDDEN = /PLN/;
const BASIC_PRICE = "60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)";
const PRO_PRICE = "97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)";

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

/**
 * Okna zmiany planu: przejście na Pro tylko w okresie próbnym (opłacony Basic
 * dostaje adres kontaktowy), obniżenie Pro → Basic tylko dla opłaconej subskrypcji.
 */
function renderActions(plan: PlanData, allPlans: AllPlansMap) {
  const status = plan.slug === "pro" ? "active" : "trialing";
  render(
    <PlanActions
      subscription={subscription({ status, currentPeriodEnd: "2026-12-31T00:00:00.000Z" })}
      plan={plan}
      allPlans={allPlans}
      purchaseBlockedUntil={null}
      aiTier="none"
      changePlanLoading={false}
      downgradeLoading={false}
      cancelLoading={false}
      onChangePlan={vi.fn()}
      onDowngrade={vi.fn()}
      onCancel={vi.fn()}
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

describe("CurrentPlanCard — cena brutto z dopiskiem netto i jeden przypis", () => {
  it("Basic w okresie próbnym, zakup otwarty: każda cena to „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)”, w tym w komunikacie okresu próbnego; jeden przypis", () => {
    renderCard(subscription(), basic, { basic });

    const prices = screen.getAllByTestId("plan-price");
    // Nagłówek karty, „Cena po okresie próbnym” i komunikat okresu próbnego.
    expect(prices).toHaveLength(3);
    for (const price of prices) {
      expect(visibleText(price)).toBe(BASIC_PRICE);
    }
    const trialNotice = screen.getByTestId("trial-notice");
    expect(within(trialNotice).getByTestId("plan-price")).toBeInTheDocument();
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
  });

  it("zakup zamknięty: komunikat okresu próbnego bez ceny, przypis do ceny karty zostaje", () => {
    flags.purchaseOpen = false;
    renderCard(subscription(), basic, { basic });

    expect(within(screen.getByTestId("trial-notice")).queryByTestId("plan-price")).toBeNull();
    expect(screen.getAllByTestId("plan-price")).toHaveLength(2);
    expect(screen.getByTestId("plan-price-footnote")).toBeInTheDocument();
  });

  it("brak „PLN” i ceny bez dopisku netto w karcie", () => {
    renderCard(subscription(), basic, { basic });
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
    expect(document.body.textContent).not.toMatch(/\b49 zł(?! netto)/);
  });

  it("Pro z zaplanowanym obniżeniem: cena planu docelowego brutto z dopiskiem netto, bez „PLN”", () => {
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
    expect(visible).toContain(BASIC_PRICE);
    expect(visible).toContain(PRO_PRICE);
    expect(screen.getByTestId("plan-price-footnote")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
    // Komunikat zaplanowanego obniżenia: cena z dopiskiem w nawiasie, bez drugiego nawiasu wokół.
    const notice = screen.getByText(/Twój plan zostanie zmieniony na/);
    expect(visibleText(notice)).toContain(`na Basic za ${BASIC_PRICE} dnia`);
    expect(notice.textContent).not.toContain("))");
    expect(notice.textContent).not.toContain("((");
  });
});

describe("PlanActions — ceny w oknach zmiany planu", () => {
  it("upgrade Basic → Pro: obecny 60,27, nowy 97,17, różnica +36,90 brutto (30 netto), przypis w oknie, bez „PLN”", async () => {
    const user = userEvent.setup();
    renderActions(basic, { basic, pro });

    await user.click(screen.getByRole("button", { name: "Zmień na Pro" }));
    const dialog = await screen.findByRole("alertdialog");

    expect(visibleText(within(dialog).getByTestId("plan-price-current"))).toBe(BASIC_PRICE);
    expect(visibleText(within(dialog).getByTestId("plan-price-new"))).toBe(PRO_PRICE);
    expect(visibleText(within(dialog).getByTestId("plan-price-difference"))).toBe("36,90 zł/miesiąc brutto (30 zł netto + 23% VAT)");
    expect(dialog.textContent).toContain("+36,90 zł/miesiąc");
    expect(within(dialog).getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
    expect(dialog.textContent).not.toMatch(FORBIDDEN);
  });

  it("upgrade bez wiersza Pro na liście: cena Pro z kodu (PLANS), brutto z dopiskiem i przypisem", async () => {
    const user = userEvent.setup();
    renderActions(basic, { basic });

    await user.click(screen.getByRole("button", { name: "Zmień na Pro" }));
    const dialog = await screen.findByRole("alertdialog");

    expect(visibleText(within(dialog).getByTestId("plan-price-new"))).toMatch(/^\d+,\d{2} zł\/miesiąc brutto \(\d+ zł netto \+ 23% VAT\)$/);
    expect(within(dialog).getByTestId("plan-price-footnote")).toBeInTheDocument();
  });

  it("upgrade z planu droższego niż Pro: bez wiersza różnicy zamiast ujemnej kwoty", async () => {
    const user = userEvent.setup();
    renderActions({ ...basic, priceMonthly: "99.00" }, { basic, pro });

    await user.click(screen.getByRole("button", { name: "Zmień na Pro" }));
    const dialog = await screen.findByRole("alertdialog");

    expect(within(dialog).queryByTestId("plan-price-difference")).toBeNull();
    // Bez pola zgody: wersja regulaminu to data (np. 2026-12-09), nie kwota.
    const withoutConsent = dialog.cloneNode(true) as HTMLElement;
    const consentField = withoutConsent.querySelector('[data-testid="checkout-terms-consent"]');
    // Pole zgody musi być w oknie: bez niego usunięcie niczego nie sprawdza.
    expect(consentField).not.toBeNull();
    consentField!.remove();
    expect(withoutConsent.textContent).not.toMatch(/-\d/);
  });

  it("obniżenie Pro → Basic: obecny 97,17, nowy 60,27, oszczędność 36,90 brutto, przypis w oknie, bez „PLN”", async () => {
    const user = userEvent.setup();
    renderActions(pro, { basic, pro });

    await user.click(screen.getByRole("button", { name: "Zmień na Basic" }));
    const dialog = await screen.findByRole("alertdialog");

    expect(visibleText(within(dialog).getByTestId("plan-price-current"))).toBe(PRO_PRICE);
    expect(visibleText(within(dialog).getByTestId("plan-price-new"))).toBe(BASIC_PRICE);
    expect(visibleText(within(dialog).getByTestId("plan-price-difference"))).toBe("36,90 zł/miesiąc brutto (30 zł netto + 23% VAT)");
    expect(within(dialog).getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
    expect(dialog.textContent).not.toMatch(FORBIDDEN);
  });

  it("upgrade przy cenie obecnego planu w złym formacie: okno się otwiera, bez kwoty obecnego planu i wiersza różnicy, ostrzeżenie w logu", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const user = userEvent.setup();
    renderActions({ ...basic, priceMonthly: "49,00" }, { basic, pro });

    await user.click(screen.getByRole("button", { name: "Zmień na Pro" }));
    const dialog = await screen.findByRole("alertdialog");

    expect(within(dialog).queryByTestId("plan-price-current")).toBeNull();
    expect(within(dialog).queryByTestId("plan-price-difference")).toBeNull();
    expect(visibleText(within(dialog).getByTestId("plan-price-new"))).toBe(PRO_PRICE);
    expect(within(dialog).getByRole("button", { name: "Potwierdź upgrade do Pro" })).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      "Nieprawidłowa cena planu w oknie zmiany planu",
      expect.objectContaining({ dialog: "upgrade", plan: "basic", price: "49,00" })
    );
  });

  it("obniżenie przy cenie Basic w złym formacie: okno się otwiera, bez kwoty nowego planu i wiersza oszczędności, ostrzeżenie w logu", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const user = userEvent.setup();
    renderActions(pro, { basic: { ...basic, priceMonthly: "abc" }, pro });

    await user.click(screen.getByRole("button", { name: "Zmień na Basic" }));
    const dialog = await screen.findByRole("alertdialog");

    expect(visibleText(within(dialog).getByTestId("plan-price-current"))).toBe(PRO_PRICE);
    expect(within(dialog).queryByTestId("plan-price-new")).toBeNull();
    expect(within(dialog).queryByTestId("plan-price-difference")).toBeNull();
    expect(within(dialog).getByTestId("plan-price-footnote")).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      "Nieprawidłowa cena planu w oknie zmiany planu",
      expect.objectContaining({ dialog: "downgrade", plan: "basic", price: "abc" })
    );
  });

  it("poprawne ceny: brak ostrzeżenia w logu", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const user = userEvent.setup();
    renderActions(basic, { basic, pro });

    await user.click(screen.getByRole("button", { name: "Zmień na Pro" }));
    await screen.findByRole("alertdialog");

    expect(warn).not.toHaveBeenCalled();
  });
});
