/**
 * Zakup planu, gdy regulamin zmienił się przy otwartej karcie (np. wdrożenie
 * nowej wersji regulaminu w trakcie): trasa zakupu odmawia 409
 * TERMS_VERSION_MISMATCH i podaje bieżącą wersję (`termsVersion`). Karta bierze
 * ją z odpowiedzi, pokazuje pole zgody z nową wersją i zdanie o zmianie, a
 * kolejny zakup wysyła nową wersję — bez przeładowania strony.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoSubscription } from "@/app/dashboard/subscription/_components/no-subscription";
import type { ChangePlanHandler, PlanData } from "@/app/dashboard/subscription/_types";
import { PLANS } from "@/lib/constants";
import { TERMS_CHANGED_RECONSENT_MESSAGE, TERMS_VERSION_MISMATCH_CODE } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => true };
});

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const OLD_VERSION = LEGAL_DOCUMENTS.terms.version!;
const NEW_VERSION = "2099-01-01";
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const BUY_BUTTON = /Wykup subskrypcję/;

const soldPlan: PlanData = {
  id: "plan-sold",
  name: "Basic",
  slug: SOLD_PLAN_SLUG,
  priceMonthly: PLANS[SOLD_PLAN_SLUG].priceMonthly.toFixed(2),
  features: [],
  isActive: true,
};

function renderPanel(onChangePlan: ChangePlanHandler) {
  return render(
    <NoSubscription allPlans={{ [SOLD_PLAN_SLUG]: soldPlan }} aiTier="none" changePlanLoading={false} onChangePlan={onChangePlan} />,
  );
}

function consentText(): string {
  return screen.getByTestId("checkout-terms-consent").textContent ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PanelPurchase — regulamin zmienił się przy otwartej karcie", () => {
  it("409 z nową wersją: zgoda odznaczona, pole zgody z nową wersją, zdanie o zmianie; drugi zakup wysyła nową wersję", async () => {
    const onChangePlan = vi
      .fn<ChangePlanHandler>()
      .mockResolvedValueOnce({ code: TERMS_VERSION_MISMATCH_CODE, termsVersion: NEW_VERSION })
      .mockResolvedValue(null);
    const { container } = renderPanel(onChangePlan);
    const panel = screen.getByTestId("panel-purchase");
    expect(consentText()).toContain(`w wersji ${OLD_VERSION}`);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));
    expect(onChangePlan).toHaveBeenNthCalledWith(1, SOLD_PLAN_SLUG, OLD_VERSION);

    await waitFor(() => expect(consentText()).toContain(`w wersji ${NEW_VERSION}`));
    expect(consentText()).not.toContain(`w wersji ${OLD_VERSION}`);
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked();
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
    expect(screen.getByTestId("panel-purchase-terms-changed")).toHaveTextContent(TERMS_CHANGED_RECONSENT_MESSAGE);
    // Ten sam węzeł karty: nic się nie przeładowało.
    expect(screen.getByTestId("panel-purchase")).toBe(panel);
    expect(container.querySelector('a[href="/terms"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(onChangePlan).toHaveBeenCalledTimes(2));
    expect(onChangePlan).toHaveBeenNthCalledWith(2, SOLD_PLAN_SLUG, NEW_VERSION);
  });

  it("409 TERMS_VERSION_MISMATCH bez wersji w odpowiedzi: zgoda odznaczona, wersja bez zmian, bez zdania o nowej wersji", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(TERMS_VERSION_MISMATCH_CODE);
    renderPanel(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked());
    expect(consentText()).toContain(`w wersji ${OLD_VERSION}`);
    expect(screen.queryByTestId("panel-purchase-terms-changed")).toBeNull();
  });

  it.each(["", "   ", "x".repeat(65)])("wersja z odpowiedzi „%s” (pusta albo za długa): pole zgody bez zmian", async (bad) => {
    const onChangePlan = vi
      .fn<ChangePlanHandler>()
      .mockResolvedValue({ code: TERMS_VERSION_MISMATCH_CODE, termsVersion: bad });
    renderPanel(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked());
    expect(consentText()).toContain(`w wersji ${OLD_VERSION}`);
  });

  it("inna odmowa w postaci obiektu: zgoda zostaje, wersja bez zmian", async () => {
    const onChangePlan = vi
      .fn<ChangePlanHandler>()
      .mockResolvedValue({ code: "BILLING_DATA_MISSING", termsVersion: NEW_VERSION });
    renderPanel(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(onChangePlan).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).toBeChecked();
    expect(consentText()).toContain(`w wersji ${OLD_VERSION}`);
  });
});
