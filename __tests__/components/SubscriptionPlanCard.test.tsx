/**
 * Karta planu w panelu subskrypcji: akcje i komunikaty zgodne ze stanem
 * dostępu z serwera (`access`) i z wierszem subskrypcji.
 *
 * Termin odmowy nowego zakupu (`purchaseBlockedUntil`) pochodzi z serwera.
 * Gdy jest ustawiony, panel nie proponuje ponownego zakupu, tylko podaje
 * termin, po którym będzie on możliwy.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterAll, beforeEach, afterEach } from "vitest";
import { CurrentPlanCard } from "@/app/dashboard/subscription/_components/current-plan-card";
import { formatDate } from "@/app/dashboard/subscription/_types";
import type {
  AccessData,
  PlanData,
  SubscriptionData,
} from "@/app/dashboard/subscription/_types";

// Testy ponownego zakupu zakładają otwarty zakup planu; stan zamknięty sprawdza osobny test niżej.
const purchase = vi.hoisted(() => ({ open: true }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => purchase.open };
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

const NOW = new Date("2026-11-19T12:00:00.000Z");
const UNTIL = "2026-12-19T12:00:00.000Z";
const REAL_ID = "sub_1Real";
const SIM_ID = "sim_sub_1";

const BLOCKED_TEXT = "Nowy zakup będzie możliwy po 19 grudnia 2026.";
const NEW_PURCHASE_AFTER_TEXT = "Nowy zakup będzie możliwy po tym terminie.";
const CONTACT_SUPPORT_TEXT = "W sprawie zaległej płatności skontaktuj się z obsługą.";

const PLAN: PlanData = {
  id: "plan-pro",
  name: "Pro",
  slug: "pro",
  priceMonthly: "149.00",
  features: ["Wszystko z planu Basic", "Asystent AI"],
  isActive: true,
};

function subscription(overrides: Partial<SubscriptionData>): SubscriptionData {
  return {
    id: "sub-row-1",
    salonId: "salon-1",
    planId: PLAN.id,
    stripeSubscriptionId: REAL_ID,
    stripeCustomerId: "cus_1",
    status: "canceled",
    trialEndsAt: null,
    currentPeriodStart: "2026-11-19T12:00:00.000Z",
    currentPeriodEnd: UNTIL,
    canceledAt: "2026-11-10T12:00:00.000Z",
    scheduledPlanId: null,
    scheduledChangeAt: null,
    createdAt: "2026-10-19T12:00:00.000Z",
    ...overrides,
  };
}

function access(overrides: Partial<AccessData>): AccessData {
  return { state: "canceled", mode: "full", planSlug: "pro", until: UNTIL, ...overrides };
}

const READ_ONLY: Partial<AccessData> = { mode: "read_only", planSlug: null, until: null };

function renderCard(
  sub: SubscriptionData,
  accessData: AccessData | null,
  purchaseBlockedUntil: string | null,
) {
  return render(
    <CurrentPlanCard
      subscription={sub}
      plan={PLAN}
      allPlans={{ pro: PLAN }}
      scheduledPlan={null}
      access={accessData}
      purchaseBlockedUntil={purchaseBlockedUntil}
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

/** Zakup w panelu po anulowaniu (PanelPurchase): przycisk „Wykup subskrypcję”. Odnośnika do /pricing w panelu nie ma. */
function panelPurchaseButton() {
  expect(document.querySelector('a[href="/pricing"]')).toBeNull();
  return screen.queryByRole("button", { name: /Wykup subskrypcję/ });
}

// Panel formatuje daty w strefie procesu; oczekiwane teksty są zapisane dla Europe/Warsaw.
// Przypięcie przy imporcie, a nie w beforeAll, bo część stałych oczekiwanych tekstów liczy formatDate przy imporcie pliku.
vi.stubEnv("TZ", "Europe/Warsaw");

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  purchase.open = true;
  // Only Date is faked, so user-event timers keep working.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("karta planu: ponowny zakup a stan dostępu", () => {
  it("canceled z pełnym dostępem, prawdziwą subskrypcją Stripe i terminem odmowy z serwera: bez przycisku zakupu, z terminem nowego zakupu", () => {
    renderCard(subscription({}), access({}), UNTIL);

    expect(panelPurchaseButton()).toBeNull();
    expect(screen.getByText(BLOCKED_TEXT)).toBeInTheDocument();
    expect(
      screen.getByText(
        `Anulowano: 10 listopada 2026. Dostęp do funkcji planu jest aktywny do 19 grudnia 2026. ${NEW_PURCHASE_AFTER_TEXT}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Mozesz w kazdej chwili/)).toBeNull();
  });

  it("canceled z pełnym dostępem bez subskrypcji Stripe i bez terminu odmowy z serwera: przycisk zakupu w panelu, bez terminu nowego zakupu", () => {
    renderCard(subscription({ stripeSubscriptionId: null }), access({}), null);

    expect(panelPurchaseButton()).toBeInTheDocument();
    expect(screen.queryByText(BLOCKED_TEXT)).toBeNull();
    expect(
      screen.getByText(
        "Anulowano: 10 listopada 2026. Dostęp do funkcji planu jest aktywny do 19 grudnia 2026. Możesz w każdej chwili ponownie aktywować plan.",
      ),
    ).toBeInTheDocument();
  });

  it("zakup planu zamknięty: canceled z pełnym dostępem bez terminu odmowy nie dostaje przycisku zakupu", () => {
    purchase.open = false;
    renderCard(subscription({ stripeSubscriptionId: null }), access({}), null);

    expect(panelPurchaseButton()).toBeNull();
  });

  it("canceled po terminie (tylko odczyt) z prawdziwą subskrypcją Stripe, bez terminu odmowy z serwera: przycisk zakupu w panelu jest", () => {
    renderCard(subscription({ currentPeriodEnd: "2026-11-01T12:00:00.000Z" }), access(READ_ONLY), null);

    expect(panelPurchaseButton()).toBeInTheDocument();
    expect(screen.queryByText(/Nowy zakup będzie możliwy/)).toBeNull();
  });

  it("past_due z pełnym dostępem, prawdziwą subskrypcją Stripe i terminem odmowy z serwera: termin nowego zakupu, bez linku, komunikat z instrukcją", () => {
    renderCard(
      subscription({ status: "past_due", canceledAt: null }),
      access({ state: "past_due" }),
      UNTIL,
    );

    expect(panelPurchaseButton()).toBeNull();
    expect(screen.getByText(BLOCKED_TEXT)).toBeInTheDocument();
    expect(
      screen.getByText(
        `Ostatnia płatność nie powiodła się. Dostęp do funkcji planu jest aktywny do 19 grudnia 2026. ${NEW_PURCHASE_AFTER_TEXT} ${CONTACT_SUPPORT_TEXT}`,
      ),
    ).toBeInTheDocument();
  });

  it("past_due bez pełnego dostępu i bez terminu odmowy z serwera: bez linku, bez terminu nowego zakupu, komunikat z instrukcją", () => {
    renderCard(
      subscription({ status: "past_due", canceledAt: null, currentPeriodEnd: "2026-11-01T12:00:00.000Z" }),
      access({ state: "past_due", ...READ_ONLY }),
      null,
    );

    expect(panelPurchaseButton()).toBeNull();
    expect(screen.queryByText(/Nowy zakup będzie możliwy/)).toBeNull();
    expect(
      screen.getByText(`Ostatnia płatność nie powiodła się. ${CONTACT_SUPPORT_TEXT}`),
    ).toBeInTheDocument();
  });
});

describe("karta planu: dialog anulowania", () => {
  it("active z prawdziwą subskrypcją Stripe i końcem okresu w przyszłości: dialog podaje dostęp do końca okresu i termin nowego zakupu", async () => {
    const user = userEvent.setup();
    renderCard(subscription({ status: "active", canceledAt: null }), access({ state: "active" }), null);

    expect(screen.queryByText(/Nowy zakup będzie możliwy/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /Anuluj subskrypcję/ }));

    expect(
      await screen.findByText(
        "Zachowasz dostęp do wszystkich funkcji planu Pro do końca bieżącego okresu rozliczeniowego (19 grudnia 2026). Po tym terminie subskrypcja nie zostanie odnowiona.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(NEW_PURCHASE_AFTER_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(/Mozesz ponownie aktywowac/)).toBeNull();
  });

  it("active bez subskrypcji Stripe: dialog pozwala na ponowną aktywację w dowolnym momencie", async () => {
    const user = userEvent.setup();
    renderCard(
      subscription({ status: "active", canceledAt: null, stripeSubscriptionId: null }),
      access({ state: "active" }),
      null,
    );

    await user.click(screen.getByRole("button", { name: /Anuluj subskrypcję/ }));

    expect(
      await screen.findByText("Możesz ponownie aktywować subskrypcję w dowolnym momencie."),
    ).toBeInTheDocument();
    expect(screen.queryByText(NEW_PURCHASE_AFTER_TEXT)).toBeNull();
  });

  it("active z końcem okresu w przeszłości: dialog bez obietnicy dostępu", async () => {
    const user = userEvent.setup();
    renderCard(
      subscription({ status: "active", canceledAt: null, currentPeriodEnd: "2026-11-01T12:00:00.000Z" }),
      access({ state: "active" }),
      null,
    );

    await user.click(screen.getByRole("button", { name: /Anuluj subskrypcję/ }));

    expect(await screen.findByText("Subskrypcja nie zostanie odnowiona.")).toBeInTheDocument();
    expect(screen.queryByText(/Zachowasz dostęp/)).toBeNull();
  });

  it("trialing: brak przycisku „Anuluj subskrypcję”", () => {
    renderCard(
      subscription({
        status: "trialing",
        canceledAt: null,
        stripeSubscriptionId: null,
        trialEndsAt: "2026-11-29T12:00:00.000Z",
      }),
      access({ state: "trialing", until: "2026-11-29T12:00:00.000Z" }),
      null,
    );

    expect(screen.queryByRole("button", { name: /Anuluj subskrypcję/ })).toBeNull();
  });
});

describe("karta planu: nagłówek listy funkcji", () => {
  it("tylko odczyt: nagłówek z nazwą planu wiersza", () => {
    renderCard(subscription({ currentPeriodEnd: "2026-11-01T12:00:00.000Z" }), access(READ_ONLY), null);

    expect(screen.getByRole("heading", { name: "Funkcje planu Pro" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Funkcje w Twoim planie" })).toBeNull();
  });

  it("pełny dostęp: nagłówek „Funkcje w Twoim planie”", () => {
    renderCard(subscription({ status: "active", canceledAt: null }), access({ state: "active" }), null);

    expect(screen.getByRole("heading", { name: "Funkcje w Twoim planie" })).toBeInTheDocument();
  });
});

// Daty z formatDate, liczone przy imporcie pliku w strefie przypiętej wyżej (Europe/Warsaw), tej samej, w której renderuje się karta.
const CANCELED_AT_TEXT = `Anulowano: ${formatDate("2026-11-10T12:00:00.000Z")}.`;
const ACCESS_UNTIL_TEXT = `Dostęp do funkcji planu jest aktywny do ${formatDate(UNTIL)}.`;
const BLOCKED_UNTIL_TEXT = `Nowy zakup będzie możliwy po ${formatDate(UNTIL)}.`;
const CANCELED_REACTIVATE_NOTICE = `${CANCELED_AT_TEXT} ${ACCESS_UNTIL_TEXT} Możesz w każdej chwili ponownie aktywować plan.`;

describe("karta planu: termin odmowy nowego zakupu wyłącznie z właściwości purchaseBlockedUntil", () => {
  it("termin ustawiony przy identyfikatorze sim_: widoczny tekst „Nowy zakup będzie możliwy po <data>.”, bez przycisku zakupu", () => {
    renderCard(subscription({ stripeSubscriptionId: SIM_ID }), access({}), UNTIL);

    expect(screen.getByText(BLOCKED_UNTIL_TEXT)).toBeInTheDocument();
    expect(panelPurchaseButton()).toBeNull();
  });

  it("termin ustawiony przy dostępie tylko do odczytu bez terminu dostępu: widoczny tekst „Nowy zakup będzie możliwy po <data>.”, bez przycisku zakupu", () => {
    renderCard(subscription({}), access(READ_ONLY), UNTIL);

    expect(screen.getByText(BLOCKED_UNTIL_TEXT)).toBeInTheDocument();
    expect(panelPurchaseButton()).toBeNull();
  });

  it("null przy canceled z pełnym dostępem, terminem dostępu i prawdziwą subskrypcją Stripe: przycisk zakupu w panelu, bez tekstu terminu nowego zakupu", () => {
    renderCard(subscription({}), access({}), null);

    expect(panelPurchaseButton()).toBeInTheDocument();
    expect(screen.queryByText(/Nowy zakup będzie możliwy/)).toBeNull();
  });

  it("komunikat anulowanej subskrypcji przy terminie ustawionym i identyfikatorze sim_: kończy się zdaniem o nowym zakupie po terminie", () => {
    renderCard(subscription({ stripeSubscriptionId: SIM_ID }), access({}), UNTIL);

    expect(
      screen.getByText(`${CANCELED_AT_TEXT} ${ACCESS_UNTIL_TEXT} ${NEW_PURCHASE_AFTER_TEXT}`),
    ).toBeInTheDocument();
  });

  it("komunikat anulowanej subskrypcji przy null, pełnym dostępie i prawdziwej subskrypcji Stripe: bez zdania o nowym zakupie, ze zdaniem o ponownej aktywacji", () => {
    renderCard(subscription({}), access({}), null);

    expect(screen.getByText(CANCELED_REACTIVATE_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(NEW_PURCHASE_AFTER_TEXT))).toBeNull();
  });

  it("komunikat zaległej subskrypcji przy terminie ustawionym i identyfikatorze sim_: zawiera zdanie o nowym zakupie po terminie", () => {
    renderCard(
      subscription({ status: "past_due", canceledAt: null, stripeSubscriptionId: SIM_ID }),
      access({ state: "past_due" }),
      UNTIL,
    );

    expect(
      screen.getByText(
        `Ostatnia płatność nie powiodła się. ${ACCESS_UNTIL_TEXT} ${NEW_PURCHASE_AFTER_TEXT} ${CONTACT_SUPPORT_TEXT}`,
      ),
    ).toBeInTheDocument();
  });

  it("komunikat zaległej subskrypcji przy null, pełnym dostępie i prawdziwej subskrypcji Stripe: bez zdania o nowym zakupie", () => {
    renderCard(
      subscription({ status: "past_due", canceledAt: null }),
      access({ state: "past_due" }),
      null,
    );

    expect(
      screen.getByText(`Ostatnia płatność nie powiodła się. ${ACCESS_UNTIL_TEXT} ${CONTACT_SUPPORT_TEXT}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(NEW_PURCHASE_AFTER_TEXT))).toBeNull();
  });
});
