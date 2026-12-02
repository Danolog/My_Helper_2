/**
 * Krok wyboru planu przy rejestracji: stan listy planów i zdanie o opłatach.
 *
 * - Błąd pobrania planów (`plansError`): zamiast pustego kroku bez kart
 *   i z nieaktywnym „Dalej” — komunikat i przycisk „Spróbuj ponownie”, który
 *   woła `onRetryPlans`. Bez błędu tego bloku nie ma.
 * - Zakup planu zamknięty (`isPlanPurchaseOpen()` false): pod przypisem
 *   „*ceny netto” to samo zdanie co na /pricing
 *   (`PURCHASE_CLOSED_NO_CHARGE_TEXT`); przy otwartym zakupie go nie ma.
 *
 * Atrapa @/lib/features przepuszcza prawdziwy moduł, a isPlanPurchaseOpen()
 * czyta przełącznik (domyślnie wartość z prawdziwego modułu).
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepPlanSelection } from "@/components/auth/_components/StepPlanSelection";
import { PLANS_FETCH_ERROR, type Plan } from "@/components/auth/_hooks/use-registration";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT } from "@/lib/features";
import { PLAN_FEATURES } from "@/lib/plan-features";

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

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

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

afterEach(() => {
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
});

describe("StepPlanSelection — błąd pobrania planów", () => {
  it("komunikat i „Spróbuj ponownie” wołające onRetryPlans, bez kart planów", async () => {
    const onRetryPlans = vi.fn();
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={false}
        plansError={PLANS_FETCH_ERROR}
        onRetryPlans={onRetryPlans}
        basicPlan={undefined}
        proPlan={undefined}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(PLANS_FETCH_ERROR);
    expect(screen.queryByTestId("plan-card-basic")).toBeNull();
    expect(screen.queryByRole("button", { name: /^dalej$/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    expect(onRetryPlans).toHaveBeenCalledTimes(1);
  });

  it("w trakcie ładowania (także po ponowieniu): bez komunikatu błędu", () => {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading
        plansError={null}
        onRetryPlans={vi.fn()}
        basicPlan={undefined}
        proPlan={undefined}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("plans-load-error")).toBeNull();
  });

  it("plany pobrane (bez błędu): karty, bez komunikatu i bez przycisku ponowienia", () => {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={false}
        basicPlan={basicPlan}
        proPlan={proPlan}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
    expect(screen.getByTestId("plan-card-basic")).toBeInTheDocument();
    expect(screen.queryByTestId("plans-load-error")).toBeNull();
    expect(screen.queryByRole("button", { name: "Spróbuj ponownie" })).toBeNull();
  });
});

describe("StepPlanSelection — zdanie o opłatach przy zamkniętym zakupie", () => {
  function renderCards() {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={false}
        basicPlan={basicPlan}
        proPlan={proPlan}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
  }

  it("zakup zamknięty: pod przypisem „*ceny netto” to samo zdanie co na /pricing", () => {
    hoisted.purchaseOpen.current = false;
    renderCards();
    expect(screen.getByTestId("plan-price-footnote")).toBeInTheDocument();
    expect(screen.getByTestId("plan-purchase-closed-note")).toHaveTextContent(
      PURCHASE_CLOSED_NO_CHARGE_TEXT,
    );
    // Zdanie poza przyciskami kart: nie trafia do ich nazwy dostępnej.
    expect(screen.getByTestId("plan-card-pro")).not.toHaveTextContent(PURCHASE_CLOSED_NO_CHARGE_TEXT);
  });

  it("zakup otwarty: bez zdania o braku opłat", () => {
    hoisted.purchaseOpen.current = true;
    renderCards();
    expect(screen.queryByTestId("plan-purchase-closed-note")).toBeNull();
    expect(document.body.textContent).not.toContain(PURCHASE_CLOSED_NO_CHARGE_TEXT);
  });

  it("bez planów (np. po błędzie): bez przypisu i bez zdania", () => {
    render(
      <StepPlanSelection
        selectedPlan={null}
        plansLoading={false}
        basicPlan={undefined}
        proPlan={undefined}
        onSelectPlan={vi.fn()}
        onContinue={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("plan-purchase-closed-note")).toBeNull();
  });
});
