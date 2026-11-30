import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useSalonSetup } from "@/hooks/use-salon-setup";

const SALON_ID = "00000000-0000-4000-8000-000000000001";

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

describe("useSalonSetup", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("czeka na salon i statystyki — bez zapytań", () => {
    renderHook(() => useSalonSetup(null, false));
    renderHook(() => useSalonSetup(SALON_ID, null));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("nowy salon: liczy usługi, grafik i wizyty od teraz", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.startsWith("/api/services")) return jsonResponse({ success: true, data: [{}, {}], count: 2 });
      if (url.startsWith("/api/work-schedules/by-salon")) return jsonResponse({ success: true, data: [], count: 0 });
      if (url.startsWith("/api/appointments")) return jsonResponse({ success: true, data: [{}] });
      return jsonResponse({}, 404);
    });

    const { result } = renderHook(() => useSalonSetup(SALON_ID, false));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.data).toEqual({ servicesCount: 2, scheduleEntriesCount: 0, hasUpcomingAppointment: true });
    expect(result.current.failed).toBe(false);
    const urls = fetchMock.mock.calls.map(([url]) => url as string);
    expect(urls).toContain(`/api/services?salonId=${SALON_ID}`);
    expect(urls).toContain(`/api/work-schedules/by-salon?salonId=${SALON_ID}`);
    expect(urls.some((u) => u.startsWith("/api/appointments?startDate="))).toBe(true);
  });

  it("salon z wizytami z ostatnich 30 dni: nie pyta o przyszłe wizyty", async () => {
    fetchMock.mockImplementation(() => jsonResponse({ success: true, data: [], count: 0 }));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, true));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const urls = fetchMock.mock.calls.map(([url]) => url as string);
    expect(urls.some((u) => u.startsWith("/api/appointments"))).toBe(false);
    expect(result.current.data?.hasUpcomingAppointment).toBe(false);
  });

  it("błąd endpointu: failed, bez danych", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith("/api/services") ? jsonResponse({ success: false }, 500) : jsonResponse({ count: 0 }),
    );
    const { result } = renderHook(() => useSalonSetup(SALON_ID, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.failed).toBe(true);
    expect(result.current.data).toBeNull();
  });

  it("odpowiedź bez count: liczy elementy data", async () => {
    fetchMock.mockImplementation(() => jsonResponse({ success: true, data: [{}, {}, {}] }));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.servicesCount).toBe(3);
  });
});
