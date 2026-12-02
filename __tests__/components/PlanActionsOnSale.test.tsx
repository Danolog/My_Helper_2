/**
 * Przycisk „Zmień na Pro” w panelu subskrypcji a lista PLANS_ON_SALE.
 *
 * Test renderuje `PlanActions` dla planu Basic albo Pro i sprawdza, które
 * przyciski akcji są na stronie: „Zmień na Pro”, „Zmień na Basic”,
 * „Anuluj subskrypcję”, a w jednym przypadku — że po kliknięciu „Zmień na Pro”
 * otwiera się okno z przyciskiem „Potwierdź upgrade do Pro”.
 *
 * Atrapa: `@/lib/plan-catalog` zachowuje resztę modułu, a `isPlanOnSale`
 * zależy od przełącznika `catalog.withPro`. Przy `false` (ustawianym
 * w `beforeEach` i `afterEach`) wywołanie trafia do prawdziwego
 * `isPlanOnSale`, czyli do listy z modułu („prawdziwa lista”). Przy `true`
 * zwraca true dla "pro", a dla pozostałych slugów woła prawdziwe
 * `isPlanOnSale` („lista z pro”). Atrapą jest też `next/link`.
 *
 * Przycisk „Zmień na Pro” wymaga też otwartego zakupu (`purchase.open`,
 * atrapa `isPlanPurchaseOpen`): Pro w sprzedaży przy zamkniętym zakupie
 * daje adres do zgłoszenia zmiany planu zamiast przycisku.
 *
 * Test NIE sprawdza trasy zakupu ani zawartości okien poza nazwanym
 * przyciskiem potwierdzenia.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PlanActions } from "@/app/dashboard/subscription/_components/plan-actions";
import type { AITier } from "@/lib/ai/plan-ai-limits";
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
      catalog.withPro && slug === "pro" ? true : actual.isPlanOnSale(slug),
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
  status: "active" | "trialing" | "canceled",
  purchaseBlockedUntil: string | null = null,
  aiTier: AITier = "none",
) {
  render(
    <PlanActions
      subscription={
        {
          status,
          cancelAtPeriodEnd: false,
          scheduledPlanId: null,
          currentPeriodEnd: "2026-12-01T00:00:00.000Z",
        } as never
      }
      plan={plan as never}
      allPlans={{ basic, pro } as never}
      purchaseBlockedUntil={purchaseBlockedUntil as never}
      aiTier={aiTier}
      changePlanLoading={false}
      downgradeLoading={false}
      cancelLoading={false}
      onChangePlan={vi.fn()}
      onDowngrade={vi.fn()}
      onCancel={vi.fn()}
      onRefresh={vi.fn()}
    />
  );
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
  describe("prawdziwa lista", () => {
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

    it("plan Pro, status active, bez zaplanowanej zmiany: jest przycisk „Zmień na Basic”, brak przycisku „Zmień na Pro”", () => {
      renderActions(pro, "active");

      expect(downgradeButton()).not.toBeNull();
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

    it("plan Basic: przycisk zamiast adresu", () => {
      renderActions(basic, "active");

      expect(upgradeButton()).not.toBeNull();
      expect(contactNote()).toBeNull();
    });

    it("plan Basic, status active: jest przycisk „Zmień na Pro”, po kliknięciu okno ma przycisk „Potwierdź upgrade do Pro”", async () => {
      const user = userEvent.setup();
      renderActions(basic, "active");

      const button = upgradeButton();
      expect(button).not.toBeNull();
      await user.click(button as HTMLElement);

      expect(
        await screen.findByRole("button", { name: "Potwierdź upgrade do Pro" })
      ).not.toBeNull();
    });

    it.each([
      ["cheap", "Przejdź na plan Pro. Masz w nim wszystkie funkcje AI, nie tylko te z planu Basic."],
      ["full", "Przejdź na plan Pro. Funkcje AI masz w cenie planu."],
      ["none", "Przejdź na plan Pro."],
    ] as const)("aiTier=%s: opis w oknie zmiany planu według poziomu AI", async (aiTier, expected) => {
      const user = userEvent.setup();
      renderActions(basic, "active", null, aiTier);

      await user.click(upgradeButton() as HTMLElement);

      const intro = await screen.findByTestId("upgrade-intro");
      expect(intro).toHaveTextContent(expected);
      expect(intro.textContent).not.toMatch(/odblokuj/i);
    });

    it("plan Pro, status active, bez zaplanowanej zmiany: brak przycisku „Zmień na Pro”, jest przycisk „Zmień na Basic”", () => {
      renderActions(pro, "active");

      expect(upgradeButton()).toBeNull();
      expect(downgradeButton()).not.toBeNull();
    });
  });
});

describe("PlanActions — „Zmień na Basic” tylko dla opłaconej subskrypcji", () => {
  // Trasa obniżenia planu szuka wyłącznie subskrypcji `active`: w okresie
  // próbnym przycisk prowadziłby do 404, więc zamiast niego jest adres.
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

  it("plan Pro, status active: przycisk „Zmień na Basic” jak dotąd, bez adresu", () => {
    renderActions(pro, "active");

    expect(downgradeButton()).not.toBeNull();
    expect(downgradeContactNote()).toBeNull();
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

describe("PlanActions — „Aktywuj ponownie” a zamknięty zakup planu", () => {
  const reactivateLink = () =>
    screen.queryByRole("link", { name: /Aktywuj ponownie/ });

  it("zakup zamknięty: anulowana subskrypcja nie dostaje odnośnika do cennika", () => {
    renderActions(basic, "canceled");
    expect(reactivateLink()).toBeNull();
  });

  it("zakup otwarty: anulowana subskrypcja dostaje „Aktywuj ponownie” do /pricing", () => {
    purchase.open = true;
    renderActions(basic, "canceled");
    expect(reactivateLink()).toHaveAttribute("href", "/pricing");
  });

  it("zakup otwarty, ale zakup zablokowany do końca dostępu: bez odnośnika", () => {
    purchase.open = true;
    renderActions(basic, "canceled", "2026-12-01T00:00:00.000Z");
    expect(reactivateLink()).toBeNull();
  });

  it("zakup otwarty, subskrypcja aktywna: bez odnośnika", () => {
    purchase.open = true;
    renderActions(basic, "active");
    expect(reactivateLink()).toBeNull();
  });
});
