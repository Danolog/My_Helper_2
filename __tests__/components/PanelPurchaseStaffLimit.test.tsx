/**
 * Zakup planu w panelu a limit osób planu Basic. Salon, który ma więcej osób
 * przyjmujących klientów niż obejmuje Basic (serwer: `staffOverBasicLimit`
 * w `/api/subscriptions/current`, liczone tylko przy włączonym przełączniku
 * planów), nie wybierze Basic: opcja jest nieaktywna z wyjaśnieniem, a wybór
 * stoi na Pro. Odmowa 409 `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN` z trasy zakupu
 * robi to samo, także bez liczby osób z serwera.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BasicPlanStaffProvider } from "@/app/dashboard/subscription/_components/basic-plan-staff";
import { PanelPurchase } from "@/app/dashboard/subscription/_components/panel-purchase";
import type { AllPlansMap, ChangePlanHandler } from "@/app/dashboard/subscription/_types";
import { PLANS } from "@/lib/constants";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE, employeeLimitExceededForPlanMessage } from "@/lib/plan-access";

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => true };
});

const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const BUY_BUTTON = /Wykup subskrypcję/;

const allPlans: AllPlansMap = {
  basic: { id: "p-basic", name: "Basic", slug: "basic", priceMonthly: PLANS.basic.priceMonthly.toFixed(2), features: [], isActive: true },
  pro: { id: "p-pro", name: "Pro", slug: "pro", priceMonthly: PLANS.pro.priceMonthly.toFixed(2), features: [], isActive: true },
};

function renderPurchase(onChangePlan: ChangePlanHandler, staffOver: { staff: number; limit: number } | null) {
  return render(
    <BasicPlanStaffProvider value={staffOver}>
      <PanelPurchase
        id="buy"
        allPlans={allPlans}
        aiTier="cheap"
        changePlanLoading={false}
        onChangePlan={onChangePlan}
        trialActive
        defaultPlanSlug="basic"
        closedTestId="closed"
      />
    </BasicPlanStaffProvider>
  );
}

function radio(name: RegExp) {
  return screen.getByRole("radio", { name });
}

async function buy() {
  fireEvent.click(screen.getByLabelText(CONSENT_LABEL));
  fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));
}

describe("PanelPurchase — limit osób planu Basic", () => {
  it("bez przekroczenia: Basic dostępny i wybrany jak dziś", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(null);
    renderPurchase(onChangePlan, null);

    expect(radio(/Basic/)).toBeEnabled();
    expect(radio(/Basic/)).toBeChecked();
    expect(screen.queryByTestId("plan-choice-blocked-basic")).not.toBeInTheDocument();

    await buy();
    await waitFor(() => expect(onChangePlan).toHaveBeenCalledWith("basic", TERMS_VERSION));
  });

  it("3 osoby przy limicie 2: Basic nieaktywny z wyjaśnieniem, wybór i zakup na Pro", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(null);
    renderPurchase(onChangePlan, { staff: 3, limit: 2 });

    expect(radio(/Basic/)).toBeDisabled();
    expect(radio(/Pro/)).toBeChecked();
    expect(screen.getByTestId("plan-choice-blocked-basic")).toHaveTextContent(employeeLimitExceededForPlanMessage(3));

    await buy();
    await waitFor(() => expect(onChangePlan).toHaveBeenCalledWith("pro", TERMS_VERSION));
  });

  it("409 EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN: Basic blokuje się, wybór przechodzi na Pro, zgoda do ponownego zaznaczenia", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE);
    renderPurchase(onChangePlan, null);

    await buy();
    await waitFor(() => expect(onChangePlan).toHaveBeenCalledWith("basic", TERMS_VERSION));

    await waitFor(() => expect(radio(/Basic/)).toBeDisabled());
    expect(radio(/Pro/)).toBeChecked();
    expect(screen.getByTestId("plan-choice-blocked-basic")).toHaveTextContent(employeeLimitExceededForPlanMessage(null));
    // Zgoda obejmowała cenę Basic: po zmianie planu do ponownego zaznaczenia.
    expect(screen.getByLabelText(CONSENT_LABEL)).not.toBeChecked();
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });
});
