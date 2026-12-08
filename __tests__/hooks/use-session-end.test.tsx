/**
 * Koniec sesji panelu w kalendarzu: wylogowanie i wygaśnięcie po 15 min
 * bezczynności zamykają okienka z danymi wizyty i czyszczą ich stan (wspólny
 * komputer recepcji: nie może zostać imię i telefon gościa).
 */
import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCalendarNavigation } from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import {
  SESSION_END_GRACE_MS,
  SESSION_END_MAX_DELAY_MS,
  SESSION_END_RETRY_MS,
  useSessionEnd,
} from "@/app/dashboard/calendar/_hooks/use-session-end";
import { APPOINTMENT_TOAST_ID } from "@/components/calendar/appointment-toast-description";
import type { CalendarEvent } from "@/types/calendar";

const auth = vi.hoisted(() => ({
  session: null as null | { user: { id: string }; session: { expiresAt: Date } },
  refetch: vi.fn(async () => {}),
  getSession: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: auth.session, isPending: false, error: null, refetch: auth.refetch }),
  getSession: (...args: unknown[]) => auth.getSession(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(() => "toast-info"),
    warning: vi.fn(() => "toast-warning"),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/components/dashboard/role-provider", () => ({
  useSalonRole: () => "receptionist",
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

const MIN = 60 * 1000;
const NOW = new Date("2026-12-08T10:00:00Z").getTime();

function signedIn(expiresAtMs: number) {
  return { user: { id: "user-reception" }, session: { expiresAt: new Date(expiresAtMs) } };
}

function makeEvent(): CalendarEvent {
  const start = new Date(NOW + 60 * MIN);
  const end = new Date(NOW + 120 * MIN);
  return {
    id: "apt-1",
    title: "Strzyżenie damskie",
    start,
    end,
    employeeId: "emp-1",
    employeeColor: "#3b82f6",
    appointment: {
      id: "apt-1",
      salonId: "salon-1",
      clientId: null,
      employeeId: "emp-1",
      serviceId: "service-1",
      startTime: start,
      endTime: end,
      status: "scheduled",
      notes: null,
      depositAmount: null,
      depositPaid: false,
      guestName: "Anna Gość",
      guestPhone: "500600700",
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
      client: null,
    },
  } as unknown as CalendarEvent;
}

/** Kalendarz jak na stronie: nawigacja + koniec sesji podpięty do zamknięcia okienek. */
function renderCalendar() {
  return renderHook(() => {
    const nav = useCalendarNavigation();
    useSessionEnd(nav.closeAppointmentUi);
    return nav;
  });
}

function openEverything(nav: ReturnType<typeof useCalendarNavigation>) {
  const event = makeEvent();
  nav.handleEventClick(event);
  nav.handleEventCancel(event);
  nav.setCompleteAppointment(event.appointment);
  nav.setCompleteDialogOpen(true);
  nav.handleSlotClick(new Date(NOW + 30 * MIN), "emp-1");
  nav.setScheduleNextData({ clientId: "c-1", serviceId: "s-1", employeeId: "emp-1", suggestedDate: "2026-12-20" });
  nav.setBlockTimeDialogOpen(true);
  nav.setDraggedEvent(event);
  nav.setPendingReschedule({ event, newStartTime: new Date(NOW + 90 * MIN), newEmployeeId: "emp-1" });
  nav.setRescheduleDialogOpen(true);
}

function expectAllClosed(nav: ReturnType<typeof useCalendarNavigation>) {
  expect(toast.dismiss).toHaveBeenCalledWith(APPOINTMENT_TOAST_ID);
  expect({
    reschedule: nav.rescheduleDialogOpen,
    newAppointment: nav.newAppointmentDialogOpen,
    blockTime: nav.blockTimeDialogOpen,
    cancel: nav.cancelDialogOpen,
    complete: nav.completeDialogOpen,
  }).toEqual({ reschedule: false, newAppointment: false, blockTime: false, cancel: false, complete: false });
  expect({
    pendingReschedule: nav.pendingReschedule,
    draggedEvent: nav.draggedEvent,
    newAppointmentDefaults: nav.newAppointmentDefaults,
    scheduleNextData: nav.scheduleNextData,
    cancelAppointmentId: nav.cancelAppointmentId,
    completeAppointment: nav.completeAppointment,
    completeMaterials: nav.completeMaterials,
  }).toEqual({
    pendingReschedule: null,
    draggedEvent: null,
    newAppointmentDefaults: null,
    scheduleNextData: null,
    cancelAppointmentId: null,
    completeAppointment: null,
    completeMaterials: [],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
  auth.session = signedIn(NOW + 15 * MIN);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("kalendarz panelu — koniec sesji zamyka okienka wizyty", () => {
  it("wylogowanie (sesja → brak): okienka zamknięte, dane gościa wyczyszczone", () => {
    const { result, rerender } = renderCalendar();
    act(() => openEverything(result.current));
    expect(result.current.completeDialogOpen).toBe(true);
    expect(result.current.completeAppointment?.guestName).toBe("Anna Gość");
    expect(toast.dismiss).not.toHaveBeenCalled();

    auth.session = null;
    rerender();

    expectAllClosed(result.current);
  });

  it("wygaśnięcie po 15 min: sprawdzenie bez przedłużania sesji, potem zamknięcie i odświeżenie sesji", async () => {
    auth.getSession.mockResolvedValue({ data: null, error: null });
    const { result } = renderCalendar();
    act(() => openEverything(result.current));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * MIN);
    });
    expect(auth.getSession).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_END_GRACE_MS);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(1);
    expect(auth.getSession).toHaveBeenCalledWith({ query: { disableRefresh: true } });
    expect(auth.refetch).toHaveBeenCalledTimes(1);
    expectAllClosed(result.current);
  });

  it("sesja przedłużona innym zapytaniem: okienka zostają, sprawdzenie w nowym terminie", async () => {
    auth.getSession
      .mockResolvedValueOnce({ data: signedIn(NOW + 25 * MIN), error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    const { result } = renderCalendar();
    act(() => openEverything(result.current));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * MIN + SESSION_END_GRACE_MS);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(1);
    expect(result.current.completeDialogOpen).toBe(true);
    expect(toast.dismiss).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * MIN);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(2);
    expectAllClosed(result.current);
  });

  it("błąd sieci przy sprawdzeniu: bez zamykania, ponowienie po minucie", async () => {
    auth.getSession
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ data: null, error: { status: 500 } })
      .mockResolvedValueOnce({ data: null, error: null });
    const { result } = renderCalendar();
    act(() => openEverything(result.current));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * MIN + SESSION_END_GRACE_MS);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(1);
    expect(result.current.completeDialogOpen).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_END_RETRY_MS + SESSION_END_GRACE_MS);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(2);
    expect(result.current.completeDialogOpen).toBe(true);
    expect(auth.refetch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_END_RETRY_MS + SESSION_END_GRACE_MS);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(3);
    expectAllClosed(result.current);
  });

  it("bez sesji od początku: nic nie woła zamknięcia ani serwera", async () => {
    auth.session = null;
    const onEnd = vi.fn();
    renderHook(() => useSessionEnd(onEnd));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * MIN);
    });
    expect(onEnd).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("termin dalszy niż limit setTimeout: zegar przycięty, bez natychmiastowego sprawdzenia", async () => {
    auth.session = signedIn(NOW + 40 * 24 * 60 * MIN);
    renderHook(() => useSessionEnd(vi.fn()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    auth.getSession.mockResolvedValue({ data: signedIn(NOW + 40 * 24 * 60 * MIN), error: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_END_MAX_DELAY_MS);
    });
    expect(auth.getSession).toHaveBeenCalledTimes(1);
  });

  it("odmontowanie (wyjście z kalendarza) czyści zegar sprawdzenia", async () => {
    const onEnd = vi.fn();
    const { unmount } = renderHook(() => useSessionEnd(onEnd));
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * MIN);
    });
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
  });
});
