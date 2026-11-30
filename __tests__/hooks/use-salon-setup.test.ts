import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  isFirstStepsDone,
  markFirstStepsDone,
  UPCOMING_WINDOW_DAYS,
  useSalonSetup,
} from "@/hooks/use-salon-setup";

const SALON_ID = "00000000-0000-4000-8000-000000000001";
const NEW_SALON = { hasRecentAppointments: false, isWorkingSalon: false };
const RECENT_NOT_WORKING = { hasRecentAppointments: true, isWorkingSalon: false };

/** Atrapa localStorage na Map — Storage środowiska testów nie ma pełnego API. */
function createFakeStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key: string) => items.get(key) ?? null,
    key: (index: number) => Array.from(items.keys())[index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, String(value));
    },
  };
}

function installStorage(storage: Storage) {
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true, writable: true });
}

function jsonResponse(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

/** Usługi 2, grafik 0, wizyty od teraz — z podanych wierszy. */
function mockEndpoints(appointmentRows: unknown[]) {
  return (url: string) => {
    if (url.startsWith("/api/services")) return jsonResponse({ success: true, data: [{}, {}], count: 2 });
    if (url.startsWith("/api/work-schedules/by-salon")) return jsonResponse({ success: true, data: [], count: 0 });
    if (url.startsWith("/api/appointments")) {
      return jsonResponse({ success: true, data: appointmentRows, count: appointmentRows.length });
    }
    return jsonResponse({}, 404);
  };
}

describe("useSalonSetup", () => {
  const fetchMock = vi.fn();
  const originalStorage = window.localStorage;

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    installStorage(createFakeStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    installStorage(originalStorage);
  });

  it("czeka na salon i statystyki — bez zapytań", () => {
    renderHook(() => useSalonSetup(null, NEW_SALON));
    renderHook(() => useSalonSetup(SALON_ID, { hasRecentAppointments: null, isWorkingSalon: false }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("salon pracujący (wizyty i pracownicy): fetch nie jest wołany", async () => {
    const { result } = renderHook(() =>
      useSalonSetup(SALON_ID, { hasRecentAppointments: true, isWorkingSalon: true }),
    );
    expect(result.current).toEqual({ data: null, loading: false, failed: false, skipped: true });
    // Efekty już się wykonały — żadnego zapytania także po nich.
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("salon z flagą 4/4 w localStorage: fetch nie jest wołany", async () => {
    markFirstStepsDone(SALON_ID);
    const { result } = renderHook(() => useSalonSetup(SALON_ID, NEW_SALON));
    expect(result.current.skipped).toBe(true);
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("flaga 4/4 jest per salon", () => {
    markFirstStepsDone(SALON_ID);
    expect(isFirstStepsDone(SALON_ID)).toBe(true);
    expect(isFirstStepsDone("00000000-0000-4000-8000-000000000002")).toBe(false);
  });

  it("zablokowany localStorage: brak flagi, bez wyjątku", () => {
    const blocked = createFakeStorage();
    blocked.getItem = () => {
      throw new Error("SecurityError");
    };
    blocked.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    installStorage(blocked);
    expect(() => markFirstStepsDone(SALON_ID)).not.toThrow();
    expect(isFirstStepsDone(SALON_ID)).toBe(false);
  });

  it("nowy salon: liczy usługi, grafik i wizyty od teraz do +60 dni", async () => {
    fetchMock.mockImplementation(mockEndpoints([{ status: "scheduled" }]));
    const before = Date.now();

    const { result } = renderHook(() => useSalonSetup(SALON_ID, NEW_SALON));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.data).toEqual({ servicesCount: 2, scheduleEntriesCount: 0, hasUpcomingAppointment: true });
    expect(result.current.failed).toBe(false);
    expect(result.current.skipped).toBe(false);
    const urls = fetchMock.mock.calls.map(([url]) => url as string);
    expect(urls).toContain(`/api/services?salonId=${SALON_ID}`);
    expect(urls).toContain(`/api/work-schedules/by-salon?salonId=${SALON_ID}`);

    const appointmentsUrl = urls.find((u) => u.startsWith("/api/appointments?"));
    expect(appointmentsUrl).toBeDefined();
    const params = new URL(appointmentsUrl!, "http://localhost").searchParams;
    const start = new Date(params.get("startDate")!).getTime();
    const end = new Date(params.get("endDate")!).getTime();
    expect(start).toBeGreaterThanOrEqual(before);
    expect(end - start).toBe(UPCOMING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  });

  it("tylko anulowana przyszła wizyta: hasUpcomingAppointment === false", async () => {
    fetchMock.mockImplementation(mockEndpoints([{ status: "cancelled" }, { status: "cancelled" }]));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, NEW_SALON));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.hasUpcomingAppointment).toBe(false);
  });

  it("anulowana i zaplanowana: hasUpcomingAppointment === true", async () => {
    fetchMock.mockImplementation(mockEndpoints([{ status: "cancelled" }, { status: "confirmed" }]));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, NEW_SALON));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.hasUpcomingAppointment).toBe(true);
  });

  it("brak przyszłych wizyt: hasUpcomingAppointment === false", async () => {
    fetchMock.mockImplementation(mockEndpoints([]));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, NEW_SALON));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.hasUpcomingAppointment).toBe(false);
  });

  it("salon z wizytami z ostatnich 30 dni: nie pyta o przyszłe wizyty", async () => {
    fetchMock.mockImplementation(() => jsonResponse({ success: true, data: [], count: 0 }));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, RECENT_NOT_WORKING));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const urls = fetchMock.mock.calls.map(([url]) => url as string);
    expect(urls.some((u) => u.startsWith("/api/appointments"))).toBe(false);
    expect(result.current.data?.hasUpcomingAppointment).toBe(false);
  });

  it("błąd endpointu: failed, bez danych", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith("/api/services") ? jsonResponse({ success: false }, 500) : jsonResponse({ count: 0 }),
    );
    const { result } = renderHook(() => useSalonSetup(SALON_ID, RECENT_NOT_WORKING));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.failed).toBe(true);
    expect(result.current.data).toBeNull();
  });

  it("błąd zapytania o wizyty: failed", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith("/api/appointments") ? jsonResponse({ success: false }, 500) : jsonResponse({ count: 1 }),
    );
    const { result } = renderHook(() => useSalonSetup(SALON_ID, NEW_SALON));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.failed).toBe(true);
  });

  it("odpowiedź bez count: liczy elementy data", async () => {
    fetchMock.mockImplementation(() => jsonResponse({ success: true, data: [{}, {}, {}] }));
    const { result } = renderHook(() => useSalonSetup(SALON_ID, RECENT_NOT_WORKING));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.servicesCount).toBe(3);
  });
});
