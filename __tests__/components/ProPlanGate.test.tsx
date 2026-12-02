import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PRO_FEATURE_BADGE, ProPlanGate } from "@/components/subscription/pro-plan-gate";
import { AI_DISABLED_MESSAGE, AI_PRO_ONLY_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { PLAN_CHANGE_CONTACT_TEXT } from "@/lib/support-contact";

// Mock Next.js Link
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

// Mock lucide-react icons
vi.mock("lucide-react", () => ({
  Lock: () => <span data-testid="lock-icon" />,
}));

// Mock subscription hook
let mockSubscriptionState: Record<string, unknown> = {
  aiAvailable: false,
  loading: false,
};

const ACCESS_MESSAGE =
  "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.";

vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => mockSubscriptionState,
}));

// Sprzedaż planu Pro: przycisk do planu tylko wtedy, gdy Pro jest w sprzedaży
// i zakup planu jest otwarty (`isPlanPurchaseOpen`).
const catalog = vi.hoisted(() => ({ proOnSale: false }));
const purchase = vi.hoisted(() => ({ open: false }));
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => purchase.open };
});
vi.mock("@/lib/plan-catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-catalog")>();
  return {
    ...actual,
    isPlanOnSale: (slug: unknown) => (slug === "pro" ? catalog.proOnSale : actual.isPlanOnSale(slug)),
  };
});

describe("ProPlanGate", () => {
  beforeEach(() => {
    mockSubscriptionState = { aiAvailable: false, loading: false };
    catalog.proOnSale = false;
    purchase.open = false;
  });

  const defaultProps = {
    featureName: "Asystent AI",
    featureDescription: "Zaawansowany asystent sztucznej inteligencji",
    proBenefits: [
      "Automatyczne odpowiedzi na wiadomosci",
      "Generowanie tresci marketingowych",
    ],
    children: <div data-testid="pro-content">Pro content here</div>,
  };

  it("aiTier full: renders children", () => {
    mockSubscriptionState = { aiAvailable: true, aiTier: "full", loading: false };
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.getByTestId("pro-content")).toBeInTheDocument();
    expect(screen.getByText("Pro content here")).toBeInTheDocument();
  });

  it("renders loading skeleton when subscription is loading", () => {
    mockSubscriptionState = { aiAvailable: false, loading: true };
    const { container } = render(<ProPlanGate {...defaultProps} />);

    // Should not render children
    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    // Should render skeleton elements
    expect(container.querySelector("[data-slot='skeleton']")).toBeInTheDocument();
  });

  it("aiAvailable false: renders feature name, description and the access message", () => {
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.getByText("Asystent AI")).toBeInTheDocument();
    expect(
      screen.getByText("Zaawansowany asystent sztucznej inteligencji")
    ).toBeInTheDocument();
    expect(
      screen.getByText(ACCESS_MESSAGE)
    ).toBeInTheDocument();
  });

  it("does not render the benefits list or its heading", () => {
    render(<ProPlanGate {...defaultProps} />);

    expect(
      screen.queryByText("Automatyczne odpowiedzi na wiadomosci")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Generowanie tresci marketingowych")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Co zyskujesz z Planem Pro:")
    ).not.toBeInTheDocument();
  });

  it("does not render any link or button", () => {
    const { container } = render(<ProPlanGate {...defaultProps} />);

    expect(container.querySelector("a")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders no element whose text contains the word Pro, PLN, 149 or plan comparison", () => {
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.queryAllByText(/\bPro\b|PLN|149|Por[oó]wnaj/)).toHaveLength(0);
  });

  it("does not render benefits section when proBenefits is empty", () => {
    render(<ProPlanGate {...defaultProps} proBenefits={[]} />);

    expect(
      screen.queryByText("Co zyskujesz z Planem Pro:")
    ).not.toBeInTheDocument();
  });

  it("aiAvailable false: does not show children", () => {
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
  });

  it("renders lock icon for gated feature", () => {
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.getByTestId("lock-icon")).toBeInTheDocument();
  });

  it("ładowanie przy aiAvailable true: szkielet, bez treści AI (bez migotania)", () => {
    mockSubscriptionState = { aiAvailable: true, aiTier: "full", loading: true };
    const { container } = render(<ProPlanGate {...defaultProps} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.queryByText(ACCESS_MESSAGE)).not.toBeInTheDocument();
    expect(container.querySelector("[data-slot='skeleton']")).toBeInTheDocument();
  });

  it("brak pola aiAvailable: bramka, bez treści AI", () => {
    mockSubscriptionState = { loading: false };
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.getByText(ACCESS_MESSAGE)).toBeInTheDocument();
  });

  it("plan Pro bez aiAvailable: bramka (dostęp nie wynika z planu)", () => {
    mockSubscriptionState = { isProPlan: true, aiAvailable: false, loading: false };
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.getByText(ACCESS_MESSAGE)).toBeInTheDocument();
  });

  it("aiAvailable inną wartością niż true (np. napis \"true\"): bramka", () => {
    mockSubscriptionState = { aiAvailable: "true", loading: false };
    render(<ProPlanGate {...defaultProps} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
  });
});

describe("ProPlanGate — poziom AI (requiredTier)", () => {
  beforeEach(() => {
    catalog.proOnSale = false;
    purchase.open = false;
  });

  const props = {
    featureName: "Asystent AI",
    featureDescription: "Opis funkcji",
    children: <div data-testid="pro-content">Pro content here</div>,
  };

  it("domyślnie wymaga full: Basic (cheap) widzi tekst odmowy, bez treści", () => {
    mockSubscriptionState = { aiAvailable: true, aiTier: "cheap", loading: false };
    render(<ProPlanGate {...props} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.getByText(AI_PRO_ONLY_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(ACCESS_MESSAGE)).not.toBeInTheDocument();
  });

  it("Basic na stronie Pro, Pro poza sprzedażą: bez oznaczenia, przycisku i adresu, tylko link do zużycia AI", () => {
    purchase.open = true;
    mockSubscriptionState = { aiAvailable: true, aiTier: "cheap", loading: false };
    render(<ProPlanGate {...props} />);

    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/dashboard/ai-usage"]);
    expect(screen.queryByText("Zobacz plan Pro")).not.toBeInTheDocument();
    expect(screen.queryByText(PRO_FEATURE_BADGE)).not.toBeInTheDocument();
    expect(screen.queryByTestId("plan-change-contact")).not.toBeInTheDocument();
    // Żadne „Pro” na karcie: oznaczenie wskazywałoby plan spoza cennika,
    // obok neutralnego tekstu odmowy.
    expect(screen.queryAllByText(/\bPro\b/)).toEqual([]);
  });

  it("Basic na stronie Pro, Pro w sprzedaży, zakup zamknięty: oznaczenie i adres, bez przycisku do planu", () => {
    catalog.proOnSale = true;
    mockSubscriptionState = { aiAvailable: true, aiTier: "cheap", loading: false };
    render(<ProPlanGate {...props} />);

    expect(screen.getByText(PRO_FEATURE_BADGE)).toBeInTheDocument();
    expect(screen.getByTestId("plan-change-contact")).toHaveTextContent(PLAN_CHANGE_CONTACT_TEXT);
    expect(screen.queryByText("Zobacz plan Pro")).not.toBeInTheDocument();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/dashboard/ai-usage"]);
  });

  it("Basic na stronie Pro, Pro w sprzedaży, zakup otwarty: oznaczenie i przycisk do planu, bez adresu", () => {
    // Tylko przycisk i oznaczenie: AI_PRO_ONLY_MESSAGE policzono przy imporcie
    // (Pro poza sprzedażą), więc tekst karty tu nie odpowiada stanowi „Pro
    // w sprzedaży”. Asercje na tekst w obu stanach katalogu:
    // __tests__/lib/plan-ai-limits.test.ts.
    catalog.proOnSale = true;
    purchase.open = true;
    mockSubscriptionState = { aiAvailable: true, aiTier: "cheap", loading: false };
    render(<ProPlanGate {...props} />);

    expect(screen.getByText(PRO_FEATURE_BADGE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Zobacz plan Pro" })).toHaveAttribute("href", "/dashboard/subscription");
    expect(screen.queryByTestId("plan-change-contact")).not.toBeInTheDocument();
  });

  it("cheapTierNote: widzi go tylko Basic (cheap), nie salon bez AI", () => {
    const note = "Opisy usług tworzysz w edycji usługi.";
    mockSubscriptionState = { aiAvailable: true, aiTier: "cheap", loading: false };
    const { unmount } = render(<ProPlanGate {...props} cheapTierNote={note} />);
    expect(screen.getByText(note)).toBeInTheDocument();
    unmount();

    mockSubscriptionState = { aiAvailable: false, aiTier: "none", loading: false };
    render(<ProPlanGate {...props} cheapTierNote={note} />);
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });

  it("requiredTier cheap: Basic i Pro widzą treść", () => {
    for (const aiTier of ["cheap", "full"]) {
      mockSubscriptionState = { aiAvailable: true, aiTier, loading: false };
      const { unmount } = render(<ProPlanGate {...props} requiredTier="cheap" />);
      expect(screen.getByTestId("pro-content")).toBeInTheDocument();
      unmount();
    }
  });

  it("requiredTier cheap, brak AI (flaga wyłączona): tekst o subskrypcji, bez oznaczenia Pro", () => {
    mockSubscriptionState = { aiAvailable: false, aiTier: "none", loading: false };
    render(<ProPlanGate {...props} requiredTier="cheap" />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.getByText(ACCESS_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(PRO_FEATURE_BADGE)).not.toBeInTheDocument();
  });

  it("brak AI przy pełnym dostępie (flaga wyłączona, salon płaci albo w okresie próbnym): tekst o wyłączonym AI, nie o subskrypcji", () => {
    mockSubscriptionState = { aiAvailable: false, aiTier: "none", fullAccess: true, loading: false };
    render(<ProPlanGate {...props} />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.getByText(AI_DISABLED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(ACCESS_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText(/subskrypcji/)).not.toBeInTheDocument();
  });

  it.each([
    ["brak pełnego dostępu", { fullAccess: false }],
    ["brak pola fullAccess", {}],
    ["fullAccess napisem", { fullAccess: "true" }],
  ])("brak AI, %s: tekst o subskrypcji", (_label, extra) => {
    mockSubscriptionState = { aiAvailable: false, aiTier: "none", loading: false, ...extra };
    render(<ProPlanGate {...props} />);

    expect(screen.getByText(ACCESS_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(AI_DISABLED_MESSAGE)).not.toBeInTheDocument();
  });

  it("poziom spoza typu (np. \"pro\"): bramka bez treści", () => {
    mockSubscriptionState = { aiAvailable: true, aiTier: "pro", loading: false };
    render(<ProPlanGate {...props} requiredTier="cheap" />);

    expect(screen.queryByTestId("pro-content")).not.toBeInTheDocument();
    expect(screen.getByText(ACCESS_MESSAGE)).toBeInTheDocument();
  });
});
