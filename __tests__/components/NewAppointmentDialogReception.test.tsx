/**
 * Okno nowej wizyty a wykonawca spoza listy osób przyjmujących (recenzja Leo
 * #873, U1). Kolumna recepcji w kalendarzu albo „Umów kolejną” po wizycie
 * recepcji przekazuje `defaultEmployeeId` recepcji. Lista wyboru jej nie ma
 * (`bookableEmployees`), więc po wczytaniu listy wybór ma być pusty: zapis jest
 * zablokowany, dopóki właściciel nie wybierze osoby z listy. Bez tego pole
 * wyglądało na puste, a zapis wysyłał recepcję i dostawał ogólną odmowę serwera.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewAppointmentDialog } from "@/components/appointments/new-appointment-dialog";

const ctl = vi.hoisted(() => ({ enforced: true }));

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return ctl.enforced;
    },
  };
});
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const EMPLOYEES = [
  { id: "emp-1", firstName: "Ewa", lastName: "Kowalska", role: "employee", isActive: true },
  { id: "emp-r", firstName: "Rita", lastName: "Recepcja", role: "reception", isActive: true },
];

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const employeesFetched = vi.fn();

function renderDialog(defaultEmployeeId: string) {
  return render(
    <NewAppointmentDialog
      open
      onOpenChange={vi.fn()}
      onAppointmentCreated={vi.fn()}
      defaultDate={new Date("2026-03-03T10:30:00")}
      defaultTime="10:30"
      defaultEmployeeId={defaultEmployeeId}
    />
  );
}

beforeEach(() => {
  ctl.enforced = true;
  employeesFetched.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/salons/mine")) return json({ success: true, salon: { id: "salon-1" } });
      if (url.startsWith("/api/employees")) {
        employeesFetched();
        return json({ success: true, data: EMPLOYEES });
      }
      return json({ success: false });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NewAppointmentDialog — wykonawca spoza listy osób przyjmujących", () => {
  it("recepcja z kolumny kalendarza → po wczytaniu listy pusty wybór, zapis zablokowany", async () => {
    renderDialog("emp-r");
    await waitFor(() => expect(employeesFetched).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("save-appointment-btn")).toBeDisabled());
  });

  it("osoba przyjmująca z kolumny → wybór zostaje, zapis możliwy", async () => {
    renderDialog("emp-1");
    await waitFor(() => expect(employeesFetched).toHaveBeenCalled());
    expect(await screen.findByText("Ewa Kowalska")).toBeInTheDocument();
    expect(screen.getByTestId("save-appointment-btn")).toBeEnabled();
  });

  it("przełącznik wyłączony: recepcja jest na liście i zostaje wybrana (dzisiejsze zachowanie)", async () => {
    ctl.enforced = false;
    renderDialog("emp-r");
    await waitFor(() => expect(employeesFetched).toHaveBeenCalled());
    expect(await screen.findByText("Rita Recepcja")).toBeInTheDocument();
    expect(screen.getByTestId("save-appointment-btn")).toBeEnabled();
  });
});
