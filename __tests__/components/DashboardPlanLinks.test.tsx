/**
 * Skróty panelu do stron funkcji Pro przechodzą przez ten sam filtr co menu
 * (`isRouteEnabledForModules` / `usePlanFeatureState`). Na Basic nie ma
 * przycisku „Magazyn” na pulpicie, odnośnika do raportu anulacji ani linku
 * „Magazyn” przy materiale w historii klientki — salon nie trafia na kartę
 * „Dostępne w planie Pro” ze skrótu, który mu to poleca. Pro (i okres
 * próbny) oraz zakres nieznany: jak dziś.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientHistoryTab } from "@/components/clients/client-history-tab";
import { DashboardQuickActions } from "@/components/dashboard/dashboard-quick-actions";
import { DashboardStatsRow } from "@/components/dashboard/dashboard-stats-row";
import { ModulesProvider } from "@/components/dashboard/modules-provider";
import { PlanScopeProvider } from "@/components/dashboard/plan-scope-provider";
import { MODULES, type ModulesState } from "@/lib/features";
import type { PlanScope } from "@/lib/plan-access";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ALL_ON = Object.fromEntries(MODULES.map((m) => [m.key, true])) as ModulesState;

function withPlan(ui: React.ReactNode, planScope: PlanScope | null, modules: ModulesState = ALL_ON) {
  return (
    <ModulesProvider modules={modules}>
      <PlanScopeProvider planScope={planScope}>{ui}</PlanScopeProvider>
    </ModulesProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("szybkie akcje na pulpicie", () => {
  function hrefs(planScope: PlanScope | null, modules?: ModulesState): string[] {
    const { unmount } = render(withPlan(<DashboardQuickActions />, planScope, modules));
    const result = screen.getAllByRole("link").map((a) => a.getAttribute("href") ?? "");
    unmount();
    return result;
  }

  it("Basic: bez „Magazyn”, reszta skrótów zostaje", () => {
    const links = hrefs("basic");
    expect(links).not.toContain("/dashboard/products");
    expect(links).toContain("/dashboard/calendar");
    expect(links).toContain("/dashboard/reports/revenue");
  });

  it.each([
    ["Pro / okres próbny", "pro"],
    ["zakres nieznany", null],
  ] as const)("%s: „Magazyn” przy włączonym module", (_name, planScope) => {
    expect(hrefs(planScope)).toContain("/dashboard/products");
  });

  it("Pro z wyłączonym modułem magazynu: bez „Magazyn” (jak menu)", () => {
    expect(hrefs("pro", { ...ALL_ON, products: false })).not.toContain("/dashboard/products");
  });
});

describe("statystyki anulacji na pulpicie", () => {
  const STATS = {
    last30Days: { totalAppointments: 1, completedAppointments: 1, cancelledAppointments: 0, revenue: 0, newClients: 0, averageTicket: 0 },
    cancellationStats: { totalThisMonth: 1, cancelledThisMonth: 0, noShowThisMonth: 0, cancellationRate: 0 },
  } as never;

  function hasReportLink(planScope: PlanScope | null): boolean {
    const { unmount } = render(withPlan(<DashboardStatsRow stats={STATS} statsLoading={false} statsError={null} />, planScope));
    const found = screen.queryAllByRole("link").some((a) => a.getAttribute("href") === "/dashboard/reports/cancellations");
    unmount();
    return found;
  }

  it("Basic: bez odnośnika do raportu anulacji (raport zaawansowany)", () => {
    expect(hasReportLink("basic")).toBe(false);
  });

  it.each(["pro", null] as const)("zakres %s: odnośnik jak dziś", (planScope) => {
    expect(hasReportLink(planScope)).toBe(true);
  });
});

describe("historia wizyt klientki — link „Magazyn” przy materiale", () => {
  const APPOINTMENT = {
    id: "appt-1",
    salonId: "salon-a",
    clientId: "client-1",
    employeeId: "emp-1",
    serviceId: null,
    startTime: "2026-11-20T10:00:00.000Z",
    endTime: "2026-11-20T11:00:00.000Z",
    status: "completed",
    notes: null,
    depositAmount: null,
    depositPaid: false,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak", color: null },
    service: null,
    treatment: null,
    materials: [
      {
        id: "mat-1",
        quantityUsed: "2",
        notes: null,
        product: { id: "prod-1", name: "Farba", unit: "szt.", pricePerUnit: "10.00", category: null },
      },
    ],
  };

  async function renderHistory(planScope: PlanScope | null) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [APPOINTMENT] }) }) as Response)
    );
    render(withPlan(<ClientHistoryTab clientId="client-1" />, planScope));
    fireEvent.click(await screen.findByTestId("appointment-toggle-appt-1"));
    await screen.findByTestId("material-row-mat-1");
  }

  it("Basic: materiał widoczny (historia), bez linku do magazynu", async () => {
    await renderHistory("basic");
    expect(screen.getByTestId("material-name-mat-1")).toHaveTextContent("Farba");
    expect(screen.queryByTestId("material-product-link-mat-1")).not.toBeInTheDocument();
  });

  it.each(["pro", null] as const)("zakres %s: link do magazynu jak dziś", async (planScope) => {
    await renderHistory(planScope);
    expect(screen.getByTestId("material-product-link-mat-1")).toHaveAttribute("href", "/dashboard/products");
  });
});
