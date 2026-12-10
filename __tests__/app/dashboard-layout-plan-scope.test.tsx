/**
 * Layout panelu liczy zakres planu salonu na serwerze (`getSalonPlanScope`,
 * ta sama reguła co bramki tras) i podaje go do `PlanScopeProvider` dla
 * KAŻDEJ roli — także pracownikowi i recepcji, które nie mają dostępu do karty
 * planu (`/api/subscriptions/current` jest tylko dla właściciela). Do
 * komponentu klienckiego idzie sam zakres, bez danych rozliczeniowych.
 */
import type { ReactElement, ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DashboardLayout from "@/app/dashboard/layout";

const mocks = vi.hoisted(() => ({
  requireDashboardAccess: vi.fn(),
  getSalonContext: vi.fn(),
  getSalonModules: vi.fn(),
  getSalonPlanScope: vi.fn(),
  providerProps: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: vi.fn(), usePathname: () => "/dashboard" }));
vi.mock("@/lib/session", () => ({ requireDashboardAccess: mocks.requireDashboardAccess }));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: mocks.getSalonContext }));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: mocks.getSalonModules }));
vi.mock("@/lib/server/plan-gate", () => ({ getSalonPlanScope: mocks.getSalonPlanScope }));
vi.mock("@/components/dashboard/plan-scope-provider", () => ({
  PlanScopeProvider: ({ children, ...props }: { children: ReactNode }) => {
    mocks.providerProps(props);
    return <>{children}</>;
  },
}));
vi.mock("@/components/dashboard/dashboard-chrome", () => ({
  DashboardChrome: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/dashboard/modules-provider", () => ({
  ModulesProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/dashboard/role-provider", () => ({
  RoleProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const SESSION = { session: { id: "sess-1", userId: "user-1" }, user: { id: "user-1" } };

async function renderLayout() {
  const element = (await DashboardLayout({ children: <div data-testid="subpage" /> })) as ReactElement;
  render(element);
}

beforeEach(() => {
  mocks.getSalonModules.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each(["owner", "employee", "receptionist"] as const)("rola %s", (role) => {
  beforeEach(() => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: true, role });
    mocks.getSalonContext.mockResolvedValue({ salonId: "salon-1", role });
  });

  it.each(["basic", "pro"] as const)("zakres %s z serwera trafia do dostawcy, bez innych danych", async (scope) => {
    mocks.getSalonPlanScope.mockResolvedValue(scope);
    await renderLayout();

    expect(mocks.getSalonPlanScope).toHaveBeenCalledTimes(1);
    expect(mocks.getSalonPlanScope).toHaveBeenCalledWith("salon-1");
    expect(mocks.providerProps).toHaveBeenCalledWith({ planScope: scope });
  });
});

describe("panel bez salonu w kontekście", () => {
  it("zakres nieznany (null), bez odczytu planu", async () => {
    mocks.requireDashboardAccess.mockResolvedValue({ session: SESSION, allowed: true, role: "owner" });
    mocks.getSalonContext.mockResolvedValue(null);
    await renderLayout();

    expect(mocks.getSalonPlanScope).not.toHaveBeenCalled();
    expect(mocks.providerProps).toHaveBeenCalledWith({ planScope: null });
  });
});
