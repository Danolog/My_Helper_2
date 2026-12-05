import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Termin z linku okienka (`?termin=`) w formularzu rezerwacji, gdy nie da się
// go zaznaczyć: godziny nie ma na liście wolnych (zajęta albo za krótka na
// wybraną usługę) albo termin już minął na zegarze salonu (Europe/Warsaw).

const SALON_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SERVICE_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_ID = "22222222-2222-4222-8222-222222222222";

vi.mock("@/lib/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/features")>()),
  isDepositEnabled: () => false,
  isBlikDepositFlow: () => false,
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: SALON_ID }) }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const salonDetail = {
  id: SALON_ID,
  name: "Salon Testowy",
  services: [
    { id: SERVICE_ID, name: "Koloryzacja", basePrice: "200.00", baseDuration: 120, variants: [], depositRequired: false, depositPercentage: null },
  ],
};

/** Wolne godziny zwracane przez `/api/available-slots` dla każdego dnia. */
const FREE_TIMES = ["09:00", "09:15"];

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.startsWith(`/api/salons/${SALON_ID}/services/${SERVICE_ID}`)) {
    const employees = [{ id: EMPLOYEE_ID, firstName: "Ala", lastName: "Nowak", role: "stylist", color: null }];
    return { ok: true, status: 200, json: async () => ({ success: true, data: { employees } }) } as Response;
  }
  if (url.startsWith(`/api/salons/${SALON_ID}`)) {
    return { ok: true, status: 200, json: async () => ({ success: true, data: salonDetail }) } as Response;
  }
  if (url.startsWith("/api/available-slots")) {
    const date = new URL(url, "http://localhost").searchParams.get("date");
    const slots = FREE_TIMES.map((time) => ({ time, available: true }));
    return { ok: true, status: 200, json: async () => ({ success: true, data: { date, slots } }) } as Response;
  }
  return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) } as Response;
});
global.fetch = fetchMock as unknown as typeof fetch;

import { useBookingData } from "@/app/(client)/salons/[id]/book/_hooks/use-booking-data";

function openFrom(params: Record<string, string>) {
  window.history.replaceState(null, "", `/salons/${SALON_ID}/book?${new URLSearchParams(params).toString()}`);
  return renderHook(() => useBookingData());
}

function slotQueries(): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.startsWith("/api/available-slots"));
}

describe("useBookingData — termin z linku, którego nie da się zaznaczyć", () => {
  beforeEach(() => {
    // Tylko zegar Date — timery zostają prawdziwe dla waitFor.
    vi.useFakeTimers({ toFake: ["Date"] });
    // Sobota 5.12.2026, 12:00 w Warszawie.
    vi.setSystemTime(new Date("2026-12-05T11:00:00Z"));
    fetchMock.mockClear();
    Object.values(toast).forEach((fn) => fn.mockClear());
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  });

  it("link bez usługi, godzina spoza listy po wyborze usługi → „nie zmieści się albo zajęty”", async () => {
    const hook = openFrom({ termin: "2026-12-06T14:00", pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.salon).not.toBeNull());
    act(() => hook.result.current.handleServiceSelect(SERVICE_ID));

    await waitFor(() => expect(hook.result.current.requestedSlotIssue).not.toBeNull());
    expect(hook.result.current.requestedSlotIssue).toEqual({
      slot: { date: "2026-12-06", time: "14:00", serviceId: null, employeeId: EMPLOYEE_ID },
      reason: "service-may-not-fit",
    });
    expect(hook.result.current.selectedEmployeeId).toBe(EMPLOYEE_ID);
    expect(hook.result.current.selectedDate).toBe("2026-12-06");
    expect(hook.result.current.selectedTimeSlot).toBe("");
  });

  it("link z usługą, godzina spoza listy → „nie jest już wolny”", async () => {
    const hook = openFrom({ termin: "2026-12-06T14:00", usluga: SERVICE_ID, pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.requestedSlotIssue).not.toBeNull());
    expect(hook.result.current.requestedSlotIssue?.reason).toBe("taken");
  });

  it("link z usługą, godzina wolna → zaznaczona, bez komunikatu", async () => {
    const hook = openFrom({ termin: "2026-12-06T09:15", usluga: SERVICE_ID, pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.selectedTimeSlot).toBe("09:15"));
    expect(hook.result.current.requestedSlotIssue).toBeNull();
  });

  it("link na wczoraj → komunikat „minął” od razu, dziś zamiast wczoraj, bez zapytania o wczoraj i bez błędu", async () => {
    const hook = openFrom({ termin: "2026-12-04T14:00", usluga: SERVICE_ID, pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.requestedSlotIssue?.reason).toBe("past"));
    expect(hook.result.current.requestedSlotIssue?.slot.date).toBe("2026-12-04");

    // Usługa i pracownik z linku zostają zaznaczone; dzień — dzisiejszy.
    await waitFor(() => expect(hook.result.current.selectedDate).toBe("2026-12-05"));
    expect(hook.result.current.selectedServiceId).toBe(SERVICE_ID);
    expect(hook.result.current.selectedEmployeeId).toBe(EMPLOYEE_ID);
    await waitFor(() => expect(hook.result.current.slotsData?.date).toBe("2026-12-05"));

    expect(slotQueries().some((url) => url.includes("date=2026-12-04"))).toBe(false);
    expect(hook.result.current.selectedTimeSlot).toBe("");
    expect(hook.result.current.requestedSlotIssue?.reason).toBe("past");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("link na dziś, godzina już minęła → „minął”, godzina z listy nie jest zaznaczana", async () => {
    const hook = openFrom({ termin: "2026-12-05T09:00", usluga: SERVICE_ID, pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.slotsData?.date).toBe("2026-12-05"));
    expect(hook.result.current.requestedSlotIssue?.reason).toBe("past");
    expect(hook.result.current.selectedTimeSlot).toBe("");
  });

  it("przełom doby: 00:30 w Warszawie (23:30 UTC dnia poprzedniego) — 00:15 tego dnia minęło", async () => {
    vi.setSystemTime(new Date("2026-12-05T23:30:00Z"));
    const hook = openFrom({ termin: "2026-12-06T00:15", usluga: SERVICE_ID, pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.requestedSlotIssue?.reason).toBe("past"));
    // „Dziś” to dzień salonu (6.12), nie dzień UTC (5.12).
    await waitFor(() => expect(hook.result.current.selectedDate).toBe("2026-12-06"));
    expect(slotQueries().some((url) => url.includes("date=2026-12-05"))).toBe(false);
  });

  it("przełom doby: 00:30 w Warszawie — 10:00 tego samego dnia jeszcze nie minęło", async () => {
    vi.setSystemTime(new Date("2026-12-05T23:30:00Z"));
    const hook = openFrom({ termin: "2026-12-06T10:00", usluga: SERVICE_ID, pracownik: EMPLOYEE_ID });
    await waitFor(() => expect(hook.result.current.requestedSlotIssue).not.toBeNull());
    expect(hook.result.current.requestedSlotIssue?.reason).toBe("taken");
    expect(hook.result.current.selectedDate).toBe("2026-12-06");
  });

  it("godzina z paska na stronie rezerwacji, która już minęła → „minął”, bez zmiany dnia", async () => {
    const hook = openFrom({});
    await waitFor(() => expect(hook.result.current.salon).not.toBeNull());
    act(() => hook.result.current.handleServiceSelect(SERVICE_ID));
    await waitFor(() => expect(hook.result.current.assignedEmployees).toHaveLength(1));
    act(() => hook.result.current.handleEmployeeSelect(EMPLOYEE_ID));
    act(() => hook.result.current.handleDateChange("2026-12-07"));

    act(() =>
      hook.result.current.applySlotRequest({ date: "2026-12-05", time: "10:00", serviceId: null, employeeId: EMPLOYEE_ID }),
    );
    await waitFor(() => expect(hook.result.current.requestedSlotIssue?.reason).toBe("past"));
    expect(hook.result.current.selectedDate).toBe("2026-12-07");
  });
});
