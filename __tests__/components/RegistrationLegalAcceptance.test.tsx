/**
 * Formularz rejestracji właściciela (RegistrationFlow) a dokumenty prawne.
 *
 * Umowę z salonem zawieramy przy zakładaniu salonu (regulamin pkt 6.3, umowa
 * powierzenia § 1 ust. 4) i tam powstaje zapis akceptacji. Rejestracja zakłada
 * tylko konto: bez pól akceptacji, z jednym zdaniem przy przycisku (założenie konta
 * = akceptacja regulaminu, regulamin pkt 6.1; DPA przy zakładaniu salonu),
 * i bez wywołania trasy zakładającej salon. Każdy dokument akceptuje się raz
 * (pola i zapis: SalonSetupScreen.test.tsx i
 * __tests__/api/register-subscription.test.ts).
 *
 * Stan publikacji trafia do prawdziwej funkcji `legalAcceptanceForm` jako parametr.
 * Wartość domyślną formularza ustawia test (atrapa `legalAcceptanceForm` przekazuje
 * jawną flagę do prawdziwej funkcji), więc wynik nie zależy od wartości flagi
 * w module. Atrapy: router, zapis szkicu formularza, `signUp`,
 * `sendVerificationEmail`, `mutationFetch` i `fetch` (rejestracja nie może
 * go wołać: nie ma już listy planów).
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegistrationFlow } from "@/components/auth/registration-flow";
import { mutationFetch } from "@/lib/api-client";
import { sendVerificationEmail, signUp } from "@/lib/auth-client";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT, isPlanPurchaseOpen } from "@/lib/features";
import { trialOfferText } from "@/lib/trial-offer";
import {
  LEGAL_DOCUMENTS,
  legalAcceptanceForm,
  type LegalAcceptanceForm,
  type LegalDocuments,
} from "@/lib/legal/documents";

const legal = vi.hoisted(() => ({ published: false }));
const nav = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));

vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/legal/documents")>();
  const versioned: LegalDocuments = {
    ...actual.LEGAL_DOCUMENTS,
    privacy: { ...actual.LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
    terms: { ...actual.LEGAL_DOCUMENTS.terms, version: "2026-12-01" },
    dpa: { ...actual.LEGAL_DOCUMENTS.dpa, version: "2026-12-02" },
  };
  return {
    ...actual,
    legalAcceptanceForm: (
      published: boolean = legal.published,
      documents: LegalDocuments = versioned,
    ) => actual.legalAcceptanceForm(published, documents),
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace, refresh: nav.refresh }),
}));

vi.mock("@/hooks/use-form-recovery", () => ({
  useFormRecovery: () => ({
    wasRecovered: false,
    getRecoveredState: () => null,
    saveFormState: () => {},
    clearSavedForm: () => {},
    setDirty: () => {},
  }),
}));

vi.mock("@/lib/auth-client", () => ({
  // Potwierdzanie e-maila wyłączone: better-auth od razu zwraca token sesji.
  signUp: { email: vi.fn(async () => ({ data: { token: "session-token" }, error: null })) },
  sendVerificationEmail: vi.fn(async () => ({ data: { status: true }, error: null })),
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(async () => new Response("{}", { status: 200 })),
}));

const PUBLISHED: LegalDocuments = {
  ...LEGAL_DOCUMENTS,
  privacy: { ...LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
  terms: { ...LEGAL_DOCUMENTS.terms, version: "2026-12-01" },
  dpa: { ...LEGAL_DOCUMENTS.dpa, version: "2026-12-02" },
};

const SUBMIT = /Utwórz konto/;
const CONFIRMATION = "Konto zostało utworzone pomyślnie!";
const INFO_TEST_ID = "registration-legal-info";

beforeEach(() => {
  legal.published = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }))
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderFlow(legalForm?: LegalAcceptanceForm | null) {
  const extra = legalForm === undefined ? {} : { legalForm };
  render(<RegistrationFlow {...extra} />);
}

async function fillAccount(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Imię i nazwisko"), "Anna Nowak");
  await user.type(screen.getByLabelText("Email"), "anna@example.com");
  await user.type(screen.getByLabelText("Hasło"), "Haslo12345");
  await user.type(screen.getByLabelText("Powtórz hasło"), "Haslo12345");
}

/** Jedyne wywołanie signUp: dane konta i adres powrotu z linku w e-mailu. */
function signUpArgs(): Record<string, unknown> {
  const calls = vi.mocked(signUp.email).mock.calls;
  expect(calls).toHaveLength(1);
  return calls[0]?.[0] as unknown as Record<string, unknown>;
}

describe("flaga wyłączona (wartość domyślna formularza)", () => {
  it("bez pól wyboru i bez informacji o dokumentach; konto powstaje bez zaznaczeń", async () => {
    const user = userEvent.setup();
    renderFlow();

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByTestId(INFO_TEST_ID)).toBeNull();
    await fillAccount(user);
    const submit = screen.getByRole("button", { name: SUBMIT });
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(await screen.findByText(CONFIRMATION)).toBeInTheDocument();
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("flaga włączona", () => {
  const form = legalAcceptanceForm(true, PUBLISHED);

  it("bez pól wyboru: akceptacja regulaminu przez założenie konta, DPA przy zakładaniu salonu, z odnośnikami", () => {
    renderFlow(form);

    expect(screen.queryByRole("checkbox")).toBeNull();
    const info = screen.getByTestId(INFO_TEST_ID);
    expect(info).toHaveTextContent(
      "Zakładając konto, akceptujesz Regulamin. Umowę powierzenia przetwarzania danych zaakceptujesz przy zakładaniu salonu."
    );
    // Zdanie stoi bezpośrednio przy przycisku, w tym samym formularzu.
    const submit = screen.getByRole("button", { name: SUBMIT });
    expect(info.closest("form")).toBe(submit.closest("form"));
    expect(screen.getByRole("link", { name: "Regulamin" })).toHaveAttribute("href", "/terms");
    expect(
      screen.getByRole("link", { name: "Umowę powierzenia przetwarzania danych" })
    ).toHaveAttribute("href", "/dpa");
  });

  it("wartość domyślna przy włączonej fladze: przycisk aktywny bez zaznaczeń, konto powstaje, salon nie", async () => {
    legal.published = true;
    const user = userEvent.setup();
    renderFlow();
    await fillAccount(user);

    expect(screen.getByTestId(INFO_TEST_ID)).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: SUBMIT });
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(await screen.findByText(CONFIRMATION)).toBeInTheDocument();
    // Ani trasa salonu, ani wersje dokumentów: akceptacja raz, przy zakładaniu salonu.
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(JSON.stringify(signUpArgs())).not.toMatch(/termsVersion|dpaVersion|acceptanceSource/);
  });
});

describe("rejestracja bez wyboru planu", () => {
  it("formularz od razu na danych konta: zdanie o okresie próbnym, bez kart planów, kroków i „Wstecz”", () => {
    renderFlow(null);

    expect(screen.getByRole("heading", { name: "Utwórz konto" })).toBeInTheDocument();
    expect(screen.getByTestId("registration-trial-note")).toHaveTextContent(trialOfferText());
    expect(trialOfferText()).toMatch(/na planie Basic/);
    expect(screen.queryByText(/Wybierz plan/)).toBeNull();
    expect(screen.queryByText(/\bPro\b/)).toBeNull();
    expect(screen.queryByText(/zł/)).toBeNull();
    expect(screen.queryByTestId("plan-card-basic")).toBeNull();
    expect(screen.queryByTestId("plan-card-pro")).toBeNull();
    expect(screen.queryByRole("button", { name: /Wstecz|Dalej|Plan / })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("przy zamkniętym zakupie zdanie o braku opłat stoi pod zdaniem o okresie próbnym", () => {
    renderFlow(null);
    const note = screen.queryByTestId("plan-purchase-closed-note");
    // Zakup otwarty: bez zdania; zamknięty (stan dzisiejszy): dokładnie to zdanie.
    expect(note?.textContent ?? null).toBe(isPlanPurchaseOpen() ? null : PURCHASE_CLOSED_NO_CHARGE_TEXT);
  });

  it("callbackURL /dashboard bez planu; potwierdzenie bez pola „Wybrany plan”", async () => {
    const user = userEvent.setup();
    renderFlow(null);
    await fillAccount(user);
    await user.click(screen.getByRole("button", { name: SUBMIT }));

    expect(await screen.findByText(CONFIRMATION)).toBeInTheDocument();
    expect(signUpArgs().callbackURL).toBe("/dashboard");
    expect(screen.queryByText("Wybrany plan")).toBeNull();
    expect(screen.queryByText(/\bPro\b|\bBasic\b/)).toBeNull();
  });

  it("„Przejdź do aplikacji” prowadzi na /dashboard bez planu", async () => {
    const user = userEvent.setup();
    renderFlow(null);
    await fillAccount(user);
    await user.click(screen.getByRole("button", { name: SUBMIT }));
    await user.click(await screen.findByRole("button", { name: /Przejdź do aplikacji/ }));

    expect(nav.replace).toHaveBeenCalledWith("/dashboard");
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("„Wyślij ponownie” wysyła e-mail z tym samym adresem powrotu /dashboard", async () => {
    const user = userEvent.setup();
    renderFlow(null);
    await fillAccount(user);
    await user.click(screen.getByRole("button", { name: SUBMIT }));
    await user.click(await screen.findByRole("button", { name: "Wyślij ponownie" }));

    expect(sendVerificationEmail).toHaveBeenCalledWith({
      email: "anna@example.com",
      callbackURL: "/dashboard",
    });
  });
});
