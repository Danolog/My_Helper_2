/**
 * Przycisk „Zmień na Pro” w panelu subskrypcji a lista PLANS_ON_SALE.
 *
 * Test renderuje `PlanActions` dla planu Basic albo Pro i sprawdza, które
 * przyciski akcji są na stronie: „Zmień na Pro”, „Zmień na Basic”,
 * „Anuluj subskrypcję”, a w jednym przypadku — że po kliknięciu „Zmień na Pro”
 * otwiera się okno z przyciskiem „Potwierdź upgrade do Pro”.
 *
 * Atrapa: `@/lib/plan-catalog` zachowuje resztę modułu, a `isPlanOnSale`
 * dla "pro" zwraca przełącznik `catalog.withPro` (`false` ustawiany
 * w `beforeEach` i `afterEach`: „Pro poza sprzedażą”, `true`: „lista
 * z pro”, jak dziś w module). Dla pozostałych slugów woła prawdziwe
 * `isPlanOnSale`. Atrapą jest też `next/link`.
 *
 * Przycisk „Zmień na Pro” wymaga też otwartego zakupu (`purchase.open`,
 * atrapa `isPlanPurchaseOpen`): Pro w sprzedaży przy zamkniętym zakupie
 * daje adres do zgłoszenia zmiany planu zamiast przycisku.
 *
 * Test NIE sprawdza trasy zakupu ani zawartości okien poza nazwanym
 * przyciskiem potwierdzenia.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PlanActions } from "@/app/dashboard/subscription/_components/plan-actions";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { TRIAL_FORFEIT_ON_PURCHASE_TEXT } from "@/lib/legal/checkout-consent";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { PLAN_FEATURES } from "@/lib/plan-features";
import {
  PLAN_CHANGE_CONTACT_TEXT,
  PLAN_DOWNGRADE_CONTACT_TEXT,
  SUPPORT_CONTACT,
} from "@/lib/support-contact";

const catalog = vi.hoisted(() => ({ withPro: false }));
const purchase = vi.hoisted(() => ({ open: false }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isPlanPurchaseOpen: () => purchase.open };
});

vi.mock("@/lib/plan-catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan-catalog")>();
  return {
    ...actual,
    isPlanOnSale: (slug: unknown) =>
      slug === "pro" ? catalog.withPro : actual.isPlanOnSale(slug),
  };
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

interface PlanFixture {
  id: string;
  name: string;
  slug: string;
  priceMonthly: string;
  features: string[];
}

const basic: PlanFixture = {
  id: "p1",
  name: "Basic",
  slug: "basic",
  priceMonthly: "49.00",
  features: [...PLAN_FEATURES.basic],
};
const pro: PlanFixture = {
  id: "p2",
  name: "Pro",
  slug: "pro",
  priceMonthly: "149.00",
  features: [...PLAN_FEATURES.pro],
};

function renderActions(
  plan: PlanFixture,
  status: "active" | "trialing" | "canceled" | "past_due",
  purchaseBlockedUntil: string | null = null,
  aiTier: AITier = "none",
  row: {
    stripeSubscriptionId?: string | null;
    scheduledPlanId?: string | null;
    trialEndsAt?: string | null;
  } = {},
) {
  const onChangePlan = vi.fn().mockResolvedValue(undefined);
  render(
    <PlanActions
      subscription={
        {
          status,
          cancelAtPeriodEnd: false,
          scheduledPlanId: row.scheduledPlanId ?? null,
          stripeSubscriptionId: row.stripeSubscriptionId ?? null,
          currentPeriodEnd: "2026-12-01T00:00:00.000Z",
          trialEndsAt: row.trialEndsAt ?? null,
        } as never
      }
      plan={plan as never}
      allPlans={{ basic, pro } as never}
      purchaseBlockedUntil={purchaseBlockedUntil as never}
      aiTier={aiTier}
      changePlanLoading={false}
      cancelLoading={false}
      onChangePlan={onChangePlan}
      onCancel={vi.fn()}
      onRefresh={vi.fn()}
    />
  );
  return onChangePlan;
}

const upgradeButton = () =>
  screen.queryByRole("button", { name: "Zmień na Pro" });
const downgradeButton = () =>
  screen.queryByRole("button", { name: "Zmień na Basic" });
const cancelButton = () =>
  screen.queryByRole("button", { name: "Anuluj subskrypcję" });
const contactNote = () => screen.queryByTestId("plan-change-contact");
const downgradeContactNote = () => screen.queryByTestId("plan-downgrade-contact");

beforeEach(() => {
  catalog.withPro = false;
  purchase.open = false;
});

afterEach(() => {
  catalog.withPro = false;
  vi.clearAllMocks();
});

describe("PlanActions — przycisk „Zmień na Pro” a lista PLANS_ON_SALE", () => {
  describe("Pro poza sprzedażą", () => {
    it("plan Basic, status active: brak przycisku „Zmień na Pro”, jest przycisk „Anuluj subskrypcję”", () => {
      renderActions(basic, "active");

      expect(upgradeButton()).toBeNull();
      expect(cancelButton()).not.toBeNull();
    });

    it("plan Basic, status trialing: brak przycisku „Zmień na Pro”", () => {
      renderActions(basic, "trialing");

      expect(upgradeButton()).toBeNull();
    });

    it("Pro poza sprzedażą: brak adresu do zmiany planu, także przy otwartym zakupie", () => {
      purchase.open = true;
      renderActions(basic, "active");

      expect(upgradeButton()).toBeNull();
      expect(contactNote()).toBeNull();
    });

    it("plan Pro, status active, bez zaplanowanej zmiany: adres zamiast „Zmień na Basic”, brak przycisku „Zmień na Pro”", () => {
      renderActions(pro, "active");

      expect(downgradeButton()).toBeNull();
      expect(downgradeContactNote()).not.toBeNull();
      expect(upgradeButton()).toBeNull();
    });
  });

  describe("lista z pro (atrapa), zakup zamknięty", () => {
    beforeEach(() => {
      catalog.withPro = true;
    });

    it.each(["active", "trialing"] as const)(
      "plan Basic, status %s: brak przycisku „Zmień na Pro”, jest adres do zgłoszenia zmiany planu",
      (status) => {
        renderActions(basic, status, null, "cheap");

        expect(upgradeButton()).toBeNull();
        expect(contactNote()).toHaveTextContent(PLAN_CHANGE_CONTACT_TEXT);
        expect(contactNote()).toHaveTextContent(SUPPORT_CONTACT);
        // Bez odnośnika do zakupu.
        expect(screen.queryByRole("link")).toBeNull();
      },
    );

    it("plan Pro: brak adresu do zmiany planu", () => {
      renderActions(pro, "active");

      expect(contactNote()).toBeNull();
    });

    it("plan Basic, subskrypcja anulowana: brak adresu do zmiany planu", () => {
      renderActions(basic, "canceled");

      expect(contactNote()).toBeNull();
    });
  });

  describe("lista z pro (atrapa), zakup otwarty", () => {
    beforeEach(() => {
      catalog.withPro = true;
      purchase.open = true;
    });

    it("plan Basic w okresie próbnym: przycisk zamiast adresu", () => {
      renderActions(basic, "trialing");

      expect(upgradeButton()).not.toBeNull();
      expect(contactNote()).toBeNull();
    });

    // Zmianę planu opłaconej subskrypcji trasa zakupu odrzuca (409
    // PLAN_CHANGE_UNSUPPORTED): zamiast okna, które skończyłoby się błędem,
    // adres do zgłoszenia zmiany (zmiana ręczna).
    it("opłacony Basic (active): brak przycisku „Zmień na Pro”, jest adres do zgłoszenia zmiany planu", () => {
      renderActions(basic, "active");

      expect(upgradeButton()).toBeNull();
      expect(contactNote()).toHaveTextContent(PLAN_CHANGE_CONTACT_TEXT);
      expect(contactNote()).toHaveTextContent(SUPPORT_CONTACT);
      expect(cancelButton()).not.toBeNull();
    });

    it.each(["canceled", "past_due"] as const)("plan Basic, status %s: ani przycisku „Zmień na Pro”, ani adresu", (status) => {
      renderActions(basic, status);

      expect(upgradeButton()).toBeNull();
      expect(contactNote()).toBeNull();
    });

    it("plan Basic, status trialing: jest przycisk „Zmień na Pro”, po kliknięciu okno ma przycisk „Potwierdź upgrade do Pro”", async () => {
      const user = userEvent.setup();
      renderActions(basic, "trialing");

      const button = upgradeButton();
      expect(button).not.toBeNull();
      await user.click(button as HTMLElement);

      expect(
        await screen.findByRole("button", { name: "Potwierdź upgrade do Pro" })
      ).not.toBeNull();
    });

    it("okno: przycisk potwierdzenia nieaktywny bez zgody na regulamin; po zaznaczeniu woła onChangePlan z Pro i wersją regulaminu", async () => {
      const user = userEvent.setup();
      const onChangePlan = renderActions(basic, "trialing");

      await user.click(upgradeButton() as HTMLElement);
      const confirm = await screen.findByRole("button", { name: "Potwierdź upgrade do Pro" });
      expect(confirm).toBeDisabled();
      const field = screen.getByTestId("checkout-terms-consent");
      expect(field).toHaveTextContent(
        `Akceptuję regulamin w wersji ${LEGAL_DOCUMENTS.terms.version}, w tym cenę planu, automatyczne odnowienie co miesiąc i skutki braku płatności (7 dni, potem tryb tylko do odczytu).`
      );
      expect(screen.getByRole("link", { name: "regulamin" })).toHaveAttribute("href", LEGAL_DOCUMENTS.terms.href);

      await user.click(screen.getByRole("checkbox", { name: /Akceptuję regulamin w wersji/ }));
      expect(confirm).toBeEnabled();
      await user.click(confirm);

      expect(onChangePlan).toHaveBeenCalledTimes(1);
      expect(onChangePlan).toHaveBeenCalledWith("pro", LEGAL_DOCUMENTS.terms.version);
    });

    it.each([
      ["termin w przyszłości", new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString()],
      // Brak daty końca przy "trialing" = okres trwa (trialForfeitApplies).
      ["bez daty końca okresu próbnego", null],
    ])("okno w trwającym okresie próbnym (%s): pole zgody ma zdanie o przepadających dniach", async (_name, trialEndsAt) => {
      const user = userEvent.setup();
      renderActions(basic, "trialing", null, "none", { trialEndsAt });

      await user.click(upgradeButton() as HTMLElement);
      const field = await screen.findByTestId("checkout-terms-consent");
      expect(within(field).getByTestId("checkout-trial-forfeit")).toHaveTextContent(TRIAL_FORFEIT_ON_PURCHASE_TEXT);
    });

    it("okno, termin okresu próbnego minął: pole zgody bez zdania o przepadających dniach", async () => {
      const user = userEvent.setup();
      renderActions(basic, "trialing", null, "none", { trialEndsAt: new Date(Date.now() - 60 * 1000).toISOString() });

      await user.click(upgradeButton() as HTMLElement);
      await screen.findByTestId("checkout-terms-consent");
      expect(screen.queryByTestId("checkout-trial-forfeit")).toBeNull();
      expect(screen.queryByText(TRIAL_FORFEIT_ON_PURCHASE_TEXT)).toBeNull();
    });

    it("okno zamknięte i otwarte ponownie: zgoda nie zostaje zaznaczona", async () => {
      const user = userEvent.setup();
      renderActions(basic, "trialing");

      await user.click(upgradeButton() as HTMLElement);
      await user.click(await screen.findByRole("checkbox", { name: /Akceptuję regulamin w wersji/ }));
      await user.click(screen.getByRole("button", { name: "Anuluj" }));
      await user.click(upgradeButton() as HTMLElement);

      expect(await screen.findByRole("checkbox", { name: /Akceptuję regulamin w wersji/ })).not.toBeChecked();
      expect(screen.getByRole("button", { name: "Potwierdź upgrade do Pro" })).toBeDisabled();
    });

    it("409 TERMS_VERSION_MISMATCH po potwierdzeniu: zgoda wyczyszczona, przycisk potwierdzenia znów nieaktywny", async () => {
      const user = userEvent.setup();
      const onChangePlan = renderActions(basic, "trialing");
      onChangePlan.mockResolvedValue("TERMS_VERSION_MISMATCH");

      await user.click(upgradeButton() as HTMLElement);
      await user.click(await screen.findByRole("checkbox", { name: /Akceptuję regulamin w wersji/ }));
      await user.click(screen.getByRole("button", { name: "Potwierdź upgrade do Pro" }));
      expect(onChangePlan).toHaveBeenCalledTimes(1);

      await user.click(upgradeButton() as HTMLElement);
      expect(await screen.findByRole("checkbox", { name: /Akceptuję regulamin w wersji/ })).not.toBeChecked();
      expect(screen.getByRole("button", { name: "Potwierdź upgrade do Pro" })).toBeDisabled();
    });

    it.each([
      ["cheap", "Przejdź na plan Pro. Masz w nim wszystkie funkcje AI, nie tylko te z planu Basic."],
      ["full", "Przejdź na plan Pro. Funkcje AI masz w cenie planu."],
      ["none", "Przejdź na plan Pro."],
    ] as const)("aiTier=%s: opis w oknie zmiany planu według poziomu AI", async (aiTier, expected) => {
      const user = userEvent.setup();
      renderActions(basic, "trialing", null, aiTier);

      await user.click(upgradeButton() as HTMLElement);

      const intro = await screen.findByTestId("upgrade-intro");
      expect(intro).toHaveTextContent(expected);
      expect(intro.textContent).not.toMatch(/odblokuj/i);
    });

    it("plan Pro, status active, bez zaplanowanej zmiany: brak przycisku „Zmień na Pro” i „Zmień na Basic”, jest adres", () => {
      renderActions(pro, "active");

      expect(upgradeButton()).toBeNull();
      expect(downgradeButton()).toBeNull();
      expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    });
  });
});

describe("PlanActions — zmiana Pro na Basic przez obsługę", () => {
  // Trasa obniżenia planu odpowiada 409 każdej aktywnej subskrypcji, a w okresie
  // próbnym 404 — przycisku nie ma w żadnym stanie, jest adres.
  it("plan Pro, status trialing: brak przycisku „Zmień na Basic”, jest adres do zgłoszenia zmiany planu", () => {
    renderActions(pro, "trialing");

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("plan Pro, status trialing, zakup otwarty: nadal adres, bez przycisku", () => {
    purchase.open = true;
    catalog.withPro = true;
    renderActions(pro, "trialing");

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).not.toBeNull();
  });

  it("plan Pro, status active: adres zamiast przycisku „Zmień na Basic”", () => {
    renderActions(pro, "active");

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
    expect(cancelButton()).not.toBeNull();
  });

  it.each(["active", "trialing", "canceled"] as const)(
    "plan Basic, status %s: brak adresu do zmiany na Basic",
    (status) => {
      renderActions(basic, status);

      expect(downgradeContactNote()).toBeNull();
    },
  );

  it("plan Pro, status canceled: ani przycisku, ani adresu", () => {
    renderActions(pro, "canceled");

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toBeNull();
  });

  it("tekst adresu mówi o planie Basic i podaje adres wsparcia", () => {
    expect(PLAN_DOWNGRADE_CONTACT_TEXT).toBe(`Zmianę planu na Basic zgłoś e-mailem na ${SUPPORT_CONTACT}.`);
    expect(PLAN_CHANGE_CONTACT_TEXT).toBe(`Zmianę planu na Pro zgłoś e-mailem na ${SUPPORT_CONTACT}.`);
  });
});

describe("PlanActions — „Zmień na Basic” a Stripe i stara zaplanowana zmiana", () => {
  // Trasa obniżenia odrzuca każdą aktywną subskrypcję (409
  // PLAN_CHANGE_UNSUPPORTED): zmianę planu robi obsługa.
  it.each([false, true])("plan Pro, active, prawdziwe id Stripe (zakup otwarty: %s): adres zamiast przycisku", (open) => {
    purchase.open = open;
    catalog.withPro = open;
    renderActions(pro, "active", null, "none", { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
    expect(cancelButton()).not.toBeNull();
  });

  it.each([null, "sim_123"])("plan Pro, active, id Stripe %s: adres zamiast przycisku", (stripeSubscriptionId) => {
    renderActions(pro, "active", null, "none", { stripeSubscriptionId });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
  });

  it.each([
    ["prawdziwe id Stripe", "sub_paid_1"],
    ["bez Stripe", null],
  ])("plan Pro, active, %s, stara zaplanowana zmiana: adres, bez przycisku", (_n, stripeSubscriptionId) => {
    renderActions(pro, "active", null, "none", { stripeSubscriptionId, scheduledPlanId: "p1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
  });

  it.each(["canceled", "past_due"] as const)("plan Pro, %s, prawdziwe id Stripe: ani przycisku, ani adresu", (status) => {
    renderActions(pro, status, null, "none", { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toBeNull();
  });

  it("plan Pro, trialing, prawdziwe id Stripe: adres jak w okresie próbnym", () => {
    renderActions(pro, "trialing", null, "none", { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
  });

  it("plan Basic, active, prawdziwe id Stripe: brak adresu do zmiany na Basic", () => {
    renderActions(basic, "active", null, "none", { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeContactNote()).toBeNull();
  });
});

describe("PlanActions — zakup w panelu po anulowaniu a zamknięty zakup planu", () => {
  const buyButton = () => screen.queryByRole("button", { name: /Wykup subskrypcję/ });
  const pricingLink = () => document.querySelector('a[href="/pricing"]');

  it("zakup zamknięty: anulowana subskrypcja bez przycisku zakupu i bez odnośnika do cennika, ze zdaniem kontaktowym", () => {
    renderActions(basic, "canceled");
    expect(buyButton()).toBeNull();
    expect(pricingLink()).toBeNull();
    expect(screen.getByTestId("canceled-purchase-closed")).toBeInTheDocument();
  });

  it("zakup otwarty: anulowana subskrypcja dostaje zakup w panelu, bez odnośnika do cennika", () => {
    purchase.open = true;
    renderActions(basic, "canceled");
    expect(buyButton()).toBeInTheDocument();
    expect(pricingLink()).toBeNull();
    expect(screen.queryByRole("link", { name: /Aktywuj ponownie/ })).toBeNull();
  });

  it("zakup otwarty, ale zakup zablokowany do końca dostępu: bez przycisku zakupu", () => {
    purchase.open = true;
    renderActions(basic, "canceled", "2026-12-01T00:00:00.000Z");
    expect(buyButton()).toBeNull();
    expect(screen.queryByTestId("checkout-terms-consent")).toBeNull();
  });

  it("zakup otwarty, subskrypcja aktywna: bez bloku zakupu", () => {
    purchase.open = true;
    renderActions(basic, "active");
    expect(buyButton()).toBeNull();
    expect(screen.queryByTestId("panel-purchase")).toBeNull();
  });
});
