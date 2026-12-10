/**
 * Rezerwacja z panelu: pole kodu rabatowego tylko w planie z rabatami (Pro,
 * okres próbny). Na Basic pola nie ma — trasa wizyty i tak odmówiłaby kodu
 * (403 `PLAN_UPGRADE_REQUIRED`). Plan nieznany albo w trakcie ładowania:
 * pole jak dziś.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import BookingPage from "@/app/dashboard/booking/page";
import { PlanScopeStateProvider, type PlanScopeState } from "@/components/dashboard/plan-scope-provider";

vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }) }));
vi.mock("@/hooks/use-salon-id", () => ({ useSalonId: () => ({ salonId: "salon-1", loading: false }) }));
vi.mock("@/app/dashboard/booking/_hooks/use-service-booking", () => ({
  useServiceBooking: () => ({ selectedClientId: "", canBook: false, selectedService: null }),
}));
vi.mock("@/app/dashboard/booking/_hooks/use-package-booking", () => ({
  usePackageBooking: () => ({ availablePackages: [], resetPackageState: vi.fn() }),
}));
const stub = vi.hoisted(() => (testId: string) => {
  const Stub = () => <div data-testid={testId} />;
  Stub.displayName = `Stub(${testId})`;
  return Stub;
});
vi.mock("@/app/dashboard/booking/_components/booking-mode-toggle", () => ({ BookingModeToggle: stub("mode") }));
vi.mock("@/app/dashboard/booking/_components/booking-summary-card", () => ({ BookingSummaryCard: stub("summary") }));
vi.mock("@/app/dashboard/booking/_components/client-select-card", () => ({ ClientSelectCard: stub("client") }));
vi.mock("@/app/dashboard/booking/_components/date-select-card", () => ({ DateSelectCard: stub("date") }));
vi.mock("@/app/dashboard/booking/_components/employee-select-card", () => ({ EmployeeSelectCard: stub("employee") }));
vi.mock("@/app/dashboard/booking/_components/package-booking-flow", () => ({ PackageBookingFlow: stub("package") }));
vi.mock("@/app/dashboard/booking/_components/promo-code-card", () => ({ PromoCodeCard: stub("promo-code-card") }));
vi.mock("@/app/dashboard/booking/_components/service-select-card", () => ({ ServiceSelectCard: stub("service") }));
vi.mock("@/app/dashboard/booking/_components/time-slots-card", () => ({ TimeSlotsCard: stub("slots") }));

function renderPage(plan: PlanScopeState) {
  render(
    <PlanScopeStateProvider value={plan}>
      <BookingPage />
    </PlanScopeStateProvider>
  );
}

describe("rezerwacja z panelu — pole kodu rabatowego według planu", () => {
  it("Basic: bez pola kodu rabatowego", () => {
    renderPage({ status: "known", planScope: "basic", employeeLimit: 2 });
    expect(screen.getByTestId("service")).toBeInTheDocument();
    expect(screen.queryByTestId("promo-code-card")).not.toBeInTheDocument();
  });

  it.each([
    ["Pro", { status: "known", planScope: "pro", employeeLimit: null }],
    ["ładowanie planu", { status: "loading", planScope: null, employeeLimit: null }],
    ["plan nieznany", { status: "unknown", planScope: null, employeeLimit: null }],
  ] as const)("%s: pole kodu jak dziś", (_name, plan) => {
    renderPage(plan as PlanScopeState);
    expect(screen.getByTestId("promo-code-card")).toBeInTheDocument();
  });
});
