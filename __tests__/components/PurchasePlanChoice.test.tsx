/**
 * Wybór planu przy zakupie w panelu subskrypcji (regulamin, wersja z płatnościami:
 * „Przy zakupie salon wybiera plan Basic albo Pro”).
 *
 * W każdym miejscu, gdzie panel pozwala kupić plan (okres próbny, okres próbny po
 * terminie = tryb tylko do odczytu, subskrypcja anulowana, brak subskrypcji), salon
 * wybiera plan z PLANS_ON_SALE; domyślnie zaznaczony jest bieżący plan salonu.
 * Przy wyborze cena netto z gwiazdką i przypis o VAT, w bloku zakupu kwota brutto
 * wybranego planu. Zakup zamknięty flagą albo odmowa nowego zakupu do terminu
 * (purchaseBlockedUntil) = bez wyboru.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import { NoSubscription } from "@/app/dashboard/subscription/_components/no-subscription";
import { PlanActions } from "@/app/dashboard/subscription/_components/plan-actions";
import { TrialNotice } from "@/app/dashboard/subscription/_components/trial-notice";
import type {
  AllPlansMap,
  ChangePlanHandler,
  PlanData,
  SubscriptionData,
} from "@/app/dashboard/subscription/_types";
import { AI_DISABLED_MESSAGE, type AITier } from "@/lib/ai/plan-ai-limits";
import { TERMS_VERSION_MISMATCH_CODE } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";
import { PLAN_AI_FEATURE_ROWS, PLAN_FEATURES } from "@/lib/plan-features";
import { PRICE_NET_FOOTNOTE } from "@/lib/plan-price";

const flags = vi.hoisted(() => ({ purchaseOpen: true }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => flags.purchaseOpen };
});

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMS_VERSION = LEGAL_DOCUMENTS.terms.version!;
const CONSENT_LABEL = /Akceptuję regulamin w wersji/;
const BUY_BUTTON = /Wykup subskrypcję/;
const BASIC_GROSS = "60,27 zł/miesiąc brutto (49 zł netto + 23% VAT)";
const PRO_GROSS = "97,17 zł/miesiąc brutto (79 zł netto + 23% VAT)";
const BASIC_NET = "49 zł* / miesiąc";
const PRO_NET = "79 zł* / miesiąc";

const basic: PlanData = {
  id: "plan-basic",
  name: "Basic",
  slug: "basic",
  priceMonthly: "49.00",
  features: ["Kalendarz"],
  isActive: true,
};
const pro: PlanData = {
  id: "plan-pro",
  name: "Pro",
  slug: "pro",
  priceMonthly: "79.00",
  features: ["Wszystko z planu Basic", "Asystent"],
  isActive: true,
};
const ALL_PLANS: AllPlansMap = { basic, pro };

function subscription(plan: PlanData, overrides: Partial<SubscriptionData> = {}): SubscriptionData {
  const now = Date.now();
  return {
    id: "sub-row-1",
    salonId: "salon-1",
    planId: plan.id,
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

function trialEnded(plan: PlanData): SubscriptionData {
  return subscription(plan, {
    trialEndsAt: new Date(Date.now() - 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 14 * DAY_MS).toISOString(),
  });
}

function canceled(plan: PlanData): SubscriptionData {
  return subscription(plan, {
    status: "canceled",
    trialEndsAt: null,
    currentPeriodStart: "2026-10-01T00:00:00.000Z",
    currentPeriodEnd: "2026-11-01T00:00:00.000Z",
    canceledAt: "2026-10-15T00:00:00.000Z",
  });
}

function onChangePlanMock() {
  return vi.fn<ChangePlanHandler>().mockResolvedValue(null);
}

function renderTrial(plan: PlanData, sub = subscription(plan), allPlans = ALL_PLANS, aiTier: AITier = "none") {
  const onChangePlan = onChangePlanMock();
  render(
    <TrialNotice
      subscription={sub}
      plan={plan}
      allPlans={allPlans}
      aiTier={aiTier}
      changePlanLoading={false}
      onChangePlan={onChangePlan}
    />,
  );
  return onChangePlan;
}

function renderCanceled(
  plan: PlanData,
  purchaseBlockedUntil: string | null = null,
  allPlans = ALL_PLANS,
  aiTier: AITier = "none",
) {
  const onChangePlan = onChangePlanMock();
  render(
    <PlanActions
      subscription={canceled(plan)}
      plan={plan}
      allPlans={allPlans}
      purchaseBlockedUntil={purchaseBlockedUntil}
      aiTier={aiTier}
      changePlanLoading={false}
      cancelLoading={false}
      onChangePlan={onChangePlan}
      onCancel={vi.fn()}
      onRefresh={vi.fn()}
    />,
  );
  return onChangePlan;
}

function renderNoSubscription(allPlans = ALL_PLANS, aiTier: AITier = "none") {
  const onChangePlan = onChangePlanMock();
  render(<NoSubscription allPlans={allPlans} aiTier={aiTier} changePlanLoading={false} onChangePlan={onChangePlan} />);
  return onChangePlan;
}

/** Opcja planu w grupie wyboru (etykieta zaczyna się nazwą planu). */
function planRadio(name: string) {
  return within(screen.getByRole("radiogroup", { name: "Wybierz plan" })).getByRole("radio", {
    name: new RegExp(`^${name}\\b`),
  });
}

/** Wybór planu, zgoda na regulamin i klik „Wykup subskrypcję”. */
function buy(planName: string) {
  fireEvent.click(planRadio(planName));
  fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
  fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));
}

/** Tekst widoczny na ekranie: bez elementów sr-only. */
function visibleText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".sr-only").forEach((node) => node.remove());
  return clone.textContent ?? "";
}

beforeEach(() => {
  flags.purchaseOpen = true;
});

describe("regresja: przy zakupie salon wybiera Basic albo Pro", () => {
  it("salon na Pro w okresie próbnym kupuje Basic", () => {
    const onChangePlan = renderTrial(pro);
    buy("Basic");
    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith("basic", TERMS_VERSION);
  });

  it("salon Basic po okresie próbnym (tryb tylko do odczytu) kupuje Pro", () => {
    const onChangePlan = renderTrial(basic, trialEnded(basic));
    buy("Pro");
    expect(onChangePlan).toHaveBeenCalledWith("pro", TERMS_VERSION);
  });

  it("salon Basic z anulowaną subskrypcją kupuje Pro", () => {
    const onChangePlan = renderCanceled(basic);
    buy("Pro");
    expect(onChangePlan).toHaveBeenCalledWith("pro", TERMS_VERSION);
  });

  it("salon bez subskrypcji kupuje Pro", () => {
    const onChangePlan = renderNoSubscription();
    buy("Pro");
    expect(onChangePlan).toHaveBeenCalledWith("pro", TERMS_VERSION);
  });
});

type StateCase = {
  name: string;
  current: PlanData;
  other: PlanData;
  render: () => ReturnType<typeof onChangePlanMock>;
};

const STATES: StateCase[] = [
  { name: "okres próbny, Basic", current: basic, other: pro, render: () => renderTrial(basic) },
  { name: "okres próbny, Pro", current: pro, other: basic, render: () => renderTrial(pro) },
  { name: "tryb tylko do odczytu po okresie próbnym, Basic", current: basic, other: pro, render: () => renderTrial(basic, trialEnded(basic)) },
  { name: "tryb tylko do odczytu po okresie próbnym, Pro", current: pro, other: basic, render: () => renderTrial(pro, trialEnded(pro)) },
  { name: "anulowana, Basic", current: basic, other: pro, render: () => renderCanceled(basic) },
  { name: "anulowana, Pro", current: pro, other: basic, render: () => renderCanceled(pro) },
  { name: "brak subskrypcji", current: basic, other: pro, render: () => renderNoSubscription() },
];

const GROSS: Record<string, string> = { basic: BASIC_GROSS, pro: PRO_GROSS };
const NET: Record<string, string> = { basic: BASIC_NET, pro: PRO_NET };

describe.each(STATES)("wybór planu — $name, zakup otwarty", ({ current, other, render: renderState }) => {
  it("grupa „Wybierz plan” z planami z PLANS_ON_SALE, zaznaczony bieżący plan, cena netto z gwiazdką przy każdym", () => {
    renderState();

    const group = screen.getByRole("radiogroup", { name: "Wybierz plan" });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(PLANS_ON_SALE.length);
    expect(planRadio(current.name)).toBeChecked();
    expect(planRadio(other.name)).not.toBeChecked();
    for (const slug of PLANS_ON_SALE) {
      expect(visibleText(within(group).getByTestId(`plan-choice-price-${slug}`))).toBe(NET[slug]);
    }
  });

  it("grupa wskazuje przypis „netto + 23% VAT” przez aria-describedby, a każda cena z gwiazdką ten sam przypis", () => {
    renderState();

    const group = screen.getByRole("radiogroup", { name: "Wybierz plan" });
    const footnoteId = group.getAttribute("aria-describedby");
    expect(footnoteId).toBeTruthy();
    const footnote = document.getElementById(footnoteId!);
    expect(footnote).toHaveTextContent(PRICE_NET_FOOTNOTE);
    for (const slug of PLANS_ON_SALE) {
      expect(within(group).getByTestId(`plan-choice-price-${slug}`)).toHaveAttribute("aria-describedby", footnoteId);
    }
  });

  it("kwota brutto w bloku zakupu idzie za wybranym planem", () => {
    renderState();

    expect(visibleText(screen.getByTestId("plan-price-gross"))).toBe(GROSS[current.slug]);
    fireEvent.click(planRadio(other.name));
    expect(planRadio(other.name)).toBeChecked();
    expect(visibleText(screen.getByTestId("plan-price-gross"))).toBe(GROSS[other.slug]);
  });

  it("bez zmiany wyboru zakup idzie na bieżący plan", () => {
    const onChangePlan = renderState();

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: BUY_BUTTON }));
    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith(current.slug, TERMS_VERSION);
  });

  it("zakup drugiego planu: onChangePlan raz, z jego slugiem i wersją regulaminu", () => {
    const onChangePlan = renderState();

    buy(other.name);
    expect(onChangePlan).toHaveBeenCalledTimes(1);
    expect(onChangePlan).toHaveBeenCalledWith(other.slug, TERMS_VERSION);
  });

  it("zmiana planu po zaznaczeniu zgody czyści zgodę (zgoda obejmuje cenę planu)", () => {
    const onChangePlan = renderState();

    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    fireEvent.click(planRadio(other.name));
    expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked();
    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onChangePlan).not.toHaveBeenCalled();
  });

  it("409 TERMS_VERSION_MISMATCH: zgoda odznaczona, wybrany plan zostaje", async () => {
    const onChangePlan = renderState();
    onChangePlan.mockResolvedValue(TERMS_VERSION_MISMATCH_CODE);

    buy(other.name);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: CONSENT_LABEL })).not.toBeChecked());
    expect(planRadio(other.name)).toBeChecked();
  });
});

describe("wybór planu — zakup zamknięty flagą: bez wyboru", () => {
  beforeEach(() => {
    flags.purchaseOpen = false;
  });

  it.each(STATES)("$name: brak grupy wyboru, brak przycisku zakupu", ({ render: renderState }) => {
    renderState();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: BUY_BUTTON })).toBeNull();
  });
});

describe("wybór planu — anulowana z odmową nowego zakupu do terminu (purchaseBlockedUntil): bez wyboru", () => {
  it.each([basic, pro])("plan $name: brak grupy wyboru, brak przycisku zakupu", (plan) => {
    renderCanceled(plan, "2026-12-31T00:00:00.000Z");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("button", { name: BUY_BUTTON })).toBeNull();
    expect(screen.getByText(/Nowy zakup będzie możliwy po/)).toBeInTheDocument();
  });
});

describe("wybór planu — funkcje planu przy opcji", () => {
  it("przy każdym planie lista jego funkcji z allPlans (salon widzi, co daje Pro)", () => {
    renderNoSubscription();

    for (const plan of [basic, pro]) {
      const list = screen.getByTestId(`plan-choice-features-${plan.slug}`);
      const items = within(list).getAllByRole("listitem").map((item) => item.textContent);
      expect(items).toEqual(plan.features);
    }
  });

  it("plan bez wiersza na liście: opcja bez listy funkcji, render bez wyjątku", () => {
    renderNoSubscription({ basic });

    expect(screen.getByTestId("plan-choice-features-basic")).toBeInTheDocument();
    expect(screen.queryByTestId("plan-choice-features-pro")).toBeNull();
  });
});

// AI_IN_PLAN zamknięte (poziom AI none): lista funkcji przy zakupie nie może sugerować,
// że AI działa — ta sama reguła co karta planu (PLAN_AI_FEATURE_ROWS + AI_DISABLED_MESSAGE).
describe("wybór planu — zastrzeżenie AI przy wierszach AI", () => {
  const REAL_PLANS: AllPlansMap = {
    basic: { ...basic, features: [...PLAN_FEATURES.basic] },
    pro: { ...pro, features: [...PLAN_FEATURES.pro] },
  };
  const NOTE = "plan-ai-disabled-note";
  const PLACES = [
    ["okres próbny", (aiTier: AITier) => renderTrial(basic, subscription(basic), REAL_PLANS, aiTier)],
    ["tryb tylko do odczytu", (aiTier: AITier) => renderTrial(basic, trialEnded(basic), REAL_PLANS, aiTier)],
    ["anulowana", (aiTier: AITier) => renderCanceled(basic, null, REAL_PLANS, aiTier)],
    ["brak subskrypcji", (aiTier: AITier) => renderNoSubscription(REAL_PLANS, aiTier)],
  ] as const;

  it.each(PLACES)("%s, poziom none: każdy wiersz AI każdego planu ma AI_DISABLED_MESSAGE, pozostałe nie", (_place, renderPlace) => {
    renderPlace("none");

    for (const slug of PLANS_ON_SALE) {
      const items = within(screen.getByTestId(`plan-choice-features-${slug}`)).getAllByRole("listitem");
      const aiItems = items.filter((item) => PLAN_AI_FEATURE_ROWS.some((row) => item.firstChild?.textContent === row));
      expect(aiItems.length, slug).toBeGreaterThan(0);
      for (const item of items) {
        const note = within(item).queryByTestId(NOTE);
        if (aiItems.includes(item)) expect(note).toHaveTextContent(AI_DISABLED_MESSAGE);
        else expect(note).toBeNull();
      }
    }
  });

  it.each(PLACES.flatMap(([place, renderPlace]) => (["cheap", "full"] as const).map((tier) => [place, tier, renderPlace] as const)))(
    "%s, poziom %s: bez zastrzeżenia przy wierszach AI",
    (_place, tier, renderPlace) => {
      renderPlace(tier);

      expect(screen.getByTestId("plan-choice-features-pro")).toBeInTheDocument();
      expect(screen.queryByTestId(NOTE)).toBeNull();
    },
  );
});

describe("wybór planu — brak ceny planu na liście", () => {
  it("brak wiersza Pro: opcja Pro bez kwoty, po jej wyborze zakup nieaktywny", () => {
    const onChangePlan = renderNoSubscription({ basic });

    const group = screen.getByRole("radiogroup", { name: "Wybierz plan" });
    expect(within(group).queryByTestId("plan-choice-price-pro")).toBeNull();
    expect(within(group).getByTestId("plan-choice-price-missing-pro")).toBeInTheDocument();

    fireEvent.click(planRadio("Pro"));
    fireEvent.click(screen.getByRole("checkbox", { name: CONSENT_LABEL }));
    const button = screen.getByRole("button", { name: BUY_BUTTON });
    expect(button).toBeDisabled();
    expect(screen.getByTestId("panel-purchase-price-missing")).toBeInTheDocument();
    fireEvent.click(button);
    expect(onChangePlan).not.toHaveBeenCalled();
  });

  it("cena w złym formacie: render bez wyjątku, opcja bez kwoty", () => {
    expect(() => renderNoSubscription({ basic, pro: { ...pro, priceMonthly: "abc" } })).not.toThrow();
    expect(screen.getByTestId("plan-choice-price-missing-pro")).toBeInTheDocument();
  });
});

describe("wybór planu w karcie planu (okres próbny)", () => {
  function renderCard(plan: PlanData, sub = subscription(plan)) {
    render(
      <CurrentPlanCard
        subscription={sub}
        plan={plan}
        allPlans={ALL_PLANS}
        scheduledPlan={null}
        access={null}
        purchaseBlockedUntil={null}
        aiTier="none"
        changePlanLoading={false}
        cancelLoading={false}
        cancelDowngradeLoading={false}
        onChangePlan={vi.fn()}
        onCancel={vi.fn()}
        onCancelDowngrade={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );
  }

  it.each([basic, pro])("plan $name: jeden przypis o cenach netto w karcie, grupa wyboru wskazuje właśnie jego", (plan) => {
    renderCard(plan);

    const footnotes = screen.getAllByTestId("plan-price-footnote");
    expect(footnotes).toHaveLength(1);
    const group = screen.getByRole("radiogroup", { name: "Wybierz plan" });
    expect(group.getAttribute("aria-describedby")).toBe(footnotes[0]?.id);
  });

  it.each([basic, pro])("plan $name: jedno miejsce zakupu — bez „Zmień na Pro” i bez adresów do zmiany planu", (plan) => {
    renderCard(plan);

    expect(screen.queryByRole("button", { name: "Zmień na Pro" })).toBeNull();
    expect(screen.queryByTestId("plan-change-contact")).toBeNull();
    expect(screen.queryByTestId("plan-downgrade-contact")).toBeNull();
    expect(screen.getAllByRole("button", { name: BUY_BUTTON })).toHaveLength(1);
  });

  // Okres próbny bez daty końca: TrialNotice nic nie pokazuje, blok zakupu jest w akcjach karty.
  it.each([basic, pro])("plan $name, okres próbny bez daty końca: dokładnie jedno miejsce zakupu", (plan) => {
    renderCard(plan, subscription(plan, { trialEndsAt: null }));

    expect(screen.getAllByRole("button", { name: BUY_BUTTON })).toHaveLength(1);
    expect(screen.getAllByRole("radiogroup", { name: "Wybierz plan" })).toHaveLength(1);
    expect(screen.queryByTestId("plan-change-contact")).toBeNull();
    expect(screen.queryByTestId("plan-downgrade-contact")).toBeNull();
  });

  // Okres próbny prowadzony przez Stripe: trasa zakupu odpowie 409, więc bez wyboru
  // i zakupu; zmianę planu zgłasza się na adres.
  it.each([
    ["Basic", basic, "plan-change-contact"],
    ["Pro", pro, "plan-downgrade-contact"],
  ] as const)("okres próbny w Stripe, plan %s: bez wyboru i zakupu, jest adres", (_name, plan, contactTestId) => {
    renderCard(plan, subscription(plan, { stripeSubscriptionId: "sub_trial_1" }));

    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("button", { name: BUY_BUTTON })).toBeNull();
    expect(screen.queryByTestId("panel-purchase")).toBeNull();
    expect(screen.getByTestId(contactTestId)).toBeInTheDocument();
  });
});
