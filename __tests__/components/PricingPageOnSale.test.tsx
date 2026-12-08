/**
 * Cennik /pricing (PricingPage i PricingPlans): dwie karty planów z PLANS_ON_SALE.
 *
 * Test renderuje PricingPlans (a w jednej grupie stronę PricingPage, która
 * przekazuje wyłącznik AI z serwera) i sprawdza: po jednej karcie na plan
 * w sprzedaży w kolejności PLANS_ON_SALE, cenę każdej karty z odpowiedzi
 * /api/subscription-plans (brutto z dopiskiem netto i VAT), jeden przypis
 * o cenach brutto, pełne listy funkcji z featuresFor (z wierszami AI, nie z API),
 * zastrzeżenie AI_DISABLED_MESSAGE na karcie planu rozszerzającego Basic przy
 * zamkniętym (albo nieznanym) AI_IN_PLAN i jego brak przy otwartym, brak
 * tekstu „AI” poza wierszami list i zastrzeżeniem, przycisk rejestracji niezalogowanego tylko na karcie planu
 * okresu próbnego (SOLD_PLAN_SLUG) i dopisek PLAN_AFTER_TRIAL_TEXT na
 * pozostałych, adres router.push (/register, bez planu), zdanie o okresie
 * próbnym z nazwą planu SOLD_PLAN_SLUG, zdanie PURCHASE_CLOSED_NO_CHARGE_TEXT przy zamkniętym
 * zakupie, zachowanie zalogowanego przy zakupie zamkniętym i otwartym oraz
 * komunikat błędu, gdy odpowiedź API nie ma któregoś planu w sprzedaży.
 *
 * Atrapy: globalny fetch (Basic 49.00 i Pro 149.00 z listą z bazy, w dwóch
 * przypadkach bez jednego z planów), next/navigation, @/lib/auth-client
 * (sesja z przełącznika), @/lib/api-client (mutationFetch to vi.fn), sonner,
 * @/lib/plan-catalog (SOLD_PLAN_SLUG z przełącznika, reszta prawdziwa) oraz
 * @/lib/features (isPlanPurchaseOpen() z przełącznika, reszta prawdziwa).
 *
 * Zalogowany przy otwartym zakupie: pole zgody na regulamin (zdanie z wersją
 * i odnośnikiem), przyciski zakupu nieaktywne bez zaznaczenia, treść żądania
 * z acceptedTermsVersion i komunikaty odmowy 409 z trasy.
 *
 * Test NIE sprawdza trasy /api/subscription-plans, przekierowania do płatności
 * ani szkieletu ładowania.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { PricingPlans } from "@/app/(site)/pricing/_components/PricingPlans";
import PricingPage from "@/app/(site)/pricing/page";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { mutationFetch } from "@/lib/api-client";
import { TRIAL_DAYS } from "@/lib/constants";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT } from "@/lib/features";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { toast } from "sonner";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";
import { PLAN_AI_FEATURE_ROWS, PLAN_SUMMARY, featuresFor } from "@/lib/plan-features";
import { PLAN_AFTER_TRIAL_TEXT, trialOfferText } from "@/lib/trial-offer";

const hoisted = vi.hoisted(() => ({
  push: vi.fn(),
  soldPlanSlug: { real: "", current: "" },
  session: { current: null as null | { user: { id: string } } },
  purchaseOpen: { real: false, current: false },
}));

// isPlanPurchaseOpen() czyta przełącznik; domyślnie wartość z prawdziwego modułu.
vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  hoisted.purchaseOpen.real = actual.isPlanPurchaseOpen();
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
  return {
    ...actual,
    isPlanPurchaseOpen: () => hoisted.purchaseOpen.current,
  };
});

vi.mock("@/lib/plan-catalog", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-catalog")>();
  hoisted.soldPlanSlug.real = actual.SOLD_PLAN_SLUG;
  hoisted.soldPlanSlug.current = actual.SOLD_PLAN_SLUG;
  return {
    ...actual,
    get SOLD_PLAN_SLUG() {
      return hoisted.soldPlanSlug.current;
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: hoisted.push, refresh: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: hoisted.session.current, isPending: false }),
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const BASIC = {
  id: "p1",
  name: "Basic",
  slug: "basic",
  priceMonthly: "49.00",
  features: ["Pozycja z bazy"],
  isActive: true,
};

const PRO = {
  id: "p2",
  name: "Pro",
  slug: "pro",
  priceMonthly: "149.00",
  features: ["Pozycja z bazy", "Czat z asystentem AI o danych salonu"],
  isActive: true,
};

const LOAD_ERROR = "Nie udało się załadować planów cenowych. Spróbuj ponownie później.";
const CARD_BUTTON = "Zacznij za darmo";
const BOTTOM_BUTTON = `Zacznij ${TRIAL_DAYS} dni za darmo`;
const PAID_BUTTON = "Wykup subskrypcję";
const TRIAL_NOTE_ID = "trial-offer-note";
const AFTER_TRIAL_ID = "plan-after-trial-note";
// To samo zdanie pokazuje formularz rejestracji (StepAccountDetails).
const CLOSED_NOTE = PURCHASE_CLOSED_NO_CHARGE_TEXT;
const OPEN_NOTE = "Płatność kartą co miesiąc.";
const FOOTNOTE = "Ceny brutto, zawierają 23% VAT.";
const CONTACT_TEXT = "W sprawie dalszego dostępu napisz na kontakt@nordsignal.cc.";
const AI_NOTE = "plan-extras-disabled-note";
const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const CONSENT_TEXT = `Akceptuję regulamin w wersji ${TERMS_VERSION}, w tym cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności (7 dni, potem tryb tylko do odczytu).`;

function stubPlans(plans: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url !== "/api/subscription-plans") {
        return { ok: false, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ success: true, data: plans }) };
    })
  );
}

/** Tekst strony bez zastrzeżeń o wyłączonym AI i bez wierszy list funkcji. */
function textOutsideNotesAndFeatures(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(`[data-testid="${AI_NOTE}"], [data-testid="plan-feature"]`).forEach((node) => node.remove());
  return clone.textContent ?? "";
}

/** Wiersze list funkcji pokazane na wszystkich kartach. */
function shownFeatures(): string[] {
  return screen.getAllByTestId("plan-feature").map((el) => el.textContent ?? "");
}

beforeEach(() => {
  stubPlans([BASIC, PRO]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("PricingPlans — dwie karty z PLANS_ON_SALE", () => {
  it("katalog ma w sprzedaży Basic i Pro (założenie tej grupy)", () => {
    expect([...PLANS_ON_SALE]).toEqual(["basic", "pro"]);
  });

  it("karta na każdy plan w sprzedaży, w kolejności PLANS_ON_SALE, z nazwą i ceną z API", async () => {
    render(<PricingPlans />);

    const basic = await screen.findByTestId("plan-card-basic");
    const pro = screen.getByTestId("plan-card-pro");
    expect(basic.compareDocumentPosition(pro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(basic).getByText("Basic")).toBeInTheDocument();
    expect(within(pro).getByText("Pro")).toBeInTheDocument();
    expect(within(basic).getByTestId("plan-price").textContent).toBe("60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)");
    expect(within(pro).getByTestId("plan-price").textContent).toBe("183,27 zł/miesiąc brutto (149 zł netto + 23% VAT)");
  });

  it('jeden przypis o cenach brutto pod kartami; na stronie brak „PLN” i kwoty netto bez dopisku', async () => {
    render(<PricingPlans />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(screen.getByTestId("plan-price-footnote").textContent).toBe(FOOTNOTE);
    expect(document.body.textContent).not.toMatch(/PLN/);
    expect(document.body.textContent).not.toMatch(/\b49 zł(?! netto \+ 23% VAT)/);
  });

  it("listy funkcji to pełne featuresFor(slug) z wierszami AI — nie lista z API", async () => {
    render(<PricingPlans />);

    for (const slug of PLANS_ON_SALE) {
      const card = await screen.findByTestId(`plan-card-${slug}`);
      expect(within(card).getAllByTestId("plan-feature").map((el) => el.textContent)).toEqual(
        featuresFor(slug, null)
      );
    }
    expect(screen.queryByText("Pozycja z bazy")).not.toBeInTheDocument();
  });

  it("brak opisów PLAN_SUMMARY (opis Pro mówi o AI)", async () => {
    render(<PricingPlans />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByText(PLAN_SUMMARY.pro)).not.toBeInTheDocument();
    expect(screen.queryByText(PLAN_SUMMARY.basic)).not.toBeInTheDocument();
  });

  it.each([false, undefined])(
    "aiInPlanOpen %s: każda karta z wierszem AI ma AI_DISABLED_MESSAGE; poza nim i listami brak tekstu „AI”",
    async (open) => {
      render(<PricingPlans aiInPlanOpen={open} />);

      await screen.findByTestId("plan-card-pro");
      const cardsWithAIRows = PLANS_ON_SALE.filter((slug) =>
        featuresFor(slug, null).some((row) => PLAN_AI_FEATURE_ROWS.includes(row))
      );
      expect(cardsWithAIRows).toEqual(["basic", "pro"]);
      for (const slug of cardsWithAIRows) {
        expect(within(screen.getByTestId(`plan-card-${slug}`)).getByTestId(AI_NOTE)).toHaveTextContent(
          AI_DISABLED_MESSAGE
        );
      }
      expect(screen.getAllByTestId(AI_NOTE)).toHaveLength(cardsWithAIRows.length);
      expect(textOutsideNotesAndFeatures()).not.toMatch(/\bAI\b|asystent/i);
    }
  );

  it("aiInPlanOpen true: bez zastrzeżenia, wiersze AI na listach, poza listami brak tekstu „AI”", async () => {
    render(<PricingPlans aiInPlanOpen />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByTestId(AI_NOTE)).toBeNull();
    for (const row of PLAN_AI_FEATURE_ROWS) expect(shownFeatures()).toContain(row);
    expect(textOutsideNotesAndFeatures()).not.toMatch(/\bAI\b|asystent/i);
  });

  it("niezalogowany: przycisk rejestracji tylko na karcie Basic → push raz z /register (bez planu)", async () => {
    const user = userEvent.setup();
    render(<PricingPlans />);

    const basic = await screen.findByTestId("plan-card-basic");
    const buttons = screen.getAllByRole("button", { name: CARD_BUTTON });
    expect(buttons).toHaveLength(1);
    expect(basic).toContainElement(buttons[0]!);
    await user.click(buttons[0]!);

    expect(hoisted.push).toHaveBeenCalledTimes(1);
    expect(hoisted.push).toHaveBeenCalledWith("/register");
  });

  it("niezalogowany: karta Pro bez przycisku, z dopiskiem „do wyboru po okresie próbnym” (bez terminu)", async () => {
    render(<PricingPlans />);

    const pro = await screen.findByTestId("plan-card-pro");
    expect(within(pro).queryByRole("button")).toBeNull();
    expect(within(pro).getByTestId(AFTER_TRIAL_ID)).toHaveTextContent(PLAN_AFTER_TRIAL_TEXT);
    expect(within(screen.getByTestId("plan-card-basic")).queryByTestId(AFTER_TRIAL_ID)).toBeNull();
    expect(PLAN_AFTER_TRIAL_TEXT).not.toMatch(/\d/);
  });

  it("niezalogowany: przycisk na dole strony → /register (bez planu)", async () => {
    const user = userEvent.setup();
    render(<PricingPlans />);

    await user.click(await screen.findByRole("button", { name: BOTTOM_BUTTON }));

    expect(hoisted.push).toHaveBeenCalledTimes(1);
    expect(hoisted.push).toHaveBeenCalledWith("/register");
  });

  it("niezalogowany: okres próbny na planie Basic — pod kartami i w sekcji na dole, bez obietnicy Pro", async () => {
    render(<PricingPlans />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.getByTestId(TRIAL_NOTE_ID).textContent).toBe(
      `${TRIAL_DAYS} dni okresu próbnego na planie Basic, bez zobowiązań.`,
    );
    expect(screen.getAllByText(trialOfferText(), { exact: false })).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/próbn\w* na planie Pro|pełne AI/);
  });

  it("sekcja pod kartami ma nagłówek „Gotowy, żeby zacząć?”", async () => {
    render(<PricingPlans />);

    expect(
      await screen.findByRole("heading", { level: 2, name: "Gotowy, żeby zacząć?" }),
    ).toBeInTheDocument();
  });

  it.each([
    ["tylko Pro", [PRO]],
    ["tylko Basic", [BASIC]],
  ])("odpowiedź API %s → komunikat błędu, brak kart", async (_label, plans) => {
    stubPlans(plans);
    render(<PricingPlans />);

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.queryByTestId("plan-price")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plan-card-basic")).not.toBeInTheDocument();
  });
});

describe("PricingPage — wyłącznik AI z serwera", () => {
  it("AI_IN_PLAN nieustawione: karty Basic i Pro z zastrzeżeniem", async () => {
    vi.stubEnv("AI_IN_PLAN", "");
    render(<PricingPage />);

    const notes = await screen.findAllByTestId(AI_NOTE);
    expect(notes).toHaveLength(2);
    for (const note of notes) expect(note).toHaveTextContent(AI_DISABLED_MESSAGE);
  });

  it('AI_IN_PLAN="on": bez zastrzeżenia', async () => {
    vi.stubEnv("AI_IN_PLAN", "on");
    render(<PricingPage />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByTestId(AI_NOTE)).toBeNull();
  });
});

describe('PricingPlans — SOLD_PLAN_SLUG przełączony na "pro"', () => {
  beforeAll(() => {
    hoisted.soldPlanSlug.current = "pro";
  });

  afterAll(() => {
    hoisted.soldPlanSlug.current = hoisted.soldPlanSlug.real;
  });

  it("przycisk rejestracji na karcie Pro, dopisek na karcie Basic, okres próbny na planie Pro; adres bez planu", async () => {
    const user = userEvent.setup();
    render(<PricingPlans />);

    const pro = await screen.findByTestId("plan-card-pro");
    const basic = screen.getByTestId("plan-card-basic");
    expect(within(pro).getByRole("button", { name: CARD_BUTTON })).toBeInTheDocument();
    expect(within(basic).queryByRole("button")).toBeNull();
    expect(within(basic).getByTestId(AFTER_TRIAL_ID)).toHaveTextContent(PLAN_AFTER_TRIAL_TEXT);
    expect(screen.getByTestId(TRIAL_NOTE_ID)).toHaveTextContent(/na planie Pro/);

    await user.click(screen.getByRole("button", { name: BOTTOM_BUTTON }));
    expect(hoisted.push).toHaveBeenCalledWith("/register");
  });
});

describe("PricingPlans — zakup zamknięty (wartość z modułu)", () => {
  it("prawdziwy isPlanPurchaseOpen() zwraca false", () => {
    expect(hoisted.purchaseOpen.real).toBe(false);
  });

  it("niezalogowany: zdanie PURCHASE_CLOSED_NO_CHARGE_TEXT raz, przycisk rejestracji zostaje, brak zdania kontaktowego", async () => {
    render(<PricingPlans />);

    expect((await screen.findByTestId("plan-billing-note")).textContent).toBe(CLOSED_NOTE);
    expect(screen.getAllByText(CLOSED_NOTE)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: CARD_BUTTON })).toHaveLength(1);
    expect(screen.getByRole("button", { name: BOTTOM_BUTTON })).toBeInTheDocument();
    expect(screen.queryByTestId("plan-purchase-closed")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Stripe/);
  });

  describe("zalogowany", () => {
    beforeAll(() => {
      hoisted.session.current = { user: { id: "u1" } };
    });

    afterAll(() => {
      hoisted.session.current = null;
    });

    it("brak jakiegokolwiek przycisku, jest zdanie kontaktowe z linkiem mailto", async () => {
      render(<PricingPlans />);

      await screen.findByTestId("plan-card-pro");
      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(screen.getByTestId("plan-purchase-closed").textContent).toBe(CONTACT_TEXT);
      expect(screen.getByRole("link", { name: "kontakt@nordsignal.cc" })).toHaveAttribute(
        "href",
        "mailto:kontakt@nordsignal.cc"
      );
      expect(screen.getByTestId("plan-billing-note").textContent).toBe(CLOSED_NOTE);
      expect(screen.queryByTestId(TRIAL_NOTE_ID)).not.toBeInTheDocument();
      expect(screen.queryByTestId(AFTER_TRIAL_ID)).not.toBeInTheDocument();
      expect(mutationFetch).not.toHaveBeenCalled();
    });
  });
});

describe("PricingPlans — użytkownik zalogowany, zakup otwarty (atrapa)", () => {
  beforeAll(() => {
    hoisted.session.current = { user: { id: "u1" } };
    hoisted.purchaseOpen.current = true;
  });

  afterAll(() => {
    hoisted.session.current = null;
    hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
  });

  beforeEach(() => {
    vi.mocked(mutationFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    } as Response);
  });

  it("zdanie o płatności kartą, przypis o cenach brutto, brak zdania kontaktowego", async () => {
    render(<PricingPlans />);

    expect((await screen.findByTestId("plan-billing-note")).textContent).toBe(OPEN_NOTE);
    expect(screen.getByTestId("plan-price-footnote").textContent).toBe(FOOTNOTE);
    expect(screen.queryByTestId("plan-purchase-closed")).not.toBeInTheDocument();
  });

  it("przycisk „Wykup subskrypcję” na każdej karcie i na dole, brak „za darmo” i tekstu o okresie próbnym", async () => {
    render(<PricingPlans />);

    await screen.findByTestId("plan-card-pro");
    for (const slug of PLANS_ON_SALE) {
      expect(within(screen.getByTestId(`plan-card-${slug}`)).getByRole("button", { name: PAID_BUTTON })).toBeInTheDocument();
    }
    expect(screen.getAllByRole("button", { name: PAID_BUTTON })).toHaveLength(PLANS_ON_SALE.length + 1);
    expect(screen.queryByRole("button", { name: /za darmo/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId(TRIAL_NOTE_ID)).not.toBeInTheDocument();
    expect(screen.queryByTestId(AFTER_TRIAL_ID)).not.toBeInTheDocument();
  });

  it.each([0, 1, 2])(
    "kliknięcie przycisku „Wykup subskrypcję” nr %i po zaznaczeniu zgody → mutationFetch raz, push ani razu",
    async (index) => {
      const user = userEvent.setup();
      render(<PricingPlans />);

      const buttons = await screen.findAllByRole("button", { name: PAID_BUTTON });
      await user.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
      await user.click(buttons[index]!);

      await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
      expect(hoisted.push).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.getAllByRole("button", { name: PAID_BUTTON })).toHaveLength(PLANS_ON_SALE.length + 1)
      );
    }
  );
  it("pole zgody: pełne zdanie z wersją regulaminu i odnośnikiem do regulaminu w nowej karcie", async () => {
    render(<PricingPlans />);

    const field = await screen.findByTestId("checkout-terms-consent");
    expect(field.textContent).toBe(CONSENT_TEXT);
    const link = within(field).getByRole("link", { name: "regulamin" });
    expect(link).toHaveAttribute("href", LEGAL_DOCUMENTS.terms.href);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("bez zaznaczenia zgody każdy przycisk zakupu jest nieaktywny i nic nie wysyła", async () => {
    const user = userEvent.setup();
    render(<PricingPlans />);

    const buttons = await screen.findAllByRole("button", { name: PAID_BUTTON });
    for (const button of buttons) expect(button).toBeDisabled();
    await user.click(buttons[0]!);
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it("po zaznaczeniu zgody żądanie wysyła planSlug i acceptedTermsVersion z rejestru dokumentów", async () => {
    const user = userEvent.setup();
    render(<PricingPlans />);

    await screen.findByTestId("plan-card-pro");
    await user.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    await user.click(within(screen.getByTestId("plan-card-pro")).getByRole("button", { name: PAID_BUTTON }));

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mutationFetch).mock.calls[0]![1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ planSlug: "pro", acceptedTermsVersion: TERMS_VERSION }),
    });
  });

  it.each([
    ["TERMS_VERSION_MISMATCH", "Regulamin zmienił się, gdy strona była otwarta.", false],
    ["DPA_ACCEPTANCE_REQUIRED", "Potrzebujemy akceptacji umowy powierzenia.", true],
  ])("409 %s: komunikat trasy pokazany salonowi", async (code, error, stillChecked) => {
    vi.mocked(mutationFetch).mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ success: false, code, error }),
    } as Response);
    const user = userEvent.setup();
    render(<PricingPlans />);

    await screen.findByTestId("plan-card-basic");
    const checkbox = screen.getByRole("checkbox", { name: CONSENT_LABEL });
    await user.click(checkbox);
    await user.click(within(screen.getByTestId("plan-card-basic")).getByRole("button", { name: PAID_BUTTON }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(error));
    // Inna wersja regulaminu: zgoda dotyczyła poprzedniej, więc zaznaczenie znika.
    await waitFor(() => (stillChecked ? expect(checkbox).toBeChecked() : expect(checkbox).not.toBeChecked()));
  });
});
