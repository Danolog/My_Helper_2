import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { DashboardEmployeesToday } from "@/components/dashboard/dashboard-employees-today";
import { DashboardNextAppointment } from "@/components/dashboard/dashboard-next-appointment";
import { DashboardStatsRow } from "@/components/dashboard/dashboard-stats-row";
import { DashboardTodayAppointments } from "@/components/dashboard/dashboard-today-appointments";

const loadingProps = { stats: null, statsLoading: true, statsError: null };

function renderLoadingDashboard() {
  return render(
    <div>
      <DashboardNextAppointment {...loadingProps} />
      <DashboardStatsRow {...loadingProps} />
      <DashboardTodayAppointments {...loadingProps} />
      <DashboardEmployeesToday {...loadingProps} />
    </div>,
  );
}

describe("pulpit w stanie ładowania", () => {
  it("ma dokładnie jeden region role=status z etykietą", () => {
    renderLoadingDashboard();
    const regions = screen.getAllByRole("status");
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveTextContent("Ładowanie pulpitu…");
  });

  it("nadal pokazuje kształty szkieletu we wszystkich kartach", () => {
    const { container } = renderLoadingDashboard();
    // 6 + 4 kafelków statystyk, 3 wizyty, 3 pracowników; karta „Następna
    // wizyta” w czasie ładowania się nie pokazuje (bez własnego szkieletu)
    expect(container.querySelectorAll("[data-skeleton-row]")).toHaveLength(16);
  });
});
