/**
 * Ekran usługi: ostrzeżenie, gdy usługi nie wykonuje żaden aktywny pracownik
 * (klientki nie mogą jej wtedy zarezerwować — test na prod 03.12).
 */
import { render, screen, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { EmployeeAssignmentCard } from "@/app/dashboard/services/[id]/_components/employee-assignment-card";
import type { Employee } from "@/app/dashboard/services/[id]/_types";

vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const WARNING = "Tej usługi nikt nie wykonuje — klientki nie mogą jej zarezerwować";

const ANNA: Employee = {
  id: "e1",
  firstName: "Anna",
  lastName: "Nowak",
  role: "owner",
  isActive: true,
  color: null,
};

function renderCard({
  allEmployees = [ANNA],
  assigned = [] as string[],
  serviceIsActive = true,
} = {}) {
  render(
    <EmployeeAssignmentCard
      serviceId="sv1"
      serviceIsActive={serviceIsActive}
      allEmployees={allEmployees}
      assignedEmployeeIds={new Set(assigned)}
      setAssignedEmployeeIds={vi.fn()}
    />,
  );
}

describe("EmployeeAssignmentCard — ostrzeżenie o usłudze bez wykonawcy", () => {
  it("nikt nieprzypisany: ostrzeżenie bez linku (przypisanie jest w tej samej karcie)", () => {
    renderCard();
    const warning = screen.getByTestId("unassigned-service-warning");
    expect(warning).toHaveTextContent(WARNING);
    expect(within(warning).queryByRole("link")).toBeNull();
  });

  it("salon bez pracowników: ostrzeżenie z linkiem do dodania pracownika", () => {
    renderCard({ allEmployees: [] });
    const link = within(screen.getByTestId("unassigned-service-warning")).getByRole("link", {
      name: "Dodaj pracownika",
    });
    expect(link).toHaveAttribute("href", "/dashboard/employees");
  });

  it("przypisany tylko nieaktywny pracownik (spoza listy aktywnych): ostrzeżenie", () => {
    renderCard({ assigned: ["e-inactive"] });
    expect(screen.getByText(WARNING)).toBeInTheDocument();
  });

  it("przypisany aktywny pracownik: bez ostrzeżenia", () => {
    renderCard({ assigned: ["e1"] });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("nieaktywna usługa: bez ostrzeżenia", () => {
    renderCard({ serviceIsActive: false });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("karta ma kotwicę, do której prowadzi link z listy usług", () => {
    renderCard({ assigned: ["e1"] });
    expect(screen.getByTestId("employee-assignment-section")).toHaveAttribute(
      "id",
      "przypisani-pracownicy",
    );
  });
});
