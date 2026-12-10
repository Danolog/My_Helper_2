/**
 * Kalendarz i strona usługi według planu: na Basic (magazyn tylko w Pro) nie
 * pytają tras magazynu — materiałów wizyty przy zakończeniu z kalendarza,
 * produktów przypiętych do usługi i listy produktów. Pro i plan nieznany —
 * jak dziś (dostępu i tak pilnuje serwer).
 */
import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCalendarNavigation } from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import { useServiceData } from "@/app/dashboard/services/[id]/_hooks/use-service-data";
import { PlanScopeStateProvider, type PlanScopeState } from "@/components/dashboard/plan-scope-provider";
import type { CalendarEvent } from "@/types/calendar";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/dashboard/role-provider", () => ({ useSalonRole: () => "owner" }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const BASIC: PlanScopeState = { status: "known", planScope: "basic", employeeLimit: 2 };
const PRO: PlanScopeState = { status: "known", planScope: "pro", employeeLimit: null };
const UNKNOWN: PlanScopeState = { status: "unknown", planScope: null, employeeLimit: null };

function wrapperFor(plan: PlanScopeState) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <PlanScopeStateProvider value={plan}>{children}</PlanScopeStateProvider>;
  };
}

function fetchedUrls(): string[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
}
const inventoryUrls = () => fetchedUrls().filter((u) => u.includes("/materials") || u.includes("/products"));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) }) as Response)
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const EVENT = { id: "appt-1", appointment: { id: "appt-1" } } as unknown as CalendarEvent;

describe("kalendarz — zakończenie wizyty", () => {
  it("Basic: okno zakończenia otwiera się bez pytania o materiały", async () => {
    const { result } = renderHook(() => useCalendarNavigation(), { wrapper: wrapperFor(BASIC) });
    await act(async () => {
      await result.current.handleCompleteAppointment(EVENT);
    });
    expect(result.current.completeDialogOpen).toBe(true);
    expect(result.current.completeMaterials).toEqual([]);
    expect(inventoryUrls()).toEqual([]);
  });

  it.each([
    ["Pro", PRO],
    ["plan nieznany", UNKNOWN],
  ])("%s: materiały wizyty pobrane jak dziś", async (_name, plan) => {
    const { result } = renderHook(() => useCalendarNavigation(), { wrapper: wrapperFor(plan) });
    await act(async () => {
      await result.current.handleCompleteAppointment(EVENT);
    });
    expect(fetchedUrls()).toContain("/api/appointments/appt-1/materials");
  });
});

describe("strona usługi — produkty przypięte do usługi", () => {
  it("Basic: bez zapytań o produkty usługi i listę produktów", async () => {
    const { result } = renderHook(() => useServiceData({ serviceId: "svc-1", salonId: "salon-1" }), {
      wrapper: wrapperFor(BASIC),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchedUrls().length).toBeGreaterThan(0);
    expect(inventoryUrls()).toEqual([]);
    expect(result.current.inventoryAvailable).toBe(false);
  });

  it("Pro: produkty usługi i lista produktów pobrane", async () => {
    const { result } = renderHook(() => useServiceData({ serviceId: "svc-1", salonId: "salon-1" }), {
      wrapper: wrapperFor(PRO),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchedUrls()).toContain("/api/services/svc-1/products");
    expect(fetchedUrls()).toContain("/api/products?salonId=salon-1");
    expect(result.current.inventoryAvailable).toBe(true);
  });

  it("plan w trakcie ładowania: strona czeka (bez zapytań magazynu, nadal ładowanie)", async () => {
    const { result } = renderHook(() => useServiceData({ serviceId: "svc-1", salonId: "salon-1" }), {
      wrapper: wrapperFor({ status: "loading", planScope: null, employeeLimit: null }),
    });
    expect(result.current.loading).toBe(true);
    expect(inventoryUrls()).toEqual([]);
  });
});
