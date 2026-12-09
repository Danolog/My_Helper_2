/**
 * Wygląd banera okresu próbnego na stronie głównej panelu: tokeny motywu
 * (TRIAL_TONES) zamiast surowej palety, stan „kończy się” wyraźniejszy niż zwykły.
 * Teksty i przełącznik zakupu sprawdza PurchaseClosedPanelViews.test.tsx;
 * baner tylko do odczytu sprawdzamy przy prawdziwym przełączniku (od PR5
 * otwarty) i przy zamkniętym zakupie (atrapa).
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardReadOnlyBanner, DashboardTrialBanner } from "@/components/dashboard/dashboard-trial-banner";
import { TRIAL_TONES, trialTone } from "@/components/subscription/trial-tone";
import {
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_CONTACT_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE,
  TRIAL_ENDED_READ_ONLY_TITLE,
} from "@/lib/salon-read-only";
import type { SalonAccessState } from "@/lib/subscription-predicates";

type SubscriptionStub = {
  isTrialing: boolean;
  trialDaysRemaining: number | null;
  readOnly?: boolean;
  accessState?: SalonAccessState | null;
};

const hoisted = vi.hoisted(() => ({
  subscription: { isTrialing: true, trialDaysRemaining: 9 } as SubscriptionStub,
  purchaseOpen: { real: true, current: true },
}));

// isPlanPurchaseOpen() czyta przełącznik; domyślnie wartość z prawdziwego modułu.
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  hoisted.purchaseOpen.real = actual.isPlanPurchaseOpen();
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
  return { ...actual, isPlanPurchaseOpen: () => hoisted.purchaseOpen.current };
});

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
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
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

describe("Tryb tylko do odczytu (D2) — baner panelu", () => {
  it("okres próbny po terminie: odliczanie milknie (zamiast „kończy się za 0 dni”)", () => {
    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 0, readOnly: true, accessState: "expired" };
    const { container } = render(<DashboardTrialBanner />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/za 0 dni/)).toBeNull();
  });

  it("okres próbny po terminie: baner „Okres próbny zakończony – panel w trybie tylko do odczytu”", () => {
    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 0, readOnly: true, accessState: "expired" };
    render(<DashboardReadOnlyBanner />);

    const banner = screen.getByTestId("dashboard-read-only-banner");
    expect(banner).toHaveAttribute("role", "status");
    expect(screen.getByText(TRIAL_ENDED_READ_ONLY_TITLE)).toBeInTheDocument();
    expect(TRIAL_ENDED_READ_ONLY_TITLE).toBe("Okres próbny zakończony – panel w trybie tylko do odczytu");
    // Zakup otwarty (prawdziwa flaga od PR5): wezwanie do zakupu i „Wykup teraz”.
    expect(hoisted.purchaseOpen.real).toBe(true);
    expect(banner).toHaveTextContent(`${READ_ONLY_BANNER_TEXT} ${READ_ONLY_PURCHASE_TEXT}`);
    expect(screen.getByRole("link", { name: /Wykup teraz/ })).toHaveAttribute("href", "/dashboard/subscription");
    expect(screen.queryByText(READ_ONLY_CONTACT_TEXT, { exact: false })).toBeNull();
    expect(banner.outerHTML).not.toMatch(RAW_PALETTE);
  });

  it("okres próbny po terminie, zakup zamknięty (atrapa): kontakt zamiast wezwania do zakupu, „Szczegóły”", () => {
    hoisted.purchaseOpen.current = false;
    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 0, readOnly: true, accessState: "expired" };
    render(<DashboardReadOnlyBanner />);

    const banner = screen.getByTestId("dashboard-read-only-banner");
    expect(banner).toHaveTextContent(`${READ_ONLY_BANNER_TEXT} ${READ_ONLY_CONTACT_TEXT}`);
    expect(screen.getByRole("link", { name: /Szczegóły/ })).toHaveAttribute("href", "/dashboard/subscription");
    expect(screen.queryByRole("link", { name: /Wykup teraz/ })).toBeNull();
  });

  it.each<[SalonAccessState | null]>([["canceled"], ["past_due"], ["none"], [null]])(
    "subskrypcja nieaktywna (%s): tytuł o nieaktywnej subskrypcji",
    (accessState) => {
      hoisted.subscription = { isTrialing: false, trialDaysRemaining: null, readOnly: true, accessState };
      render(<DashboardReadOnlyBanner />);

      expect(screen.getByText(SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE)).toBeInTheDocument();
    },
  );

  it("pełny dostęp (także trwający okres próbny): brak banera tylko do odczytu", () => {
    hoisted.subscription = { isTrialing: true, trialDaysRemaining: 5, readOnly: false, accessState: "trialing" };
    const { container } = render(<DashboardReadOnlyBanner />);

    expect(container).toBeEmptyDOMElement();
  });

  it("odpowiedź bez pola readOnly (stara atrapa, błąd odczytu): brak banera", () => {
    const { container } = render(<DashboardReadOnlyBanner />);

    expect(container).toBeEmptyDOMElement();
  });
});
