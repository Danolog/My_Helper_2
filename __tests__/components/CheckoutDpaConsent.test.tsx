/**
 * Ponowna akceptacja umowy powierzenia (DPA) przy zakupie planu (projekt Ethana 09.12).
 *
 * Panel zakupu (PanelPurchase) pokazuje drugie pole wyboru „Akceptuję umowę powierzenia
 * w wersji X” dopiero po odmowie 409 DPA_ACCEPTANCE_REQUIRED. Od tej chwili przycisk
 * działa tylko przy obu zaznaczonych polach, a kolejne żądanie wysyła obie wersje.
 * Salon z DPA w bieżącej wersji pola nie widzi.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PanelPurchase } from "@/app/dashboard/subscription/_components/panel-purchase";
import type { ChangePlanHandler } from "@/app/dashboard/subscription/_types";
import { CheckoutDpaConsentField } from "@/components/subscription/checkout-dpa-consent";
import { PLANS } from "@/lib/constants";
import {
  DPA_ACCEPTANCE_REQUIRED_CODE,
  TERMS_VERSION_MISMATCH_CODE,
  checkoutDpaConsent,
} from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS, type LegalDocuments } from "@/lib/legal/documents";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";

vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isPlanPurchaseOpen: () => true,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const DPA_VERSION = LEGAL_DOCUMENTS.dpa.version!;
const TERMS_LABEL = /Akceptuję regulamin w wersji/;
const DPA_LABEL = /Akceptuję umowę powierzenia/;
const BUY_BUTTON = /Wykup subskrypcję/;
const PRICE = PLANS[SOLD_PLAN_SLUG].priceMonthly.toFixed(2);

type ChangePlanMock = ReturnType<typeof vi.fn<ChangePlanHandler>>;

function renderPanel(onChangePlan: ChangePlanMock) {
  return render(
    <PanelPurchase
      id="test-accept-terms"
      allPlans={{ [SOLD_PLAN_SLUG]: { id: "plan-sold", name: "Basic", slug: SOLD_PLAN_SLUG, priceMonthly: PRICE, features: [], isActive: true } }}
      aiTier="none"
      changePlanLoading={false}
      onChangePlan={onChangePlan}
      trialActive={false}
      closedTestId="closed"
    />,
  );
}

async function refuseWithDpa(onChangePlan: ChangePlanMock) {
  fireEvent.click(screen.getByRole("checkbox", { name: TERMS_LABEL }));
  fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));
  await waitFor(() => expect(screen.getByTestId("checkout-dpa-consent")).toBeInTheDocument());
  expect(onChangePlan).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("checkoutDpaConsent", () => {
  it("bieżąca wersja i odnośnik z rejestru dokumentów", () => {
    expect(checkoutDpaConsent()).toEqual({ href: LEGAL_DOCUMENTS.dpa.href, version: DPA_VERSION });
  });

  it("dokumenty nieopublikowane albo DPA bez wersji: null", () => {
    expect(checkoutDpaConsent(false, LEGAL_DOCUMENTS)).toBeNull();
    const noVersion: LegalDocuments = { ...LEGAL_DOCUMENTS, dpa: { ...LEGAL_DOCUMENTS.dpa, version: null } };
    expect(checkoutDpaConsent(true, noVersion)).toBeNull();
  });
});

describe("CheckoutDpaConsentField", () => {
  it("zdanie z wersją i odnośnikiem do treści DPA w nowej karcie", () => {
    render(
      <CheckoutDpaConsentField id="dpa" consent={{ href: "/dpa", version: "2026-12-09" }} checked={false} onCheckedChange={() => {}} />,
    );
    const field = screen.getByTestId("checkout-dpa-consent");
    expect(field).toHaveTextContent("Akceptuję umowę powierzenia przetwarzania danych w wersji 2026-12-09");
    const link = screen.getByRole("link", { name: /umowę powierzenia/ });
    expect(link).toHaveAttribute("href", "/dpa");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("consent null: nic się nie renderuje", () => {
    const { container } = render(<CheckoutDpaConsentField id="dpa" consent={null} checked={false} onCheckedChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("PanelPurchase — umowa powierzenia po 409 DPA_ACCEPTANCE_REQUIRED", () => {
  it("salon z DPA w bieżącej wersji: pola DPA nie ma, zakup wysyła samą wersję regulaminu", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(null);
    renderPanel(onChangePlan);

    expect(screen.queryByTestId("checkout-dpa-consent")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledWith(SOLD_PLAN_SLUG, TERMS_VERSION);
    await Promise.resolve();
    expect(screen.queryByTestId("checkout-dpa-consent")).toBeNull();
  });

  it("po 409 DPA: drugie pole z wersją, przycisk nieaktywny bez obu pól", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(DPA_ACCEPTANCE_REQUIRED_CODE);
    renderPanel(onChangePlan);
    await refuseWithDpa(onChangePlan);

    expect(screen.getByTestId("checkout-dpa-consent")).toHaveTextContent(`w wersji ${DPA_VERSION}`);
    const dpa = screen.getByRole("checkbox", { name: DPA_LABEL });
    const terms = screen.getByRole("checkbox", { name: TERMS_LABEL });
    const button = screen.getByRole("button", { name: BUY_BUTTON });
    // Regulamin zaznaczony, DPA nie: przycisk nieaktywny i nic nie wysyła.
    expect(terms).toBeChecked();
    expect(dpa).not.toBeChecked();
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onChangePlan).toHaveBeenCalledTimes(1);

    // Samo DPA bez regulaminu: też nieaktywny.
    fireEvent.click(dpa);
    fireEvent.click(terms);
    expect(screen.getByRole("checkbox", { name: DPA_LABEL })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: TERMS_LABEL })).not.toBeChecked();
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });

  it("po 409 DPA i zaznaczeniu obu pól: kolejne żądanie wysyła wersję regulaminu i DPA", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValueOnce(DPA_ACCEPTANCE_REQUIRED_CODE).mockResolvedValue(null);
    renderPanel(onChangePlan);
    await refuseWithDpa(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: DPA_LABEL }));
    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    expect(onChangePlan).toHaveBeenCalledTimes(2);
    expect(onChangePlan).toHaveBeenLastCalledWith(SOLD_PLAN_SLUG, TERMS_VERSION, DPA_VERSION);
  });

  it("kolejna odmowa 409 DPA (np. stara wersja): pole DPA odznaczone, przycisk znów nieaktywny", async () => {
    const onChangePlan = vi.fn<ChangePlanHandler>().mockResolvedValue(DPA_ACCEPTANCE_REQUIRED_CODE);
    renderPanel(onChangePlan);
    await refuseWithDpa(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: DPA_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(screen.getByRole("checkbox", { name: DPA_LABEL })).not.toBeChecked());
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });

  it("409 TERMS_VERSION_MISMATCH po polu DPA: odznaczony regulamin, pole DPA zostaje", async () => {
    const onChangePlan = vi
      .fn()
      .mockResolvedValueOnce(DPA_ACCEPTANCE_REQUIRED_CODE)
      .mockResolvedValueOnce(TERMS_VERSION_MISMATCH_CODE);
    renderPanel(onChangePlan);
    await refuseWithDpa(onChangePlan);

    fireEvent.click(screen.getByRole("checkbox", { name: DPA_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(screen.getByRole("checkbox", { name: TERMS_LABEL })).not.toBeChecked());
    expect(screen.getByTestId("checkout-dpa-consent")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });
});
