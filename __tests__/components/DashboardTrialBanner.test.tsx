/**
 * Wygląd banera okresu próbnego na stronie głównej panelu: tokeny motywu
 * (TRIAL_TONES) zamiast surowej palety, stan „kończy się” wyraźniejszy niż zwykły.
 * Teksty i przełącznik zakupu sprawdza PurchaseClosedPanelViews.test.tsx.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardTrialBanner } from "@/components/dashboard/dashboard-trial-banner";
import { TRIAL_TONES, trialTone } from "@/components/subscription/trial-tone";

const hoisted = vi.hoisted(() => ({
  subscription: { isTrialing: true, trialDaysRemaining: 9 as number | null },
}));

vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => hoisted.subscription,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const RAW_PALETTE = /\b(?:bg|text|border|from|to)-(?:blue|amber|indigo|purple|pink|sky)-\d{2,3}\b/;

beforeEach(() => {
  hoisted.subscription = { isTrialing: true, trialDaysRemaining: 9 };
});

describe("DashboardTrialBanner — wygląd", () => {
  it("9 dni: zwykły stan na --accent z paskiem --primary i nagłówkiem --accent-foreground", () => {
    render(<DashboardTrialBanner />);

    const banner = screen.getByTestId("dashboard-trial-banner");
    expect(banner).toHaveAttribute("data-tone", "normal");
    for (const cls of TRIAL_TONES.normal.surface.split(" ")) {
      expect(banner.className).toContain(cls);
    }
    const title = screen.getByText("Okres próbny - pozostało 9 dni");
    expect(title.className).toContain("text-accent-foreground");
    expect(title.className).toContain("font-semibold");
    expect(banner.outerHTML).not.toMatch(RAW_PALETTE);
  });

  it("1 dzień: stan ostrzeżenia z pełną ramką --warning i nagłówkiem w kolorze ostrzeżenia", () => {
    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 1 };
    render(<DashboardTrialBanner />);

    const banner = screen.getByTestId("dashboard-trial-banner");
    expect(banner).toHaveAttribute("data-tone", "near-end");
    expect(banner.className).toContain("bg-warning/10");
    expect(banner.className).toContain("border-2");
    expect(banner.className).toContain("border-warning");
    expect(screen.getByText("Okres próbny kończy się za 1 dzień!").className).toContain("text-warning");
    expect(banner.outerHTML).not.toMatch(RAW_PALETTE);
  });

  it("granica 3 dni to już ostrzeżenie, 4 dni jeszcze nie", () => {
    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 3 };
    const { unmount } = render(<DashboardTrialBanner />);
    expect(screen.getByTestId("dashboard-trial-banner")).toHaveAttribute("data-tone", "near-end");
    unmount();

    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 4 };
    render(<DashboardTrialBanner />);
    expect(screen.getByTestId("dashboard-trial-banner")).toHaveAttribute("data-tone", "normal");
  });

  it("trialTone wybiera ton po fladze isNearEnd", () => {
    expect(trialTone(false)).toBe(TRIAL_TONES.normal);
    expect(trialTone(true)).toBe(TRIAL_TONES.nearEnd);
  });
});
