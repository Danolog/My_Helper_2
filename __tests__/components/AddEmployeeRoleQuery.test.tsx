/**
 * „Dodaj recepcję” przy komplecie osób w planie Basic (recenzja Leo #873, U2):
 * link prowadzi do formularza z `?role=reception`, a formularz ustawia rolę
 * z parametru tylko wtedy, gdy wartość jest jedną z ról formularza. Inna
 * wartość (spoza listy, wielkie litery, pusta) → domyślny „Pracownik”.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AddEmployeePage from "@/app/dashboard/employees/add/page";
import {
  ADD_EMPLOYEE_FORM_ROLES,
  EMPLOYEE_ROLES,
  RECEPTION_ROLE,
  addEmployeeFormRole,
  addEmployeeHref,
} from "@/lib/employee-roles";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }) }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const ADD_PATH = "/dashboard/employees/add";

function openAt(search: string) {
  window.history.replaceState(null, "", `${ADD_PATH}${search}`);
  return render(<AddEmployeePage />);
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ success: true, salon: { id: "salon-1" } }), { status: 200 }))
  );
});

afterEach(() => {
  // Odmontowanie przed zdjęciem atrapy fetch: efekty strony nie sięgną po prawdziwą sieć.
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("addEmployeeHref / addEmployeeFormRole", () => {
  it("link „Dodaj recepcję” niesie rolę recepcji z listy ról", () => {
    expect(EMPLOYEE_ROLES).toContain(RECEPTION_ROLE);
    expect(addEmployeeHref(RECEPTION_ROLE)).toBe(`${ADD_PATH}?role=reception`);
    expect(addEmployeeHref()).toBe(ADD_PATH);
  });

  it("rola z parametru tylko z ról formularza", () => {
    for (const role of ADD_EMPLOYEE_FORM_ROLES) expect(addEmployeeFormRole(role)).toBe(role);
    for (const bad of ["admin", "Reception", "receptionist", "", null]) expect(addEmployeeFormRole(bad)).toBeNull();
  });
});

describe("formularz dodania osoby — rola z ?role=", () => {
  it("?role=reception → rola Recepcja", async () => {
    openAt("?role=reception");
    expect(await screen.findByLabelText("Rola")).toHaveValue("reception");
  });

  it("bez parametru → Pracownik", async () => {
    openAt("");
    expect(await screen.findByLabelText("Rola")).toHaveValue("employee");
  });

  it.each(["?role=admin", "?role=Reception", "?role=receptionist", "?role="])("%s (spoza ról formularza) → Pracownik", async (search) => {
    openAt(search);
    expect(await screen.findByLabelText("Rola")).toHaveValue("employee");
  });
});
