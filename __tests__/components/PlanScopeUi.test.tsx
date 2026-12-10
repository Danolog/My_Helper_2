/**
 * Interfejs według planu salonu (Basic / Pro). Zakres planu pochodzi z serwera
 * (`planScope` w `/api/subscriptions/current`, przez `useSubscription`);
 * interfejs go nie liczy. Moduł znika dopiero po `loading === false`.
 *
 * - Basic nie widzi pozycji Pro (magazyn, rabaty, raporty zaawansowane)
 *   w menu i palecie, a na ich stronach widzi kartę „Dostępne w planie Pro”
 *   z przyciskiem do zakupu Pro;
 * - Pro (także okres próbny — serwer daje wtedy `planScope: "pro"`) widzi
 *   pozycje przy włączonym module;
 * - ładowanie i błąd odczytu niczego nie ukrywają (przełącznik wyłączony =
 *   interfejs jak dziś).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "@/components/dashboard/command-palette";
import { SidebarNav } from "@/components/dashboard/dashboard-sidebar";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { ModulesProvider } from "@/components/dashboard/modules-provider";
import { PlanScopeProvider } from "@/components/dashboard/plan-scope-provider";
import { PRO_FEATURE_BADGE } from "@/components/subscription/pro-plan-gate";
import { MODULES, type ModulesState } from "@/lib/features";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/hooks/use-ai-search", () => ({
  useAISearch: () => ({ results: [], isSearching: false, description: "", error: null }),
}));

type SubscriptionMock = {
  loading: boolean;
  error: string | null;
  planScope: "basic" | "pro";
  employeeLimit: number | null;
  aiAvailable: boolean;
  aiTier: string;
};

const BASIC: SubscriptionMock = { loading: false, error: null, planScope: "basic", employeeLimit: 2, aiAvailable: true, aiTier: "cheap" };
const PRO: SubscriptionMock = { ...BASIC, planScope: "pro", employeeLimit: null, aiTier: "full" };
// Okres próbny: serwer liczy zakres Pro (`planScopeFor`: trialing → pro).
const TRIAL: SubscriptionMock = { ...PRO, aiTier: "cheap" };
// W czasie ładowania i przy błędzie hook podaje `basic` (fail-closed) — interfejs nie może go wtedy użyć do ukrycia.
const LOADING: SubscriptionMock = { ...BASIC, loading: true };
const ERROR: SubscriptionMock = { ...BASIC, error: "HTTP 404" };

const subscription = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => subscription.state,
}));

const ALL_ON = Object.fromEntries(MODULES.map((m) => [m.key, true])) as ModulesState;
const ALL_OFF = Object.fromEntries(MODULES.map((m) => [m.key, false])) as ModulesState;

function withProviders(ui: React.ReactNode, modules: ModulesState = ALL_ON) {
  return (
    <ModulesProvider modules={modules}>
      <PlanScopeProvider>{ui}</PlanScopeProvider>
    </ModulesProvider>
  );
}

function sidebarHrefs(state: SubscriptionMock): string[] {
  subscription.state = state;
  const { unmount } = render(withProviders(<SidebarNav pathname="/dashboard" moreDefaultOpen />));
  const result = screen.getAllByRole("link").map((a) => a.getAttribute("href") ?? "");
  unmount();
  return result;
}

describe("menu boczne według planu", () => {
  it("Basic: bez magazynu i rabatów mimo włączonych modułów", () => {
    const hrefs = sidebarHrefs(BASIC);
    expect(hrefs).not.toContain("/dashboard/products");
    expect(hrefs).not.toContain("/dashboard/promotions");
    // Moduły bez planu zostają.
    expect(hrefs).toContain("/dashboard/waiting-list");
  });

  it.each([
    ["Pro", PRO],
    ["okres próbny", TRIAL],
  ])("%s: magazyn i rabaty widoczne przy włączonym module", (_name, state) => {
    const hrefs = sidebarHrefs(state);
    expect(hrefs).toContain("/dashboard/products");
    expect(hrefs).toContain("/dashboard/promotions");
  });

  it.each([
    ["ładowanie", LOADING],
    ["błąd odczytu planu", ERROR],
  ])("%s: nic nie znika (jak przed planami)", (_name, state) => {
    const hrefs = sidebarHrefs(state);
    expect(hrefs).toContain("/dashboard/products");
    expect(hrefs).toContain("/dashboard/promotions");
  });
});

describe("paleta poleceń według planu", () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  });

  function openPalette(state: SubscriptionMock) {
    subscription.state = state;
    render(withProviders(<CommandPalette />));
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
  }

  const PRO_OPTIONS = ["Magazyn", "Promocje", "Kody promocyjne", "Anulacje", "Wynagrodzenia", "Porównanie roczne"];

  it("Basic: bez pozycji Pro, z raportami podstawowymi", () => {
    openPalette(BASIC);
    for (const name of PRO_OPTIONS) {
      expect(screen.queryByRole("option", { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole("option", { name: "Przychody" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Pracownicy" })).toBeInTheDocument();
  });

  it("Pro: pozycje Pro przy włączonych modułach", () => {
    openPalette(PRO);
    for (const name of PRO_OPTIONS) {
      expect(screen.getByRole("option", { name })).toBeInTheDocument();
    }
  });

  it("ładowanie: pozycje Pro jeszcze widoczne", () => {
    openPalette(LOADING);
    expect(screen.getByRole("option", { name: "Magazyn" })).toBeInTheDocument();
  });
});

describe("ModuleGate według planu", () => {
  afterEach(() => {
    subscription.state = null;
  });

  function renderGate(state: SubscriptionMock, module: "products" | "promotions" | "reportsAdvanced", modules = ALL_ON) {
    subscription.state = state;
    return render(
      withProviders(
        <ModuleGate module={module}>
          <p>tresc strony</p>
        </ModuleGate>,
        modules
      )
    );
  }

  it.each([
    ["products", "Magazyn"],
    ["promotions", "Rabaty i kody rabatowe"],
    ["reportsAdvanced", "Raporty zaawansowane"],
  ] as const)("Basic, moduł %s: karta „Dostępne w planie Pro” z przyciskiem do planu", (module, title) => {
    renderGate(BASIC, module);
    expect(screen.queryByText("tresc strony")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getByText(PRO_FEATURE_BADGE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Zobacz plan Pro" })).toHaveAttribute("href", "/dashboard/subscription");
  });

  it("Basic przy wyłączonym module: nadal karta Pro, nie „włącz w ustawieniach” (włączenie i tak odmówi)", () => {
    renderGate(BASIC, "products", ALL_OFF);
    expect(screen.getByText(PRO_FEATURE_BADGE)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Przejdź do ustawień modułów" })).not.toBeInTheDocument();
  });

  it.each([
    ["Pro", PRO],
    ["okres próbny", TRIAL],
    ["błąd odczytu planu", ERROR],
  ])("%s przy włączonym module: treść strony", (_name, state) => {
    renderGate(state, "products");
    expect(screen.getByText("tresc strony")).toBeInTheDocument();
    expect(screen.queryByText(PRO_FEATURE_BADGE)).not.toBeInTheDocument();
  });

  it("Pro przy wyłączonym module: karta „Moduł wyłączony” jak dziś", () => {
    renderGate(PRO, "products", ALL_OFF);
    expect(screen.getByRole("link", { name: "Przejdź do ustawień modułów" })).toBeInTheDocument();
  });

  it("ładowanie planu: ani treści (bez zapytań do tras Pro), ani karty Pro", () => {
    renderGate(LOADING, "products");
    expect(screen.queryByText("tresc strony")).not.toBeInTheDocument();
    expect(screen.queryByText(PRO_FEATURE_BADGE)).not.toBeInTheDocument();
  });

  it("moduł bez planu (lista oczekujących) na Basic: treść strony", () => {
    subscription.state = BASIC;
    render(
      withProviders(
        <ModuleGate module="waitingList">
          <p>tresc strony</p>
        </ModuleGate>
      )
    );
    expect(screen.getByText("tresc strony")).toBeInTheDocument();
  });
});
