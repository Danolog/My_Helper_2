/**
 * Okienko (toast) wizyty z kalendarza panelu: droga do szczegółów wizyty.
 *
 * Toast sonnera ma tylko dwa przyciski (action, cancel). Dla wizyty zaplanowanej
 * zajmują je „Zakończ wizytę” i — w dniu wizyty lub po nim — „Nie przyszedł”,
 * więc szczegóły (/dashboard/appointments/[id], m.in. karta „SMS z telefonu
 * salonu”) są odnośnikiem w opisie okienka, dla każdego statusu.
 */
import type { ReactNode } from "react";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { toast } from "sonner";
import { useCalendarNavigation } from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import { APPOINTMENT_TOAST_ID } from "@/components/calendar/appointment-toast-description";
import { NO_SHOW_LABEL } from "@/lib/no-show";
import type { CalendarEvent } from "@/types/calendar";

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
  useSalonRole: () => "owner",
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

// Zwykły <a>: router Next nie jest zamontowany w happy-dom (jak w PurchaseClosedPanelViews).
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: ReactNode; href: string } & Record<string, unknown>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const HOUR = 60 * 60 * 1000;

type Status = CalendarEvent["appointment"]["status"];

function makeEvent(
  id: string,
  start: Date,
  status: Status,
  client: CalendarEvent["appointment"]["client"] = null,
  guestName: string | null = null
): CalendarEvent {
  const end = new Date(start.getTime() + HOUR);
  return {
    id,
    title: "Strzyżenie damskie",
    start,
    end,
    employeeId: "emp-1",
    employeeColor: "#3b82f6",
    appointment: {
      id,
      salonId: "salon-1",
      clientId: client ? "client-1" : null,
      employeeId: "emp-1",
      serviceId: "service-1",
      startTime: start,
      endTime: end,
      status,
      notes: null,
      depositAmount: null,
      depositPaid: false,
      guestName,
      createdAt: new Date(),
      updatedAt: new Date(),
      client,
    },
  } as CalendarEvent;
}

interface ToastButton {
  label: string;
  onClick: () => void;
}

interface ToastOptions {
  id?: string;
  description: ReactNode;
  action?: ToastButton;
  cancel?: ToastButton;
  duration?: number;
  closeButton?: boolean;
}

function clickEvent(event: CalendarEvent) {
  const { result } = renderHook(() => useCalendarNavigation());
  act(() => result.current.handleEventClick(event));
}

function lastToast(kind: "info" | "warning"): { title: string; options: ToastOptions } {
  const calls = vi.mocked(toast[kind]).mock.calls;
  expect(calls.length, `toast.${kind} wywołany`).toBeGreaterThan(0);
  const [title, options] = calls[calls.length - 1] as unknown as [string, ToastOptions];
  return { title, options };
}

/** Opcje wszystkich wywołań toast.info, w kolejności stuknięć. */
function infoToastOptions(): ToastOptions[] {
  const calls = vi.mocked(toast.info).mock.calls as unknown as [string, ToastOptions][];
  return calls.map(([, options]) => options);
}

function renderDescription(options: ToastOptions) {
  return render(<div>{options.description}</div>);
}

describe("okienko wizyty w kalendarzu — szczegóły wizyty", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("zaplanowana wizyta dzisiaj: „Zakończ wizytę”, „Nie przyszedł” i odnośnik do szczegółów", () => {
    // Godzinę temu: dzień wizyty nadszedł, więc „Nie przyszedł” zajmuje drugi przycisk.
    clickEvent(makeEvent("apt-today", new Date(Date.now() - HOUR), "scheduled"));

    const { title, options } = lastToast("info");
    expect(title).toBe("Wizyta: Strzyżenie damskie");
    expect(options.action?.label).toBe("Zakończ wizytę");
    expect(options.cancel?.label).toBe(NO_SHOW_LABEL);

    renderDescription(options);
    expect(screen.getByText("Brak przypisanego klienta | Status: Zaplanowana")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Szczegóły wizyty" });
    expect(link).toHaveAttribute("href", "/dashboard/appointments/apt-today");
  });

  it("kliknięcie odnośnika zamyka okienko wizyty po stałym id", () => {
    clickEvent(makeEvent("apt-close", new Date(Date.now() - HOUR), "confirmed"));
    renderDescription(lastToast("info").options);

    fireEvent.click(screen.getByRole("link", { name: "Szczegóły wizyty" }));
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith(APPOINTMENT_TOAST_ID);
  });

  // Okienko nie zamyka się samo: każde stuknięcie musi podmieniać to samo
  // okienko, a nie dokładać kolejne (stos okienek z przyciskami innych wizyt).
  it("dwa stuknięcia wizyt: oba okienka z tym samym id", () => {
    const { result } = renderHook(() => useCalendarNavigation());
    act(() => result.current.handleEventClick(makeEvent("apt-a", new Date(Date.now() + 48 * HOUR), "scheduled")));
    act(() => result.current.handleEventClick(makeEvent("apt-b", new Date(Date.now() + 72 * HOUR), "confirmed")));

    expect(infoToastOptions().map((options) => options.id)).toEqual([APPOINTMENT_TOAST_ID, APPOINTMENT_TOAST_ID]);
  });

  // Sonner scala dane okienka o tym samym id: brak klucza zostawiłby przyciski
  // poprzedniej wizyty (np. „Nie przyszedł” innej wizyty).
  it("po wizycie z przyciskami wizyta bez przycisków jawnie czyści action i cancel", () => {
    const { result } = renderHook(() => useCalendarNavigation());
    act(() => result.current.handleEventClick(makeEvent("apt-busy", new Date(Date.now() - HOUR), "scheduled")));
    act(() => result.current.handleEventClick(makeEvent("apt-done", new Date(Date.now() - 24 * HOUR), "completed")));

    const [first, second] = infoToastOptions();
    if (!first || !second) throw new Error("oczekiwane dwa okienka toast.info");
    expect(first.action?.label).toBe("Zakończ wizytę");
    expect(first.cancel?.label).toBe(NO_SHOW_LABEL);
    expect("action" in second).toBe(true);
    expect("cancel" in second).toBe(true);
    expect(second.action).toBeUndefined();
    expect(second.cancel).toBeUndefined();
  });

  it("wyjście z kalendarza (odmontowanie) zamyka okienko wizyty", () => {
    const { result, unmount } = renderHook(() => useCalendarNavigation());
    act(() => result.current.handleEventClick(makeEvent("apt-leave", new Date(Date.now() + 48 * HOUR), "scheduled")));
    expect(toast.dismiss).not.toHaveBeenCalled();

    unmount();
    expect(toast.dismiss).toHaveBeenCalledWith(APPOINTMENT_TOAST_ID);
  });

  it("potwierdzona wizyta w przyszłości: „Zakończ wizytę” bez „Nie przyszedł”, odnośnik jest", () => {
    clickEvent(makeEvent("apt-future", new Date(Date.now() + 48 * HOUR), "confirmed"));

    const { options } = lastToast("info");
    expect(options.action?.label).toBe("Zakończ wizytę");
    expect(options.cancel).toBeUndefined();
    renderDescription(options);
    expect(screen.getByRole("link", { name: "Szczegóły wizyty" })).toHaveAttribute(
      "href",
      "/dashboard/appointments/apt-future"
    );
  });

  it.each<[Status]>([["completed"], ["cancelled"], ["no_show"]])(
    "wizyta %s: bez przycisków, szczegóły przez odnośnik",
    (status) => {
      clickEvent(makeEvent(`apt-${status}`, new Date(Date.now() - 24 * HOUR), status));

      const { options } = lastToast("info");
      expect(options.action).toBeUndefined();
      expect(options.cancel).toBeUndefined();
      renderDescription(options);
      expect(screen.getByRole("link", { name: "Szczegóły wizyty" })).toHaveAttribute(
        "href",
        `/dashboard/appointments/apt-${status}`
      );
    }
  );

  it("klient z alergią: okienko ostrzegawcze bez samozamykania, odnośnik i „Zakończ wizytę” zostają", () => {
    const client = {
      id: "client-1",
      firstName: "Maria",
      lastName: "Kaczmarek",
      allergies: "lateks",
      preferences: null,
    } as unknown as CalendarEvent["appointment"]["client"];
    clickEvent(makeEvent("apt-allergy", new Date(Date.now() + 48 * HOUR), "scheduled", client));

    expect(toast.info).not.toHaveBeenCalled();
    const { options } = lastToast("warning");
    expect(options.duration).toBe(Infinity);
    expect(options.closeButton).toBe(true);
    expect(options.action?.label).toBe("Zakończ wizytę");
    renderDescription(options);
    expect(screen.getByText(/UWAGA ALERGIE: lateks/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Szczegóły wizyty" }));
    expect(toast.dismiss).toHaveBeenCalledWith(APPOINTMENT_TOAST_ID);
  });

  it("klient z preferencjami: okienko informacyjne bez samozamykania, z odnośnikiem", () => {
    const client = {
      id: "client-1",
      firstName: "Maria",
      lastName: "Kaczmarek",
      allergies: "  ",
      preferences: "kawa bez cukru",
    } as unknown as CalendarEvent["appointment"]["client"];
    clickEvent(makeEvent("apt-pref", new Date(Date.now() + 48 * HOUR), "scheduled", client));

    const { options } = lastToast("info");
    expect(options.duration).toBe(Infinity);
    expect(options.closeButton).toBe(true);
    renderDescription(options);
    expect(screen.getByRole("link", { name: "Szczegóły wizyty" })).toHaveAttribute(
      "href",
      "/dashboard/appointments/apt-pref"
    );
  });

  // Test właściciela na telefonie (04.12): okienko znikało po kilku sekundach,
  // zanim dało się stuknąć „Szczegóły wizyty”. Zamyka je krzyżyk albo odnośnik.
  it("okienko bez alergii i preferencji nie zamyka się samo i ma krzyżyk", () => {
    clickEvent(makeEvent("apt-sticky", new Date(Date.now() + 48 * HOUR), "scheduled"));

    const { options } = lastToast("info");
    expect(options.duration).toBe(Infinity);
    expect(options.closeButton).toBe(true);
  });

  // Rezerwacja online gościa: wizyta bez kartoteki klienta, z imieniem gościa.
  it("wizyta gościa bez kartoteki: okienko pokazuje imię gościa", () => {
    clickEvent(
      makeEvent("apt-guest", new Date(Date.now() + 48 * HOUR), "scheduled", null, "Anna Nowak")
    );

    renderDescription(lastToast("info").options);
    expect(screen.getByText("Klient: Anna Nowak (gość) | Status: Zaplanowana")).toBeInTheDocument();
    expect(screen.queryByText(/Brak przypisanego klienta/)).not.toBeInTheDocument();
  });

  it("puste imię gościa (same spacje): „Brak przypisanego klienta”", () => {
    clickEvent(makeEvent("apt-guest-blank", new Date(Date.now() + 48 * HOUR), "scheduled", null, "   "));

    renderDescription(lastToast("info").options);
    expect(screen.getByText("Brak przypisanego klienta | Status: Zaplanowana")).toBeInTheDocument();
  });

  it("kartoteka klienta ma pierwszeństwo przed imieniem gościa", () => {
    const client = {
      id: "client-1",
      firstName: "Maria",
      lastName: "Kaczmarek",
      allergies: null,
      preferences: null,
    } as unknown as CalendarEvent["appointment"]["client"];
    clickEvent(
      makeEvent("apt-both", new Date(Date.now() + 48 * HOUR), "scheduled", client, "Anna Nowak")
    );

    renderDescription(lastToast("info").options);
    expect(screen.getByText("Klient: Maria Kaczmarek | Status: Zaplanowana")).toBeInTheDocument();
  });
});
