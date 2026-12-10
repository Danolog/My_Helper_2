/**
 * Strony raportów zaawansowanych przy 403 `PLAN_UPGRADE_REQUIRED` mówią,
 * że raport jest w planie Pro — nie „spróbuj ponownie później”, bo ponowienie
 * nic nie zmieni. Inne błędy zostają przy dotychczasowym tekście.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCancellationReport } from "@/app/dashboard/reports/cancellations/_hooks/use-cancellation-report";
import { usePayrollData } from "@/app/dashboard/reports/employee-payroll/_hooks/use-payroll-data";
import { useMaterialsData } from "@/app/dashboard/reports/materials-profitloss/_hooks/use-materials-data";
import { useProfitabilityData } from "@/app/dashboard/reports/service-profitability/_hooks/use-profitability-data";
import { useYearlyComparisonData } from "@/app/dashboard/reports/yearly-comparison/_hooks/use-yearly-comparison-data";
import { REPORT_PRO_ONLY_MESSAGE } from "@/lib/plan-refusal";

const searchParams = vi.hoisted(() => new URLSearchParams());
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
  usePathname: () => "/dashboard/reports/cancellations",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: { user: { id: "user-1" } }, isPending: false }) }));
vi.mock("@/hooks/use-salon-id", () => ({ useSalonId: () => ({ salonId: "salon-1", loading: false }) }));
vi.mock("@/lib/pdf-export", () => ({ generateReportPDF: vi.fn() }));

function stubReportResponse(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }))
  );
}

const PLAN_REFUSAL = {
  success: false,
  code: "PLAN_UPGRADE_REQUIRED",
  feature: "reportsAdvanced",
  error: "Ta funkcja jest w planie Pro.",
};

const HOOKS = [
  ["wynagrodzenia", usePayrollData],
  ["anulacje", useCancellationReport],
  ["rentowność usług", useProfitabilityData],
  ["zysk/strata materiałów", useMaterialsData],
] as const;

describe("raporty zaawansowane — odmowa planu", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(HOOKS)("%s: 403 PLAN_UPGRADE_REQUIRED → „Ten raport jest w planie Pro.”", async (_name, useReport) => {
    stubReportResponse(403, PLAN_REFUSAL);
    const { result } = renderHook(() => (useReport as () => { error: string | null })());
    await waitFor(() => expect(result.current.error).toBe(REPORT_PRO_ONLY_MESSAGE));
  });

  it.each(HOOKS)("%s: 500 → dotychczasowy tekst (nie plan Pro)", async (_name, useReport) => {
    stubReportResponse(500, { success: false, error: "boom" });
    const { result } = renderHook(() => (useReport as () => { error: string | null })());
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).not.toBe(REPORT_PRO_ONLY_MESSAGE);
  });

  it("porównanie roczne (pobiera na żądanie): 403 → plan Pro, 500 → dotychczasowy tekst", async () => {
    stubReportResponse(403, PLAN_REFUSAL);
    const { result } = renderHook(() => useYearlyComparisonData());
    await act(async () => {
      await result.current.fetchComparison();
    });
    expect(result.current.error).toBe(REPORT_PRO_ONLY_MESSAGE);

    stubReportResponse(500, { success: false, error: "boom" });
    await act(async () => {
      await result.current.fetchComparison();
    });
    expect(result.current.error).toBe("Nie udało się załadować porównania. Spróbuj ponownie później.");
  });
});
