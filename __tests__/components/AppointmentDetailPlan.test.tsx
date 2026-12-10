/**
 * Strona wizyty według planu: na Basic (magazyn tylko w Pro) strona nie pyta
 * tras magazynu (materiały wizyty, lista produktów) i nie pokazuje sekcji
 * materiałów. Pro i okres próbny — jak dziś. W czasie ładowania planu strona
 * czeka z tymi zapytaniami, żeby salon Basic nie dostał 403.
 */
import type { ReactNode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import AppointmentDetailPage from "@/app/dashboard/appointments/[id]/page";
import { ModulesProvider } from "@/components/dashboard/modules-provider";
import { PlanScopeStateProvider, type PlanScopeState } from "@/components/dashboard/plan-scope-provider";
import { DEFAULT_MODULES } from "@/lib/features";

// Stabilny obiekt routera — strona ma go w zależnościach efektów pobierania.
const router = vi.hoisted(() => ({ push: () => {}, replace: () => {}, back: () => {} }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "appt-1" }),
  useRouter: () => router,
}));

// Dialogi ładowane leniwie nie renderują się; test czyta tylko ich propsy.
const dialogProps = vi.hoisted(() => ({ all: [] as Record<string, unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: () => (props: Record<string, unknown>) => {
    dialogProps.all.push(props);
    return null;
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }),
}));

vi.mock("@/hooks/use-salon-id", () => ({
  useSalonId: () => ({ salonId: "salon-1", loading: false }),
}));

const tabSync = vi.hoisted(() => ({
  notifyChange: vi.fn(),
  onRefetch: null as null | (() => void | Promise<void>),
}));

vi.mock("@/hooks/use-tab-sync", () => ({
  useTabSync: vi.fn((_resource: string, onRefetch: () => void | Promise<void>) => {
    tabSync.onRefetch = onRefetch;
    return { notifyChange: tabSync.notifyChange };
  }),
}));

interface DepositMarkButtonStubProps {
  onChanged: () => void | Promise<void>;
  notifyChange: () => void;
}

const depositButton = vi.hoisted(() => ({
  props: null as null | DepositMarkButtonStubProps,
}));

// Karty szczegółów wizyty mają własne testy; tu liczy się, o co strona pyta API.
vi.mock("@/components/appointments/detail", () => ({
  AppointmentHeader: () => <div data-testid="stub-header" />,
  AppointmentInfoCard: () => null,
  AppointmentRefundStatus: ({ children }: { children?: ReactNode }) => <>{children}</>,
  DepositMarkButton: (props: DepositMarkButtonStubProps) => {
    depositButton.props = props;
    return <div data-testid="stub-deposit-mark-btn" />;
  },
  AppointmentNotes: () => null,
  AppointmentTreatment: () => null,
  AppointmentCommission: () => null,
  AppointmentInvoiceCard: () => <div data-testid="stub-invoice-card" />,
  AppointmentMaterials: () => <div data-testid="stub-materials" />,
}));

const APPOINTMENT = {
  id: "appt-1",
  salonId: "salon-1",
  status: "completed",
  startTime: "2026-11-10T10:00:00.000Z",
  endTime: "2026-11-10T10:30:00.000Z",
};

function mockFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/appointments/appt-1")) {
      return { ok: true, json: async () => ({ success: true, data: APPOINTMENT }) } as Response;
    }
    if (url.endsWith("/api/appointments/appt-1/invoice")) {
      return {
        ok: true,
        json: async () => ({ success: true, hasInvoice: true, data: { id: "inv-1" } }),
      } as Response;
    }
    return { ok: true, json: async () => ({ success: true, data: [] }) } as Response;
  });
}

function renderPage(plan: PlanScopeState) {
  return render(
    <ModulesProvider modules={DEFAULT_MODULES}>
      <PlanScopeStateProvider value={plan}>
        <AppointmentDetailPage />
      </PlanScopeStateProvider>
    </ModulesProvider>
  );
}

function fetchedUrls(): string[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
}

const inventoryUrls = () => fetchedUrls().filter((u) => u.includes("/materials") || u.includes("/api/products"));

describe("AppointmentDetailPage — magazyn według planu", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetch());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("Basic: bez zapytań o materiały i produkty, bez sekcji materiałów", async () => {
    renderPage({ status: "known", planScope: "basic", employeeLimit: 2 });
    await waitFor(() => expect(screen.getByTestId("stub-header")).toBeInTheDocument());
    expect(inventoryUrls()).toEqual([]);
    expect(screen.queryByTestId("stub-materials")).not.toBeInTheDocument();
  });

  it("Pro (także okres próbny): materiały i produkty pobrane, sekcja widoczna", async () => {
    renderPage({ status: "known", planScope: "pro", employeeLimit: null });
    await waitFor(() => expect(screen.getByTestId("stub-materials")).toBeInTheDocument());
    await waitFor(() => {
      expect(fetchedUrls()).toContain("/api/appointments/appt-1/materials");
      expect(fetchedUrls()).toContain("/api/products?salonId=salon-1");
    });
  });

  it("plan w trakcie ładowania: strona czeka z zapytaniami magazynu", async () => {
    renderPage({ status: "loading", planScope: null, employeeLimit: null });
    await waitFor(() => expect(screen.getByTestId("stub-header")).toBeInTheDocument());
    expect(inventoryUrls()).toEqual([]);
  });

  it("plan nieznany (błąd odczytu): jak przed planami — serwer rozstrzyga", async () => {
    renderPage({ status: "unknown", planScope: null, employeeLimit: null });
    await waitFor(() => expect(fetchedUrls()).toContain("/api/appointments/appt-1/materials"));
  });
});
