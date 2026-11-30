import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProPlanGate } from "@/components/subscription/pro-plan-gate";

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

describe("ProPlanGate", () => {
  beforeEach(() => {
    mockSubscriptionState = { aiAvailable: false, loading: false };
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

  it("aiAvailable true: renders children", () => {
    mockSubscriptionState = { aiAvailable: true, loading: false };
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
    mockSubscriptionState = { aiAvailable: true, loading: true };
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
