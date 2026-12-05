import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Źródło rezerwacji online: `?zrodlo=` z adresu strony rezerwacji jedzie
// w żądaniu utworzenia wizyty (pole bookingSource). Tylko wartość z listy;
// nic nie jest zapisywane w przeglądarce (localStorage, sessionStorage, ciasteczka).

const SALON_ID = "salon-1";
const SERVICE_ID = "service-1";
const EMPLOYEE_ID = "employee-1";

vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isDepositEnabled: () => false,
  isBlikDepositFlow: () => false,
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: SALON_ID }) }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const mutationFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", () => ({ mutationFetch }));

const salonDetail = {
  id: SALON_ID,
  name: "Salon Testowy",
  services: [
    { id: SERVICE_ID, name: "Strzyżenie", basePrice: "100.00", baseDuration: 60, variants: [], depositRequired: false, depositPercentage: null },
  ],
};

global.fetch = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  const body = url.startsWith(`/api/salons/${SALON_ID}`) ? { success: true, data: salonDetail } : { success: true, data: [] };
  return { ok: true, json: async () => body } as Response;
}) as unknown as typeof fetch;

import { useBookingData } from "@/app/(client)/salons/[id]/book/_hooks/use-booking-data";

async function bookFrom(search: string): Promise<Record<string, unknown>> {
  window.history.replaceState(null, "", `/salons/${SALON_ID}/book${search}`);
  mutationFetch.mockResolvedValueOnce({ status: 201, ok: true, json: async () => ({ success: true, data: { id: "apt-1" } }) });
  const hook = renderHook(() => useBookingData());
  await waitFor(() => expect(hook.result.current.salon).not.toBeNull());
  act(() => hook.result.current.handleServiceSelect(SERVICE_ID));
  act(() => hook.result.current.handleEmployeeSelect(EMPLOYEE_ID));
  act(() => hook.result.current.handleDateChange("2026-12-01"));
  act(() => {
    hook.result.current.setSelectedTimeSlot("10:00");
    hook.result.current.setGuestName("Jan Kowalski");
    hook.result.current.setGuestPhone("123 456 789");
  });
  await act(async () => {
    await hook.result.current.handleBookAppointment();
  });
  expect(mutationFetch).toHaveBeenCalledTimes(1);
  const [url, init] = mutationFetch.mock.calls[0]! as [string, { body: string }];
  expect(url).toBe("/api/appointments");
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("useBookingData — źródło rezerwacji z adresu", () => {
  beforeEach(() => {
    mutationFetch.mockReset();
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  it("?zrodlo=instagram → bookingSource: instagram w żądaniu", async () => {
    const body = await bookFrom("?zrodlo=instagram");
    expect(body.bookingSource).toBe("instagram");
  });

  it("?zrodlo= spoza listy → pole pominięte", async () => {
    const body = await bookFrom("?zrodlo=reklama-x");
    expect(body).not.toHaveProperty("bookingSource");
  });

  it("bez parametru → pole pominięte", async () => {
    const body = await bookFrom("");
    expect(body).not.toHaveProperty("bookingSource");
  });

  it("znacznik nie jest zapisywany w przeglądarce", async () => {
    // Storage.prototype obejmuje localStorage i sessionStorage.
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await bookFrom("?zrodlo=qr");
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain("qr");
  });
});
