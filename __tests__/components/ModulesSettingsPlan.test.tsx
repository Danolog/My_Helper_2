/**
 * Ustawienia → Moduły według planu. Na Basic moduły planu Pro (magazyn,
 * rabaty, raporty zaawansowane) mają oznaczenie „w planie Pro”, a ich
 * przełącznik jest nieaktywny, dopóki moduł jest wyłączony (włączenie
 * i tak odmówi serwer: 403 `PLAN_UPGRADE_REQUIRED`). Moduł włączony jeszcze
 * w okresie próbnym da się wyłączyć. Pro i nieznany plan — jak dziś.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ModulesSettingsPage from "@/app/dashboard/settings/modules/page";
import { PlanScopeStateProvider, type PlanScopeState } from "@/components/dashboard/plan-scope-provider";
import { DEFAULT_MODULES, type ModulesState } from "@/lib/features";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user-1" } } }) }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const SALON_ID = "salon-1";
const BASIC: PlanScopeState = { status: "known", planScope: "basic", employeeLimit: 2 };
const PRO: PlanScopeState = { status: "known", planScope: "pro", employeeLimit: null };

function stubFetch(modules: ModulesState) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/salons/mine")) {
        return { ok: true, json: async () => ({ success: true, salon: { id: SALON_ID, name: "Salon" } }) } as Response;
      }
      if (url.includes(`/api/salons/${SALON_ID}/modules`)) {
        return { ok: true, json: async () => ({ success: true, data: modules }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    })
  );
}

async function renderPage(plan: PlanScopeState, modules: ModulesState = DEFAULT_MODULES) {
  stubFetch(modules);
  render(
    <PlanScopeStateProvider value={plan}>
      <ModulesSettingsPage />
    </PlanScopeStateProvider>
  );
  await waitFor(() => expect(screen.getByRole("switch", { name: "Magazyn" })).toBeInTheDocument());
}

describe("Ustawienia → Moduły według planu", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("Basic: moduły Pro oznaczone „w planie Pro”, przełącznik nieaktywny", async () => {
    await renderPage(BASIC);
    for (const label of ["Magazyn", "Rabaty i kody rabatowe", "Raporty zaawansowane"]) {
      expect(screen.getByRole("switch", { name: label })).toBeDisabled();
      expect(screen.getByTestId(`module-pro-only-${label}`)).toHaveTextContent("W planie Pro");
    }
    expect(screen.getByRole("link", { name: "Zobacz plan Pro" })).toHaveAttribute("href", "/dashboard/subscription");
    // Moduły bez planu działają jak dziś.
    expect(screen.getByRole("switch", { name: "Lista oczekujących" })).toBeEnabled();
  });

  it("Basic: moduł Pro włączony w okresie próbnym da się wyłączyć", async () => {
    await renderPage(BASIC, { ...DEFAULT_MODULES, products: true });
    expect(screen.getByRole("switch", { name: "Magazyn" })).toBeEnabled();
    expect(screen.getByRole("switch", { name: "Rabaty i kody rabatowe" })).toBeDisabled();
  });

  it("Pro: wszystkie przełączniki aktywne, bez oznaczeń planu", async () => {
    await renderPage(PRO);
    expect(screen.getByRole("switch", { name: "Magazyn" })).toBeEnabled();
    expect(screen.queryByText("W planie Pro")).not.toBeInTheDocument();
  });

  it("plan w trakcie ładowania: przełączniki aktywne, bez oznaczeń (bez migania)", async () => {
    await renderPage({ status: "loading", planScope: null, employeeLimit: null });
    expect(screen.getByRole("switch", { name: "Magazyn" })).toBeEnabled();
    expect(screen.queryByText("W planie Pro")).not.toBeInTheDocument();
  });
});
