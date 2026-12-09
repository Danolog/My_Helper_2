/**
 * Przyciski i adresy zmiany planu w panelu subskrypcji a lista PLANS_ON_SALE.
 *
 * Test renderuje `PlanActions` dla planu Basic albo Pro i sprawdza, co jest
 * na stronie: adres do zgłoszenia zmiany na Pro, adres do zmiany na Basic,
 * „Anuluj subskrypcję”, zakup w panelu po anulowaniu. Przycisków „Zmień na
 * Pro” i „Zmień na Basic” nie ma w żadnym stanie: zakup z wyborem planu jest
 * w bloku zakupu (PanelPurchase), a zmiana opłaconej subskrypcji przez obsługę.
 *
 * Atrapa: `@/lib/plan-catalog` zachowuje resztę modułu, a `isPlanOnSale`
 * dla "pro" zwraca przełącznik `catalog.withPro` (`false` ustawiany
 * w `beforeEach` i `afterEach`: „Pro poza sprzedażą”, `true`: „lista
 * z pro”, jak dziś w module). Dla pozostałych slugów woła prawdziwe
 * `isPlanOnSale`. Atrapą jest też `next/link`.
 *
 * Otwarty zakup (`purchase.open`, atrapa `isPlanPurchaseOpen`): w okresie
 * próbnym z datą końca plan wybiera się w komunikacie okresu próbnego, więc tu
 * nie ma adresów; bez daty końca blok zakupu stoi tutaj; okres próbny w Stripe
 * i zamknięty zakup = adres.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PlanActions } from "@/app/dashboard/subscription/_components/plan-actions";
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
      aiTier="none"
      changePlanLoading={false}
      cancelLoading={false}
      onChangePlan={onChangePlan}
      onCancel={vi.fn()}
      onRefresh={vi.fn()}
    />
  );
  return onChangePlan;
}

/** Data końca okresu próbnego w przyszłości: z nią zakup stoi w TrialNotice. */
const TRIAL_ENDS_AT = "2099-01-01T00:00:00.000Z";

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
        renderActions(basic, status);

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

    // W okresie próbnym z datą końca plan (Basic albo Pro) salon wybiera w bloku
    // zakupu komunikatu okresu próbnego (TrialNotice, PurchasePlanChoice.test.tsx):
    // tu ani drugiego przycisku zakupu, ani adresu do zgłoszenia zmiany planu.
    it.each([basic, pro])("plan $name w okresie próbnym z datą końca: brak przycisków zmiany planu, adresów i bloku zakupu", (plan) => {
      renderActions(plan, "trialing", null, { trialEndsAt: TRIAL_ENDS_AT });

      expect(upgradeButton()).toBeNull();
      expect(downgradeButton()).toBeNull();
      expect(contactNote()).toBeNull();
      expect(downgradeContactNote()).toBeNull();
      expect(screen.queryByTestId("panel-purchase")).toBeNull();
    });

    // Okres próbny bez daty końca (np. wiersz wstawiony ręcznie): TrialNotice nic
    // nie pokazuje, więc blok zakupu stoi tutaj — jedno miejsce zakupu, nie zero.
    it.each([basic, pro])("plan $name w okresie próbnym bez daty końca: blok zakupu w akcjach, bez adresów", (plan) => {
      renderActions(plan, "trialing");

      expect(screen.getAllByTestId("panel-purchase")).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: /Wykup subskrypcję/ })).toHaveLength(1);
      expect(contactNote()).toBeNull();
      expect(downgradeContactNote()).toBeNull();
    });

    // Okres próbny prowadzony przez Stripe: trasa zakupu odpowie 409, więc bez
    // bloku zakupu; zmianę planu robi obsługa (adres jak przed wyborem planu).
    it.each([
      ["z datą końca", TRIAL_ENDS_AT],
      ["bez daty końca", null],
    ])("okres próbny w Stripe %s: bez bloku zakupu, adres do zmiany planu", (_n, trialEndsAt) => {
      renderActions(basic, "trialing", null, { stripeSubscriptionId: "sub_trial_1", trialEndsAt });

      expect(screen.queryByTestId("panel-purchase")).toBeNull();
      expect(contactNote()).toHaveTextContent(PLAN_CHANGE_CONTACT_TEXT);
      expect(contactNote()).toHaveTextContent(SUPPORT_CONTACT);
    });

    it("okres próbny w Stripe, plan Pro: bez bloku zakupu, adres do zmiany na Basic", () => {
      renderActions(pro, "trialing", null, { stripeSubscriptionId: "sub_trial_1", trialEndsAt: TRIAL_ENDS_AT });

      expect(screen.queryByTestId("panel-purchase")).toBeNull();
      expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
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
  // próbnym 404 — przycisku nie ma w żadnym stanie. Adres przy opłaconej
  // subskrypcji i w okresie próbnym przy zamkniętym zakupie.
  it("plan Pro, status trialing: brak przycisku „Zmień na Basic”, jest adres do zgłoszenia zmiany planu", () => {
    renderActions(pro, "trialing");

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("plan Pro, status trialing, zakup otwarty: bez adresu (Basic do wyboru w bloku zakupu okresu próbnego)", () => {
    purchase.open = true;
    catalog.withPro = true;
    renderActions(pro, "trialing", null, { trialEndsAt: TRIAL_ENDS_AT });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toBeNull();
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
    renderActions(pro, "active", null, { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
    expect(cancelButton()).not.toBeNull();
  });

  it.each([null, "sim_123"])("plan Pro, active, id Stripe %s: adres zamiast przycisku", (stripeSubscriptionId) => {
    renderActions(pro, "active", null, { stripeSubscriptionId });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
  });

  it.each([
    ["prawdziwe id Stripe", "sub_paid_1"],
    ["bez Stripe", null],
  ])("plan Pro, active, %s, stara zaplanowana zmiana: adres, bez przycisku", (_n, stripeSubscriptionId) => {
    renderActions(pro, "active", null, { stripeSubscriptionId, scheduledPlanId: "p1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
    expect(downgradeContactNote()).toHaveTextContent(SUPPORT_CONTACT);
  });

  it.each(["canceled", "past_due"] as const)("plan Pro, %s, prawdziwe id Stripe: ani przycisku, ani adresu", (status) => {
    renderActions(pro, status, null, { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toBeNull();
  });

  it("plan Pro, trialing, prawdziwe id Stripe: adres jak w okresie próbnym", () => {
    renderActions(pro, "trialing", null, { stripeSubscriptionId: "sub_paid_1" });

    expect(downgradeButton()).toBeNull();
    expect(downgradeContactNote()).toHaveTextContent(PLAN_DOWNGRADE_CONTACT_TEXT);
  });

  it("plan Basic, active, prawdziwe id Stripe: brak adresu do zmiany na Basic", () => {
    renderActions(basic, "active", null, { stripeSubscriptionId: "sub_paid_1" });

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
