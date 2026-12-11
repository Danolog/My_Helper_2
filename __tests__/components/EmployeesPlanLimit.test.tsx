/**
 * Pracownicy a limit osób planu Basic. Licznik „2 z 2 w planie Basic” liczy
 * aktywne osoby przyjmujące klientów (bez recepcji, ta sama reguła co serwer:
 * `isServiceProviderRole`). Przy komplecie przycisk dodania jest nieaktywny
 * z wyjaśnieniem i odnośnikiem do planu Pro; recepcję da się dodać zawsze.
 * Zapis zmian odpowiada na 403 `EMPLOYEE_LIMIT_REACHED` i 503
 * `EMPLOYEE_SLOT_BUSY` zrozumiałym komunikatem.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EmployeesPage from "@/app/dashboard/employees/page";
import { PlanScopeStateProvider, type PlanScopeState } from "@/components/dashboard/plan-scope-provider";
import { EMPLOYEE_LIMIT_REACHED_MESSAGE } from "@/lib/plan-access";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/employees",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }) }));
vi.mock("@/hooks/use-tab-sync", () => ({ useTabSync: () => ({ notifyChange: vi.fn() }) }));
const mutation = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...args: unknown[]) => mutation.fetch(...args) }));

const BASIC: PlanScopeState = { status: "known", planScope: "basic", employeeLimit: 2 };
const PRO: PlanScopeState = { status: "known", planScope: "pro", employeeLimit: null };

type Row = { id: string; firstName: string; lastName: string; role: string; isActive: boolean };
const person = (id: string, role: string, isActive = true): Row => ({ id, firstName: "Anna", lastName: id, role, isActive });

const AT_LIMIT: Row[] = [
  person("wlasciciel", "owner"),
  person("stylistka", "employee"),
  person("recepcja", "reception"),
  person("dawna", "employee", false),
];

function stubFetch(employees: Row[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
      if (url.includes("/api/salons/mine")) return json({ success: true, salon: { id: "salon-1" } });
      if (url.includes("/api/employees?")) {
        return json({ success: true, data: employees.map((e) => ({ ...e, email: null, phone: null, color: null, userId: null })) });
      }
      if (url.includes("/api/employees/")) {
        const id = url.split("/api/employees/")[1];
        const row = employees.find((e) => e.id === id)!;
        return json({ success: true, data: { ...row, email: null, phone: null, color: null, userId: null, serviceIds: [] } });
      }
      if (url.includes("/api/services")) return json({ success: true, data: [] });
      throw new Error(`Unexpected fetch: ${url}`);
    })
  );
}

async function renderPage(plan: PlanScopeState, employees: Row[]) {
  stubFetch(employees);
  render(
    <PlanScopeStateProvider value={plan}>
      <EmployeesPage />
    </PlanScopeStateProvider>
  );
  await waitFor(() => expect(screen.getAllByTestId(`employee-row-${employees[0]!.id}`).length).toBeGreaterThan(0));
}

describe("Pracownicy — limit osób planu Basic", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("Basic z kompletem: licznik 2 z 2, przycisk nieaktywny z wyjaśnieniem, recepcję można dodać", async () => {
    await renderPage(BASIC, AT_LIMIT);

    expect(screen.getByTestId("employee-limit-counter")).toHaveTextContent("Osoby przyjmujące klientów: 2 z 2 w planie Basic");
    const add = screen.getByRole("button", { name: "Dodaj pracownika" });
    expect(add).toBeDisabled();
    const reason = screen.getByTestId("employee-limit-reason");
    expect(add).toHaveAttribute("aria-describedby", reason.id);
    expect(reason).toHaveTextContent("Plan Basic obejmuje najwyżej 2 osoby przyjmujące klientów.");
    expect(reason).toHaveTextContent("Recepcję możesz dodać bez limitu.");
    expect(screen.getByRole("link", { name: "Dodaj recepcję" })).toHaveAttribute("href", "/dashboard/employees/add?role=reception");
    expect(screen.getByRole("link", { name: "Zobacz plan Pro" })).toHaveAttribute("href", "/dashboard/subscription");
  });

  it("Basic poniżej limitu: licznik 1 z 2, przycisk dodania działa", async () => {
    await renderPage(BASIC, [person("wlasciciel", "owner"), person("recepcja", "reception")]);

    expect(screen.getByTestId("employee-limit-counter")).toHaveTextContent("1 z 2 w planie Basic");
    expect(screen.getByRole("link", { name: "Dodaj pracownika" })).toHaveAttribute("href", "/dashboard/employees/add");
    expect(screen.queryByTestId("employee-limit-reason")).not.toBeInTheDocument();
  });

  it.each([
    ["Pro", PRO],
    ["plan nieznany (ładowanie)", { status: "loading", planScope: null, employeeLimit: null } as PlanScopeState],
  ])("%s: bez licznika, przycisk dodania jak dziś", async (_name, plan) => {
    await renderPage(plan, AT_LIMIT);
    expect(screen.queryByTestId("employee-limit-counter")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dodaj pracownika" })).toBeInTheDocument();
  });

  async function saveEdit(status: number, body: unknown) {
    mutation.fetch.mockResolvedValue({ status, ok: false, json: async () => body });
    await renderPage(BASIC, AT_LIMIT);
    fireEvent.click(screen.getAllByTestId("edit-employee-dawna")[0]!);
    await waitFor(() => expect(screen.getByLabelText("Imię *")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Zapisz" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  }

  it("zapis zmian, 403 EMPLOYEE_LIMIT_REACHED: tytuł o limicie i komunikat serwera", async () => {
    await saveEdit(403, { success: false, code: "EMPLOYEE_LIMIT_REACHED", limit: 2, error: EMPLOYEE_LIMIT_REACHED_MESSAGE });
    expect(toast.error).toHaveBeenCalledWith(
      "Limit osób w planie Basic",
      expect.objectContaining({ description: EMPLOYEE_LIMIT_REACHED_MESSAGE })
    );
  });

  it("zapis zmian, 503 EMPLOYEE_SLOT_BUSY: prośba o ponowienie", async () => {
    await saveEdit(503, { success: false, code: "EMPLOYEE_SLOT_BUSY", error: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę." });
    expect(toast.error).toHaveBeenCalledWith(
      "Spróbuj ponownie za chwilę",
      expect.objectContaining({ description: "Trwa inna zmiana w zespole salonu. Spróbuj ponownie za chwilę." })
    );
  });
});
