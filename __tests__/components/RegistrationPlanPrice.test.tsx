/**
 * Cena planu przy rejestracji (wybór planu, dane konta, potwierdzenie):
 * „49 zł/miesiąc*” przez wspólny PlanPriceHeadline, przypis „*ceny netto”
 * w tym samym kroku, bez stawki VAT, kwoty brutto i „PLN”. Przy zamkniętym
 * zakupie (`isPlanPurchaseOpen()`) dane konta i potwierdzenie mają pod ceną
 * zdanie o braku opłat (`PURCHASE_CLOSED_NO_CHARGE_TEXT`): wejście z `?plan=`
 * pomija krok wyboru planu, który to zdanie już ma.
 *
 * Atrapa @/lib/features przepuszcza prawdziwy moduł, a isPlanPurchaseOpen()
 * czyta z przełącznika (domyślnie wartość z prawdziwego modułu).
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { StepAccountDetails } from "@/components/auth/_components/StepAccountDetails";
import { StepConfirmation } from "@/components/auth/_components/StepConfirmation";
import { StepPlanSelection } from "@/components/auth/_components/StepPlanSelection";
import type { Plan } from "@/components/auth/_hooks/use-registration";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT } from "@/lib/features";

const hoisted = vi.hoisted(() => ({
  purchaseOpen: { real: false, current: false },
}));

vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  hoisted.purchaseOpen.real = actual.isPlanPurchaseOpen();
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
  return {
    ...actual,
    isPlanPurchaseOpen: () => hoisted.purchaseOpen.current,
  };
});

afterEach(() => {
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
});

vi.mock("@/lib/auth-client", () => ({ sendVerificationEmail: vi.fn() }));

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

const basicPlan: Plan = {
  id: "p1",
  name: "Basic",
  slug: "basic",
  priceMonthly: "49.00",
  features: ["Kalendarz"],
  isActive: true,
};
const proPlan: Plan = {
  id: "p2",
  name: "Pro",
  slug: "pro",
  priceMonthly: "79.00",
  features: ["Asystent"],
  isActive: true,
};

const FOOTNOTE = "*ceny netto";
const FORBIDDEN = /VAT|brutto|PLN|%/;

/** Tekst widoczny na ekranie: bez elementów sr-only. */
function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

function renderPlanSelection(basic: Plan | undefined, pro: Plan | undefined) {
  render(
    <StepPlanSelection
      selectedPlan={null}
      plansLoading={false}
      basicPlan={basic}
      proPlan={pro}
      onSelectPlan={vi.fn()}
      onContinue={vi.fn()}
    />,
  );
}

function renderAccountDetails(plan: Plan | undefined) {
  render(
    <StepAccountDetails
      selectedPlan={plan?.slug ?? null}
      selectedPlanData={plan}
      name=""
      email=""
      password=""
      confirmPassword=""
      error=""
      fieldErrors={{}}
      isPending={false}
      wasRecovered={false}
      legalForm={null}
      legalChecks={{} as never}
      legalAcceptanceComplete={true}
      onLegalChecksChange={vi.fn()}
      onNameChange={vi.fn()}
      onEmailChange={vi.fn()}
      onPasswordChange={vi.fn()}
      onConfirmPasswordChange={vi.fn()}
      onClearFieldError={vi.fn()}
      onBack={vi.fn()}
      onSubmit={vi.fn()}
      onRestore={vi.fn()}
      onDismissRecovery={vi.fn()}
    />,
  );
}

function renderConfirmation(plan: Plan | undefined) {
  render(
    <StepConfirmation
      email="jan@example.com"
      selectedPlan={plan?.slug ?? null}
      selectedPlanData={plan}
      onNavigateToDashboard={vi.fn()}
      onSetError={vi.fn()}
    />,
  );
}

describe("StepPlanSelection — cena na kartach planów", () => {
  it("Basic i Pro: „49 zł/miesiąc*” i „79 zł/miesiąc*”, jeden przypis „*ceny netto”", () => {
    renderPlanSelection(basicPlan, proPlan);

    expect(visibleText(screen.getByTestId("plan-price-basic"))).toBe("49 zł/miesiąc*");
    expect(visibleText(screen.getByTestId("plan-price-pro"))).toBe("79 zł/miesiąc*");
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
  });

  it("cena Pro dla czytnika ekranu ma „netto”", () => {
    renderPlanSelection(basicPlan, proPlan);
    expect(screen.getByTestId("plan-price-pro")).toHaveTextContent(/netto/);
  });

  it("brak stawki VAT, kwoty brutto i „PLN” na stronie", () => {
    renderPlanSelection(basicPlan, proPlan);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });

  it("sam Basic (Pro poza sprzedażą): cena i przypis są", () => {
    renderPlanSelection(basicPlan, undefined);

    expect(visibleText(screen.getByTestId("plan-price-basic"))).toBe("49 zł/miesiąc*");
    expect(screen.queryByTestId("plan-price-pro")).toBeNull();
    expect(screen.getByTestId("plan-price-footnote")).toBeInTheDocument();
  });

  it("brak planów: bez ceny i bez osieroconego przypisu", () => {
    renderPlanSelection(undefined, undefined);

    expect(screen.queryByTestId("plan-price-basic")).toBeNull();
    expect(screen.queryByTestId("plan-price-footnote")).toBeNull();
  });

  it("ładowanie planów: bez ceny i przypisu", () => {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={true}
        basicPlan={basicPlan}
        proPlan={proPlan}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("plan-price-footnote")).toBeNull();
  });
});

describe("StepAccountDetails — cena wybranego planu", () => {
  it("Pro: „79 zł/miesiąc*” i przypis, bez VAT", () => {
    renderAccountDetails(proPlan);

    expect(visibleText(screen.getByTestId("plan-price"))).toBe("79 zł/miesiąc*");
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });

  it("bez wybranego planu: bez ceny i przypisu", () => {
    renderAccountDetails(undefined);

    expect(screen.queryByTestId("plan-price")).toBeNull();
    expect(screen.queryByTestId("plan-price-footnote")).toBeNull();
  });
});

describe("StepConfirmation — cena wybranego planu", () => {
  it("Basic: „49 zł/miesiąc*” i przypis, bez VAT", () => {
    renderConfirmation(basicPlan);

    expect(visibleText(screen.getByTestId("plan-price"))).toBe("49 zł/miesiąc*");
    expect(screen.getByTestId("plan-price-footnote")).toHaveTextContent(FOOTNOTE);
    expect(document.body.textContent).not.toMatch(FORBIDDEN);
  });

  it("bez wybranego planu: bez ceny i przypisu", () => {
    renderConfirmation(undefined);

    expect(screen.queryByTestId("plan-price")).toBeNull();
    expect(screen.queryByTestId("plan-price-footnote")).toBeNull();
  });
});

describe("zdanie o braku opłat przy cenie (wejście z ?plan= pomija wybór planu)", () => {
  it("prawdziwy isPlanPurchaseOpen() zwraca false", () => {
    expect(hoisted.purchaseOpen.real).toBe(false);
  });

  it.each([
    ["StepAccountDetails", renderAccountDetails],
    ["StepConfirmation", renderConfirmation],
  ] as const)("%s, zakup zamknięty: zdanie PURCHASE_CLOSED_NO_CHARGE_TEXT pod ceną Pro", (_name, renderStep) => {
    renderStep(proPlan);

    expect(screen.getByTestId("plan-purchase-closed-note")).toHaveTextContent(PURCHASE_CLOSED_NO_CHARGE_TEXT);
  });

  it.each([
    ["StepAccountDetails", renderAccountDetails],
    ["StepConfirmation", renderConfirmation],
  ] as const)("%s, bez wybranego planu: bez zdania o braku opłat", (_name, renderStep) => {
    renderStep(undefined);

    expect(screen.queryByTestId("plan-purchase-closed-note")).toBeNull();
  });

  it.each([
    ["StepAccountDetails", renderAccountDetails],
    ["StepConfirmation", renderConfirmation],
  ] as const)("%s, zakup otwarty (atrapa): bez zdania o braku opłat", (_name, renderStep) => {
    hoisted.purchaseOpen.current = true;
    renderStep(basicPlan);

    expect(screen.getByTestId("plan-price-footnote")).toBeInTheDocument();
    expect(screen.queryByTestId("plan-purchase-closed-note")).toBeNull();
  });
});
