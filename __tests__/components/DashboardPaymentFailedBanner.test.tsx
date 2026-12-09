/**
 * Banery panelu po nieudanej płatności za plan (B2 PR3, dług D-811-1):
 * - past_due w okresie łaski (pełny dostęp): „Płatność nie przeszła — zaktualizuj kartę”
 *   z terminem pełnego dostępu i drogą wyjścia (link z e-maila albo kontakt), bez „Wykup”;
 * - past_due po okresie łaski (tylko do odczytu): zamiast „Wykup” tekst o opłaceniu
 *   faktury inną kartą, także przy otwartym zakupie planu;
 * - expired / canceled przy otwartym zakupie: „Wykup” zostaje;
 * - active: żadnego z tych banerów.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DashboardPaymentFailedBanner,
  DashboardReadOnlyBanner,
} from "@/components/dashboard/dashboard-trial-banner";
import {
  PAYMENT_FAILED_ACTION_TEXT,
  PAYMENT_FAILED_GRACE_TITLE,
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_PAST_DUE_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE,
} from "@/lib/salon-read-only";
import type { SalonAccessState } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

type SubscriptionStub = {
  isTrialing: boolean;
  trialDaysRemaining: number | null;
  readOnly: boolean;
  accessState: SalonAccessState | null;
  accessUntil?: string | null;
};

const hoisted = vi.hoisted(() => ({
  subscription: null as unknown as SubscriptionStub,
  purchaseOpen: true,
}));

vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => hoisted.subscription,
}));

vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isPlanPurchaseOpen: () => hoisted.purchaseOpen,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const GRACE_UNTIL = "2026-12-15T10:00:00.000Z";

function stub(accessState: SalonAccessState | null, readOnly: boolean, accessUntil: string | null = null) {
  hoisted.subscription = { isTrialing: false, trialDaysRemaining: null, readOnly, accessState, accessUntil };
}

beforeEach(() => {
  hoisted.purchaseOpen = true;
  stub("active", false);
});

describe("past_due w okresie łaski", () => {
  it("baner „Płatność nie przeszła — zaktualizuj kartę” z terminem pełnego dostępu i kontaktem, bez „Wykup”", () => {
    stub("past_due", false, GRACE_UNTIL);
    render(<DashboardPaymentFailedBanner />);

    const banner = screen.getByTestId("dashboard-payment-failed-banner");
    expect(banner).toHaveAttribute("role", "status");
    expect(screen.getByText(PAYMENT_FAILED_GRACE_TITLE)).toBeInTheDocument();
    expect(PAYMENT_FAILED_GRACE_TITLE).toBe("Płatność nie przeszła — zaktualizuj kartę");
    expect(banner).toHaveTextContent("Pełny dostęp zostaje do 15 grudnia 2026");
    expect(banner).toHaveTextContent(PAYMENT_FAILED_ACTION_TEXT);
    expect(banner).toHaveTextContent(SUPPORT_CONTACT);
    expect(banner).not.toHaveTextContent(/Wykup/);
    expect(screen.getByRole("link", { name: /Szczegóły/ })).toHaveAttribute("href", "/dashboard/subscription");
  });

  it("bez terminu z serwera: sama droga wyjścia, bez daty", () => {
    stub("past_due", false, null);
    render(<DashboardPaymentFailedBanner />);

    const banner = screen.getByTestId("dashboard-payment-failed-banner");
    expect(banner).not.toHaveTextContent("Pełny dostęp zostaje");
    expect(banner).toHaveTextContent(PAYMENT_FAILED_ACTION_TEXT);
  });

  it("w okresie łaski baner tylko do odczytu milczy", () => {
    stub("past_due", false, GRACE_UNTIL);
    const { container } = render(<DashboardReadOnlyBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("past_due po okresie łaski (tylko do odczytu)", () => {
  it.each([[true], [false]])("zakup otwarty=%s: tekst o opłaceniu faktury zamiast „Wykup”", (open) => {
    hoisted.purchaseOpen = open;
    stub("past_due", true);
    render(<DashboardReadOnlyBanner />);

    const banner = screen.getByTestId("dashboard-read-only-banner");
    expect(screen.getByText(SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE)).toBeInTheDocument();
    expect(banner).toHaveTextContent(`${READ_ONLY_BANNER_TEXT} ${READ_ONLY_PAST_DUE_TEXT}`);
    expect(banner).not.toHaveTextContent(/Wykup/);
    expect(screen.getByRole("link", { name: /Szczegóły/ })).toHaveAttribute("href", "/dashboard/subscription");
  });

  it("baner okresu łaski znika (stan opisuje baner tylko do odczytu)", () => {
    stub("past_due", true);
    const { container } = render(<DashboardPaymentFailedBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("inne stany", () => {
  it.each<[SalonAccessState]>([["expired"], ["canceled"]])(
    "%s przy otwartym zakupie: „Wykup” zostaje",
    (state) => {
      stub(state, true);
      render(<DashboardReadOnlyBanner />);

      const banner = screen.getByTestId("dashboard-read-only-banner");
      expect(banner).toHaveTextContent(READ_ONLY_PURCHASE_TEXT);
      expect(screen.getByRole("link", { name: /Wykup teraz/ })).toBeInTheDocument();
    },
  );

  it.each<[SalonAccessState | null]>([["active"], ["trialing"], ["canceled"], [null]])(
    "%s z pełnym dostępem: bez banera nieudanej płatności",
    (state) => {
      stub(state, false, GRACE_UNTIL);
      const { container } = render(<DashboardPaymentFailedBanner />);
      expect(container).toBeEmptyDOMElement();
    },
  );

  it("active: bez banera tylko do odczytu", () => {
    stub("active", false);
    const { container } = render(<DashboardReadOnlyBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});
