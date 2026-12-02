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
  client: CalendarEvent["appointment"]["client"] = null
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
  description: ReactNode;
  action?: ToastButton;
  cancel?: ToastButton;
  duration?: number;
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

  it("kliknięcie odnośnika zamyka właśnie to okienko", () => {
    clickEvent(makeEvent("apt-close", new Date(Date.now() - HOUR), "confirmed"));
    renderDescription(lastToast("info").options);

    fireEvent.click(screen.getByRole("link", { name: "Szczegóły wizyty" }));
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith("toast-info");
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

  it("klient z alergią: okienko ostrzegawcze 8 s, odnośnik i „Zakończ wizytę” zostają", () => {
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
    expect(options.duration).toBe(8000);
    expect(options.action?.label).toBe("Zakończ wizytę");
    renderDescription(options);
    expect(screen.getByText(/UWAGA ALERGIE: lateks/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Szczegóły wizyty" }));
    expect(toast.dismiss).toHaveBeenCalledWith("toast-warning");
  });

  it("klient z preferencjami: okienko informacyjne 6 s z odnośnikiem", () => {
    const client = {
      id: "client-1",
      firstName: "Maria",
      lastName: "Kaczmarek",
      allergies: "  ",
      preferences: "kawa bez cukru",
    } as unknown as CalendarEvent["appointment"]["client"];
    clickEvent(makeEvent("apt-pref", new Date(Date.now() + 48 * HOUR), "scheduled", client));

    const { options } = lastToast("info");
    expect(options.duration).toBe(6000);
    renderDescription(options);
    expect(screen.getByRole("link", { name: "Szczegóły wizyty" })).toHaveAttribute(
      "href",
      "/dashboard/appointments/apt-pref"
    );
  });
});
