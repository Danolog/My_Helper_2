/**
 * Sekcja cennika strony głównej (DlaSalonowPricing): dwie karty planów
 * z PLANS_ON_SALE.
 *
 * Test renderuje DlaSalonowPricing i sprawdza: po jednej karcie na plan
 * w sprzedaży w kolejności PLANS_ON_SALE z nazwą i ceną z odpowiedzi
 * /api/subscription-plans (netto z gwiazdką, bez kwoty brutto), jeden przypis
 * „* Ceny netto. Do ceny doliczamy 23% VAT.”, brak „PLN”, link „Zacznij za darmo” do /register (bez planu) tylko na karcie
 * planu okresu próbnego (SOLD_PLAN_SLUG) i dopisek PLAN_AFTER_TRIAL_TEXT na
 * pozostałych, podtytuł z okresem próbnym na planie Basic, zdanie PURCHASE_CLOSED_NO_CHARGE_TEXT przy zamkniętym zakupie
 * i jego brak przy otwartym, zastrzeżenie AI_DISABLED_MESSAGE na karcie planu
 * rozszerzającego Basic przy zamkniętym (albo nieznanym) AI_IN_PLAN, wiersze
 * AI na pełnych listach, brak tekstu „AI” poza listami i zastrzeżeniem, brak
 * opisów PLAN_SUMMARY oraz komunikat błędu, gdy
 * odpowiedź API nie ma któregoś planu w sprzedaży albo fetch zwraca ok: false.
 *
 * Atrapy: globalny fetch (Basic 49.00 i Pro 149.00; w jednym przypadku Basic
 * 59.00, w dwóch bez jednego z planów, w jednym ok: false), next/link (zwykły
 * <a>), framer-motion oraz @/lib/features (isPlanPurchaseOpen() z przełącznika,
 * reszta prawdziwa).
 *
 * Test NIE sprawdza trasy /api/subscription-plans, list funkcji (sprawdza je
 * PlanFeaturesSingleSource.test.tsx), nagłówka sekcji, linku do /pricing,
 * szkieletu ładowania ani animacji.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DlaSalonowPricing } from "@/app/(site)/dla-salonow/_components/DlaSalonowPricing";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT } from "@/lib/features";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";
import { PLAN_AI_FEATURE_ROWS, PLAN_SUMMARY, featuresFor } from "@/lib/plan-features";
import { PLAN_AFTER_TRIAL_TEXT, trialOfferText } from "@/lib/trial-offer";

const hoisted = vi.hoisted(() => ({
  purchaseOpen: { real: false, current: false },
}));

vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  hoisted.purchaseOpen.real = actual.isPlanPurchaseOpen();
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
  return {
    ...actual,
    isPlanPurchaseOpen: () => hoisted.purchaseOpen.current,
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

// Animacje wejścia nie są przedmiotem testu.
vi.mock("framer-motion", () => ({
  motion: {
    div: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  },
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
const CARD_LINK = "Zacznij za darmo";
const FOOTNOTE = "* Ceny netto. Do ceny doliczamy 23% VAT.";
const AI_NOTE = "plan-extras-disabled-note";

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

function registerLinks(): HTMLAnchorElement[] {
  return screen
    .queryAllByRole("link")
    .filter((el): el is HTMLAnchorElement =>
      (el.getAttribute("href") ?? "").startsWith("/register")
    );
}

/** Tekst sekcji bez zastrzeżeń o wyłączonym AI i bez wierszy list funkcji. */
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
  hoisted.purchaseOpen.current = hoisted.purchaseOpen.real;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("DlaSalonowPricing — dwie karty z PLANS_ON_SALE", () => {
  it("karta na każdy plan w sprzedaży, w kolejności PLANS_ON_SALE, z nazwą i ceną z API", async () => {
    render(<DlaSalonowPricing />);

    const basic = await screen.findByTestId("plan-card-basic");
    const pro = screen.getByTestId("plan-card-pro");
    expect(basic.compareDocumentPosition(pro) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(basic).getByText("Basic")).toBeInTheDocument();
    expect(within(pro).getByText("Pro")).toBeInTheDocument();
    expect(within(basic).getByTestId("plan-price").textContent).toBe("49 zł* / miesiąc");
    expect(within(pro).getByTestId("plan-price").textContent).toBe("149 zł* / miesiąc");
  });

  it('cena z odpowiedzi API: Basic 59.00 → "59 zł* / miesiąc"', async () => {
    stubPlans([{ ...BASIC, priceMonthly: "59.00" }, PRO]);
    render(<DlaSalonowPricing />);

    const basic = await screen.findByTestId("plan-card-basic");
    expect(within(basic).getByTestId("plan-price").textContent).toBe("59 zł* / miesiąc");
  });

  it('jeden przypis o cenach netto pod kartami; brak „PLN”, kwoty brutto i ceny bez gwiazdki', async () => {
    render(<DlaSalonowPricing />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.getAllByTestId("plan-price-footnote")).toHaveLength(1);
    expect(screen.getByTestId("plan-price-footnote").textContent).toBe(FOOTNOTE);
    expect(document.body.textContent).not.toMatch(/PLN/);
    expect(document.body.textContent).not.toMatch(/\b49 zł(?!\*)/);
    expect(document.body.textContent).not.toMatch(/brutto|60,27|183,27/);
  });

  it("link „Zacznij za darmo” tylko na karcie Basic, do /register bez planu; innych linków do /register nie ma", async () => {
    render(<DlaSalonowPricing />);

    const basic = await screen.findByTestId("plan-card-basic");
    const link = within(basic).getByRole("link", { name: CARD_LINK });
    expect(link.getAttribute("href")).toBe("/register");
    expect(registerLinks()).toEqual([link]);
  });

  it("karta Pro: bez linku rejestracji, z dopiskiem PLAN_AFTER_TRIAL_TEXT", async () => {
    render(<DlaSalonowPricing />);

    const pro = await screen.findByTestId("plan-card-pro");
    expect(within(pro).queryByRole("link", { name: CARD_LINK })).toBeNull();
    expect(within(pro).getByTestId("plan-after-trial-note")).toHaveTextContent(PLAN_AFTER_TRIAL_TEXT);
    expect(screen.getAllByTestId("plan-after-trial-note")).toHaveLength(PLANS_ON_SALE.length - 1);
  });

  it("podtytuł: okres próbny na planie Basic, bez obietnicy Pro w okresie próbnym", async () => {
    render(<DlaSalonowPricing />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.getByText(/Przejrzyste zasady\./)).toHaveTextContent(`Przejrzyste zasady. ${trialOfferText()}`);
    expect(trialOfferText()).toMatch(/na planie Basic, bez zobowiązań\.$/);
    expect(document.body.textContent).not.toMatch(/próbn\w* na planie Pro|pełne AI/);
  });

  it("prawdziwy isPlanPurchaseOpen() zwraca true (zakup otwarty od PR5): bez zdania o braku opłat", async () => {
    expect(hoisted.purchaseOpen.real).toBe(true);
    render(<DlaSalonowPricing />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByTestId("plan-purchase-closed-note")).toBeNull();
    expect(screen.queryByText(PURCHASE_CLOSED_NO_CHARGE_TEXT)).toBeNull();
  });

  it("zakup zamknięty (atrapa, wycofanie przełącznika): raz zdanie PURCHASE_CLOSED_NO_CHARGE_TEXT", async () => {
    hoisted.purchaseOpen.current = false;
    render(<DlaSalonowPricing />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.getByTestId("plan-purchase-closed-note")).toHaveTextContent(PURCHASE_CLOSED_NO_CHARGE_TEXT);
    expect(screen.getAllByText(PURCHASE_CLOSED_NO_CHARGE_TEXT)).toHaveLength(1);
  });

  it("zakup otwarty (atrapa): bez zdania o braku opłat", async () => {
    hoisted.purchaseOpen.current = true;
    render(<DlaSalonowPricing />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByTestId("plan-purchase-closed-note")).toBeNull();
  });

  it.each([false, undefined])(
    "aiInPlanOpen %s: każda karta z wierszem AI ma AI_DISABLED_MESSAGE; poza nim i listami brak tekstu „AI”",
    async (open) => {
      render(<DlaSalonowPricing aiInPlanOpen={open} />);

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
    render(<DlaSalonowPricing aiInPlanOpen />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByTestId(AI_NOTE)).toBeNull();
    for (const row of PLAN_AI_FEATURE_ROWS) expect(shownFeatures()).toContain(row);
    expect(textOutsideNotesAndFeatures()).not.toMatch(/\bAI\b|asystent/i);
  });

  it("brak opisów PLAN_SUMMARY i listy z API", async () => {
    render(<DlaSalonowPricing />);

    await screen.findByTestId("plan-card-pro");
    expect(screen.queryByText(PLAN_SUMMARY.pro)).not.toBeInTheDocument();
    expect(screen.queryByText(PLAN_SUMMARY.basic)).not.toBeInTheDocument();
    expect(screen.queryByText("Pozycja z bazy")).not.toBeInTheDocument();
  });

  it.each([
    ["tylko Pro", [PRO]],
    ["tylko Basic", [BASIC]],
  ])("odpowiedź API %s → komunikat błędu, brak cen, przypisu i linków /register", async (_label, plans) => {
    stubPlans(plans);
    render(<DlaSalonowPricing />);

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.queryByTestId("plan-price")).not.toBeInTheDocument();
    expect(screen.queryByTestId("plan-price-footnote")).not.toBeInTheDocument();
    expect(registerLinks()).toHaveLength(0);
  });

  it("fetch ok:false → komunikat błędu, brak plan-price", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) }))
    );
    render(<DlaSalonowPricing />);

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.queryByTestId("plan-price")).not.toBeInTheDocument();
  });
});
