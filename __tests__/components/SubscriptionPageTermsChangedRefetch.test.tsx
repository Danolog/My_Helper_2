/**
 * Strona subskrypcji z prawdziwym hookiem danych: regulamin zmienił się przy
 * otwartej karcie (recenzja #874, D3 i D4).
 *
 * Po 409 TERMS_VERSION_MISMATCH z bieżącą wersją hook pobiera dane subskrypcji
 * ponownie. Karta zakupu nie może przy tym wrócić do wersji regulaminu
 * z rejestru (stan lokalny przetrwa tylko, gdy karta się nie odmontuje), a zdanie
 * o zmianie regulaminu ogłasza się raz: w karcie (role="status"), bez drugiego
 * komunikatu w toaście.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SubscriptionPage from "@/app/dashboard/subscription/page";
import { mutationFetch } from "@/lib/api-client";
import { PLANS } from "@/lib/constants";
import { TERMS_CHANGED_RECONSENT_MESSAGE, TERMS_VERSION_MISMATCH_CODE } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => true };
});
vi.mock("@/app/dashboard/subscription/_components/activation-toast", () => ({ ActivationToast: () => null }));
vi.mock("@/app/dashboard/subscription/_components/payment-history-card", () => ({ PaymentHistoryCard: () => null }));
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

const SOLD_PLAN = {
  id: "plan-sold",
  name: "Basic",
  slug: SOLD_PLAN_SLUG,
  priceMonthly: PLANS[SOLD_PLAN_SLUG].priceMonthly.toFixed(2),
  features: [],
  isActive: true,
};

/** Salon bez subskrypcji: strona pokazuje blok zakupu (NoSubscription → PanelPurchase). */
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  let body: unknown = { success: false };
  if (url === "/api/subscriptions/current") {
    body = { success: true, subscription: null, plan: null, scheduledPlan: null, access: null, purchaseBlockedUntil: null };
  } else if (url === "/api/subscription-plans") {
    body = { success: true, data: [SOLD_PLAN] };
  }
  return new Response(JSON.stringify(body), { status: 200 });
});

const currentFetches = () => fetchMock.mock.calls.filter(([u]) => String(u) === "/api/subscriptions/current").length;

function consentText(): string {
  return screen.getByTestId("checkout-terms-consent").textContent ?? "";
}

function sentTermsVersion(call: number): unknown {
  const init = vi.mocked(mutationFetch).mock.calls[call]?.[1] as { body?: string } | undefined;
  return (JSON.parse(init?.body ?? "{}") as { acceptedTermsVersion?: unknown }).acceptedTermsVersion;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("strona subskrypcji: zmiana regulaminu przy otwartej karcie (prawdziwy hook)", () => {
  it("po 409 z nową wersją i ponownym pobraniu danych karta zostaje przy nowej wersji; komunikat raz, w karcie", async () => {
    vi.mocked(mutationFetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          code: TERMS_VERSION_MISMATCH_CODE,
          termsVersion: NEW_VERSION,
          error: "Regulamin zmienił się, gdy strona była otwarta. Odśwież stronę.",
        }),
        { status: 409 },
      ),
    );
    render(<SubscriptionPage />);

    const panel = await screen.findByTestId("panel-purchase");
    expect(consentText()).toContain(`w wersji ${OLD_VERSION}`);
    expect(currentFetches()).toBe(1);

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    // 409 → hook pobiera dane subskrypcji drugi raz.
    await waitFor(() => expect(currentFetches()).toBe(2));
    await waitFor(() => expect(consentText()).toContain(`w wersji ${NEW_VERSION}`));
    expect(sentTermsVersion(0)).toBe(OLD_VERSION);

    // Odświeżenie danych nie odmontowało karty i nie cofnęło wersji regulaminu.
    expect(screen.getByTestId("panel-purchase")).toBe(panel);
    expect(consentText()).not.toContain(`w wersji ${OLD_VERSION}`);
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked();

    // Zdanie o zmianie regulaminu: jedno ogłoszenie (role="status" w karcie), bez toastu.
    const statuses = within(panel)
      .queryAllByRole("status")
      .filter((el) => el.textContent?.includes(TERMS_CHANGED_RECONSENT_MESSAGE));
    expect(statuses).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();

    // Drugi zakup wysyła nową wersję.
    vi.mocked(mutationFetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: "OTHER", error: "Inna odmowa" }), { status: 400 }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));
    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(2));
    expect(sentTermsVersion(1)).toBe(NEW_VERSION);
  });
});
