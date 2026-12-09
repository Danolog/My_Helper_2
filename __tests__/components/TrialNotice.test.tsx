/**
 * Komunikat okresu próbnego w panelu subskrypcji.
 *
 * Zakup otwarty (`isPlanPurchaseOpen()` = true, atrapa modułu features):
 * przycisk „Wykup subskrypcję” (aktywny po zaznaczeniu zgody na regulamin) woła
 * onChangePlan ze slugiem i wersją regulaminu,
 * z planOnSaleOr(plan.slug) (na prawdziwej liście PLANS_ON_SALE), tekst ceny
 * po okresie próbnym pochodzi z wiersza allPlans o tym samym slugu.
 *
 * Zakup zamknięty (wartość z prawdziwego modułu, false): brak przycisku
 * i ceny, w ich miejscu zdanie z adresem kontaktowym; w ostatnich 3 dniach
 * zdanie o trybie tylko do odczytu bez wezwania do zakupu.
 *
 * Przy statusie "active" komponent nic nie renderuje.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PURCHASE_CLOSED_CONTACT_TEXT,
  TrialNotice,
} from "@/app/dashboard/subscription/_components/trial-notice";
import type {
  AllPlansMap,
  PlanData,
  SubscriptionData,
} from "@/app/dashboard/subscription/_types";
import { PRICE_MISSING_CONTACT_TEXT } from "@/app/dashboard/subscription/_components/panel-purchase";
import { TRIAL_FORFEIT_ON_PURCHASE_TEXT } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";
import {
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  TRIAL_ENDED_READ_ONLY_TITLE,
} from "@/lib/salon-read-only";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const flags = vi.hoisted(() => ({ purchaseOpen: false, real: false }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  flags.real = actual.isPlanPurchaseOpen();
  return {
    ...actual,
    isPlanPurchaseOpen: () => flags.purchaseOpen,
  };
});

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const BUY_BUTTON = /Wykup subskrypcję/;
const READ_ONLY_TEXT =
  "Po zakończeniu okresu próbnego panel przejdzie w tryb tylko do odczytu.";

/**
 * Widoczny tekst zdania z ceną po okresie próbnym (bez elementów sr-only),
 * np. „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)”. Przypis o cenach brutto renderuje
 * karta planu, w której stoi komunikat (SubscriptionPanelPrice.test.tsx).
 */
function priceSentence(): string {
  const sentence = screen.getByTestId("plan-price-gross").parentElement as HTMLElement;
  const clone = sentence.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

function trialSubscription(
  overrides: Partial<SubscriptionData> = {},
): SubscriptionData {
  const now = Date.now();
  return {
    id: "sub-row-1",
    salonId: "salon-1",
    planId: "plan-1",
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    status: "trialing",
    trialEndsAt: new Date(now + 7 * DAY_MS).toISOString(),
    currentPeriodStart: null,
    currentPeriodEnd: null,
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
    createdAt: new Date(now - 7 * DAY_MS).toISOString(),
    ...overrides,
  };
}

function nearEndSubscription(): SubscriptionData {
  return trialSubscription({
    trialEndsAt: new Date(Date.now() + 2 * DAY_MS - 60 * 1000).toISOString(),
  });
}

function planWithSlug(slug: string, price = "49.00"): PlanData {
  return {
    id: "plan-1",
    name: "Plan",
    slug,
    priceMonthly: price,
    features: [],
    isActive: true,
  };
}

function renderNotice(
  subscription: SubscriptionData,
  plan: PlanData,
  allPlans: AllPlansMap = { basic: planWithSlug("basic") },
) {
  const onChangePlan = vi.fn().mockResolvedValue(undefined);
  render(
    <TrialNotice
      subscription={subscription}
      plan={plan}
      allPlans={allPlans}
      aiTier="none"
      changePlanLoading={false}
      onChangePlan={onChangePlan}
    />,
  );
  return onChangePlan;
}

describe("TrialNotice — zakup zamknięty (atrapa)", () => {
  beforeEach(() => {
    flags.purchaseOpen = false;
  });

  // Wyzwalacz: od PR5 zakup jest otwarty; zachowanie przy zamkniętym zakupie
  // (wycofanie przełącznika) sprawdza atrapa w tym bloku.
  it("prawdziwy isPlanPurchaseOpen() zwraca true (zakup otwarty od PR5)", () => {
    expect(flags.real).toBe(true);
  });

  it("brak przycisku „Wykup subskrypcję” i ceny po okresie próbnym, jest zdanie z adresem kontaktowym", () => {
    renderNotice(trialSubscription(), planWithSlug("basic"));

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/po okresie próbnym/)).toBeNull();
    expect(screen.getByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeInTheDocument();
    expect(PURCHASE_CLOSED_CONTACT_TEXT).toContain(SUPPORT_CONTACT);
  });

  it("ponad 3 dni do końca: zdanie z nazwą planu i datą końca, bez liczby dni okresu próbnego", () => {
    renderNotice(trialSubscription(), planWithSlug("basic"));

    expect(
      screen.getByText(/^Korzystasz z planu Plan w okresie próbnym\. Okres próbny kończy się /),
    ).toBeInTheDocument();
    // Przy wyłączonym AI plan nie działa w pełni (recenzja CRCO #638, M1).
    expect(screen.queryByText(/pełnych funkcji/)).toBeNull();
    expect(screen.queryByText(/14-dniowego/)).toBeNull();
  });

  it("2 dni do końca: zdanie o trybie tylko do odczytu bez wezwania do zakupu", () => {
    renderNotice(nearEndSubscription(), planWithSlug("basic"));

    expect(screen.getByText("Okres próbny kończy się za 2 dni!")).toBeInTheDocument();
    expect(screen.getByText(READ_ONLY_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(/wykup subskrypcję/i)).toBeNull();
    expect(screen.getByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeInTheDocument();
  });

  it("pusta lista planów: render bez wyjątku, zdanie kontaktowe jest", () => {
    expect(() =>
      renderNotice(trialSubscription(), planWithSlug("pro", "149.00"), {}),
    ).not.toThrow();
    expect(screen.getByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeInTheDocument();
  });
});

describe("TrialNotice — zakup otwarty (atrapa)", () => {
  beforeEach(() => {
    flags.purchaseOpen = true;
  });

  it("bez zaznaczenia zgody na regulamin przycisk „Wykup subskrypcję” jest nieaktywny i nie woła onChangePlan", () => {
    const onChangePlan = renderNotice(trialSubscription(), planWithSlug("basic"));

    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onChangePlan).not.toHaveBeenCalled();
    expect(screen.getByTestId("checkout-terms-consent")).toHaveTextContent(`regulamin w wersji ${TERMS_VERSION}`);
  });

  it("trwający okres próbny: pole zgody ma zdanie o przepadających dniach okresu próbnego", () => {
    renderNotice(trialSubscription(), planWithSlug("basic"));

    expect(screen.getByTestId("checkout-trial-forfeit")).toHaveTextContent(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
    expect(screen.getByTestId("checkout-terms-consent")).toContainElement(screen.getByTestId("checkout-trial-forfeit"));
  });

  it('okres próbny na planie "gold" (poza sprzedażą): klik „Wykup subskrypcję” woła onChangePlan raz z "basic"', () => {
    const onChangePlan = renderNotice(trialSubscription(), planWithSlug("gold"));

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith("basic", TERMS_VERSION);
    expect(screen.queryByText(PURCHASE_CLOSED_CONTACT_TEXT)).toBeNull();
  });

  it("409 TERMS_VERSION_MISMATCH po kliknięciu: zgoda wyczyszczona, przycisk zakupu znów nieaktywny", async () => {
    const onChangePlan = renderNotice(trialSubscription(), planWithSlug("basic"));
    onChangePlan.mockResolvedValue("TERMS_VERSION_MISMATCH");

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked());
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });

  it("inna odmowa niż wersja regulaminu: zaznaczenie zgody zostaje", async () => {
    const onChangePlan = renderNotice(trialSubscription(), planWithSlug("basic"));
    onChangePlan.mockResolvedValue("BILLING_DATA_MISSING");

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    await waitFor(() => expect(onChangePlan).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).toBeChecked();
  });

  it('okres próbny na planie "basic": klik „Wykup subskrypcję” woła onChangePlan raz z "basic"', () => {
    const onChangePlan = renderNotice(trialSubscription(), planWithSlug("basic"));

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith("basic", TERMS_VERSION);
  });

  it.each(PLANS_ON_SALE)(
    'okres próbny na planie "%s" z PLANS_ON_SALE: klik „Wykup subskrypcję” woła onChangePlan raz z tym samym slugiem',
    (slug) => {
      const onChangePlan = renderNotice(trialSubscription(), planWithSlug(slug), { basic: planWithSlug("basic"), [slug]: planWithSlug(slug) });

      fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

      expect(onChangePlan).toHaveBeenCalledTimes(1);
      expect(onChangePlan).toHaveBeenCalledWith(slug, TERMS_VERSION);
    },
  );

  it('status "active" z datą końca okresu próbnego w przyszłości: komponent nic nie renderuje', () => {
    const { container } = render(
      <TrialNotice
        subscription={trialSubscription({ status: "active" })}
        plan={planWithSlug("pro")}
        allPlans={{ basic: planWithSlug("basic") }}
        aiTier="none"
        changePlanLoading={false}
        onChangePlan={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it('okres próbny na planie "gold" (poza sprzedażą) 149.00, wiersz "basic" na liście 49.00: tekst „60,27 zł/miesiąc brutto (49 zł netto + 23% VAT) po okresie próbnym”, brak tekstu z 149, klik woła onChangePlan z "basic"', () => {
    const onChangePlan = renderNotice(
      trialSubscription(),
      planWithSlug("gold", "149.00"),
      { basic: planWithSlug("basic", "49.00") },
    );

    expect(priceSentence()).toBe("60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)");
    expect(screen.queryByText(/149/)).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith("basic", TERMS_VERSION);
  });

  it('okres próbny na planie "basic" 49.00, wiersz "basic" na liście 59.00: tekst „72,57 zł/miesiąc brutto (59 zł netto + 23% VAT) po okresie próbnym”', () => {
    renderNotice(trialSubscription(), planWithSlug("basic", "49.00"), {
      basic: planWithSlug("basic", "59.00"),
    });

    expect(priceSentence()).toBe("72,57 zł/miesiąc brutto (59 zł netto + 23% VAT)");
    expect(screen.queryByText(/49 zł/)).toBeNull();
  });

  it("w trakcie okresu próbnego blok zakupu bez „po okresie próbnym”, jest zdanie o pobraniu od razu", () => {
    renderNotice(trialSubscription(), planWithSlug("basic", "49.00"));

    const purchase = screen.getByTestId("panel-purchase");
    expect(purchase.textContent).not.toMatch(/po okresie próbnym/);
    expect(purchase.textContent).toContain(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
  });

  it('pusta lista planów: brak tekstu „po okresie próbnym”, przycisk „Wykup subskrypcję” jest nieaktywny i nie woła onChangePlan', () => {
    const onChangePlan = renderNotice(
      trialSubscription(),
      planWithSlug("gold", "149.00"),
      {},
    );

    expect(screen.queryByText(/po okresie próbnym/)).toBeNull();
    expect(screen.getByText(PRICE_MISSING_CONTACT_TEXT)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));

    expect(onChangePlan).not.toHaveBeenCalled();
  });

  it('wiersz "basic" na liście z ceną "abc": render bez wyjątku, brak tekstu „po okresie próbnym”, przycisk „Wykup subskrypcję” jest', () => {
    expect(() =>
      renderNotice(trialSubscription(), planWithSlug("basic", "49.00"), {
        basic: planWithSlug("basic", "abc"),
      }),
    ).not.toThrow();

    expect(screen.queryByText(/po okresie próbnym/)).toBeNull();
    expect(
      screen.getByRole("button", { name: BUY_BUTTON }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeDisabled();
  });

  it('2 dni do końca okresu próbnego na planie "gold" (poza sprzedażą) 149.00, wiersz "basic" na liście 49.00: komunikat „kończy się za 2 dni”, wezwanie do zakupu i tekst ceny', () => {
    renderNotice(
      nearEndSubscription(),
      planWithSlug("gold", "149.00"),
      { basic: planWithSlug("basic", "49.00") },
    );

    expect(
      screen.getByText("Okres próbny kończy się za 2 dni!"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${READ_ONLY_TEXT} Aby zachować pełny dostęp, wykup subskrypcję.`),
    ).toBeInTheDocument();
    expect(priceSentence()).toBe("60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)");
  });

  it('okres próbny na planie "basic" 49.00, wiersz "basic" na liście 49.00: żaden tekst komponentu nie zawiera „PLN”, a kwota netto stoi tylko w dopisku „netto + 23% VAT”', () => {
    renderNotice(trialSubscription(), planWithSlug("basic", "49.00"), {
      basic: planWithSlug("basic", "49.00"),
    });

    expect(screen.queryByText(/PLN/)).toBeNull();
    // Cena netto stoi tylko z gwiazdką (wybór planu) albo w dopisku „netto + 23% VAT” kwoty brutto.
    expect(document.body.textContent).not.toMatch(/\b49 zł(?!\*| netto \+ 23% VAT)/);
    expect(document.body.textContent).toContain("60,27 zł/miesiąc brutto");
  });
});

describe("TrialNotice — wygląd na tokenach motywu", () => {
  it("zwykły stan: powierzchnia --accent z paskiem --primary, bez surowej palety", () => {
    renderNotice(trialSubscription(), planWithSlug("basic"));

    const notice = screen.getByTestId("trial-notice");
    expect(notice).toHaveAttribute("data-tone", "normal");
    expect(notice.className).toContain("bg-primary/15");
    expect(notice.className).toContain("border-l-primary");
    expect(notice.outerHTML).not.toMatch(/\b(?:bg|text|border)-(?:blue|amber|indigo)-\d/);
  });

  it("ostatnie dni: wyspa --warning z pełną ramką, nagłówek w kolorze ostrzeżenia", () => {
    renderNotice(nearEndSubscription(), planWithSlug("basic"));

    const notice = screen.getByTestId("trial-notice");
    expect(notice).toHaveAttribute("data-tone", "near-end");
    expect(notice.className).toContain("bg-warning/10");
    expect(notice.className).toContain("border-warning");
    expect(screen.getByText("Okres próbny kończy się za 2 dni!").className).toContain("text-warning");
    expect(notice.outerHTML).not.toMatch(/\b(?:bg|text|border)-(?:blue|amber|indigo)-\d/);
  });
});

describe("TrialNotice — okres próbny po terminie (tryb tylko do odczytu, D2)", () => {
  function endedSubscription(): SubscriptionData {
    return trialSubscription({
      trialEndsAt: new Date(Date.now() - 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 14 * DAY_MS).toISOString(),
    });
  }

  it("tytuł „Okres próbny zakończony – panel w trybie tylko do odczytu”, nie „kończy się za 0 dni”", () => {
    flags.purchaseOpen = false;
    renderNotice(endedSubscription(), planWithSlug("basic"));

    expect(screen.getByText(TRIAL_ENDED_READ_ONLY_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(/za 0 dni/)).toBeNull();
    expect(screen.getByTestId("trial-notice")).toHaveAttribute("data-trial-ended", "true");
    expect(screen.getByText(READ_ONLY_BANNER_TEXT)).toBeInTheDocument();
  });

  it("zakup otwarty: treść z wezwaniem do wykupu", () => {
    flags.purchaseOpen = true;
    renderNotice(endedSubscription(), planWithSlug("basic"));

    expect(screen.getByText(`${READ_ONLY_BANNER_TEXT} ${READ_ONLY_PURCHASE_TEXT}`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: BUY_BUTTON })).toBeInTheDocument();
  });

  it("zakup otwarty: blok zakupu bez „po okresie próbnym”, kwota brutto jest", () => {
    flags.purchaseOpen = true;
    renderNotice(endedSubscription(), planWithSlug("basic", "49.00"));

    expect(screen.getByTestId("panel-purchase").textContent).not.toMatch(/po okresie próbnym/);
    expect(priceSentence()).toBe("60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)");
  });

  it("zakup otwarty: pole zgody bez zdania o przepadających dniach (okresu próbnego już nie ma)", () => {
    flags.purchaseOpen = true;
    renderNotice(endedSubscription(), planWithSlug("basic"));

    expect(screen.getByTestId("checkout-terms-consent")).toBeInTheDocument();
    expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
    expect(screen.queryByText(TRIAL_FORFEIT_ON_PURCHASE_TEXT)).toBeNull();
  });

  it("trwający okres próbny: bez znacznika końca i bez tytułu trybu tylko do odczytu", () => {
    flags.purchaseOpen = false;
    renderNotice(trialSubscription(), planWithSlug("basic"));

    expect(screen.queryByText(TRIAL_ENDED_READ_ONLY_TITLE)).toBeNull();
    expect(screen.getByTestId("trial-notice")).not.toHaveAttribute("data-trial-ended");
  });
});

describe("TrialNotice — okres próbny bez prawidłowej ceny planu", () => {
  beforeEach(() => {
    flags.purchaseOpen = true;
  });

  it.each([undefined, "abc"])("cena %s: bez kwoty, zdanie z kontaktem, przycisk nieaktywny, onChangePlan nie woła", (price) => {
    const badPlan = { ...planWithSlug("basic"), priceMonthly: price as string };
    const onChangePlan = renderNotice(trialSubscription(), badPlan, { basic: badPlan });

    expect(screen.queryByTestId("plan-price-gross")).toBeNull();
    expect(screen.getByText(PRICE_MISSING_CONTACT_TEXT)).toBeInTheDocument();
    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onChangePlan).not.toHaveBeenCalled();
  });
});

describe("TrialNotice — licznik dni okresu próbnego", () => {
  beforeEach(() => {
    flags.purchaseOpen = false;
  });

  it("nowy okres próbny z przesunięciem o milisekundy (koniec liczony po now() bazy): „0 z 14 dni”, nie „0 z 15”", () => {
    const created = Date.now() - 1000;
    renderNotice(
      trialSubscription({
        createdAt: new Date(created).toISOString(),
        trialEndsAt: new Date(created + 14 * DAY_MS + 40).toISOString(),
      }),
      planWithSlug("basic"),
    );

    expect(screen.getByText("0 z 14 dni wykorzystanych")).toBeInTheDocument();
    expect(screen.queryByText(/z 15 dni/)).toBeNull();
    expect(screen.getByText("Okres próbny - pozostało 14 dni")).toBeInTheDocument();
  });

  it("połowa okresu (7 dni za, 7 przed): „7 z 14 dni wykorzystanych”", () => {
    renderNotice(trialSubscription(), planWithSlug("basic"));

    expect(screen.getByText("7 z 14 dni wykorzystanych")).toBeInTheDocument();
  });
});
