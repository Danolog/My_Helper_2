/**
 * Rezerwacja z panelu a kod rabatowy w salonie bez rabatów (plan Basic).
 * Pole kodu chowa się tylko przy znanym zakresie planu; gdy serwer odmówi
 * kodu (403 `PLAN_UPGRADE_REQUIRED`), recepcja i właściciel dostają jasny
 * komunikat „Kody rabatowe są w planie Pro.”, a nie „Nie udało się
 * zweryfikować kodu”. Inne błędy — jak dotąd.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServiceBooking } from "@/app/dashboard/booking/_hooks/use-service-booking";

const h = vi.hoisted(() => ({
  mutationFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => h.mutationFetch(...a) }));
vi.mock("sonner", () => ({ toast: h.toast }));

const PLAN_REFUSAL = {
  success: false,
  code: "PLAN_UPGRADE_REQUIRED",
  feature: "promotions",
  error: "Ta funkcja jest w planie Pro.",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const SERVICE = { id: "svc-1", name: "Strzyżenie", basePrice: "100.00", baseDuration: 60, isActive: true };
const EMPLOYEE = { id: "emp-1", firstName: "Anna", lastName: "Nowak", isActive: true, role: "employee" };

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("/api/services?")) return json(200, { success: true, data: [SERVICE] });
      if (url.includes("/employee-assignments")) return json(200, { success: true, data: [{ employee: EMPLOYEE }] });
      if (url.startsWith("/api/available-slots")) {
        return json(200, { success: true, data: { slots: [{ time: "10:00", available: true }] } });
      }
      return json(200, { success: true, data: [] });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function renderBooking() {
  const hook = renderHook(() => useServiceBooking({ salonId: "salon-1" }));
  await waitFor(() => expect(hook.result.current.services).toHaveLength(1));
  return hook;
}

describe("sprawdzenie kodu rabatowego", () => {
  it("403 PLAN_UPGRADE_REQUIRED → „Kody rabatowe są w planie Pro.”, kod nie zostaje zastosowany", async () => {
    const { result } = await renderBooking();
    h.mutationFetch.mockResolvedValue(json(403, PLAN_REFUSAL));

    act(() => result.current.setPromoCodeInput("RABAT10"));
    await act(() => result.current.handleValidatePromoCode());

    expect(h.toast.error).toHaveBeenCalledWith("Kody rabatowe są w planie Pro.");
    expect(h.toast.error).not.toHaveBeenCalledWith("Nie udało się zweryfikować kodu");
    expect(result.current.promoCodeValidation).toBeNull();
  });

  it("inna odmowa (500) → dotychczasowy komunikat", async () => {
    const { result } = await renderBooking();
    h.mutationFetch.mockResolvedValue(json(500, { success: false, error: "x" }));

    act(() => result.current.setPromoCodeInput("RABAT10"));
    await act(() => result.current.handleValidatePromoCode());

    expect(h.toast.error).toHaveBeenCalledWith("Nie udało się zweryfikować kodu");
  });
});

describe("rezerwacja z kodem rabatowym", () => {
  it("403 PLAN_UPGRADE_REQUIRED przy zapisie → komunikat o planie Pro i kod usunięty z formularza", async () => {
    const { result } = await renderBooking();
    act(() => result.current.handleServiceChange("svc-1"));
    await waitFor(() => expect(result.current.availableEmployees).toHaveLength(1));
    act(() => result.current.handleEmployeeSelect("emp-1"));
    act(() => result.current.handleDateChange("2027-01-11"));
    await waitFor(() => expect(result.current.slotsData).not.toBeNull());
    act(() => result.current.setSelectedTimeSlot("10:00"));

    h.mutationFetch.mockResolvedValueOnce(
      json(200, {
        success: true,
        data: { valid: true, code: "RABAT10", promoCodeId: "pc-1", discountType: "percentage", discountValue: 10 },
      })
    );
    act(() => result.current.setPromoCodeInput("RABAT10"));
    await act(() => result.current.handleValidatePromoCode());
    expect(result.current.promoCodeValidation?.valid).toBe(true);

    h.mutationFetch.mockResolvedValueOnce(json(403, PLAN_REFUSAL));
    await act(() => result.current.handleBookAppointment());

    expect(h.toast.error).toHaveBeenLastCalledWith("Kody rabatowe są w planie Pro.");
    expect(result.current.promoCodeValidation).toBeNull();
    expect(result.current.promoCodeInput).toBe("");
  });
});
