/**
 * Zadanie 3.5 cz. 3: widok dnia kalendarza na telefonie.
 *
 * Poniżej md (768 px) siatka dnia pokazuje jedną kolumnę pracownika, wybieraną zakładkami
 * (role=tablist, aria-selected). Od md w górę widać wszystkich pracowników jak dotąd. Szybkie
 * dodawanie z kolumny telefonu przekazuje wybranego pracownika. Na telefonie widok jest zawsze
 * „dzień” (tydzień 7 × kolumny jest nieczytelny), wybrany widok wraca na szerokim ekranie.
 * Szerokość ekranu udaje mock window.matchMedia.
 */
import { useState } from "react";
import { act, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CalendarGrid } from "@/app/dashboard/calendar/_components/calendar-grid";
import { useCalendarNavigation } from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import { MD_UP_QUERY } from "@/hooks/use-media-query";
import type { CalendarEvent, Employee } from "@/types/calendar";

vi.mock("@/hooks/use-draggable", () => ({
  useDraggable: () => ({ isDragging: false, dragProps: {}, dragStartPos: null }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/components/dashboard/role-provider", () => ({
  useSalonRole: () => "owner",
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const DAY = new Date("2026-03-03T00:00:00"); // wtorek
// „Teraz” przed otwarciem siatki: wszystkie sloty dnia leżą w przyszłości (szybkie dodawanie aktywne)
const BEFORE_DAY = new Date("2026-03-03T07:00:00");

function makeEmployee(id: string, firstName: string, lastName: string): Employee {
  return {
    id,
    salonId: "salon-1",
    firstName,
    lastName,
    phone: null,
    email: null,
    photoUrl: null,
    role: "employee",
    isActive: true,
    color: "#3b82f6",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

const ewa = makeEmployee("emp-1", "Ewa", "Kowalska");
const marta = makeEmployee("emp-2", "Marta", "Nowak");
const ola = makeEmployee("emp-3", "Ola", "Wiśniewska");

function makeEvent(id: string, employeeId: string, title: string): CalendarEvent {
  const start = new Date("2026-03-03T10:00:00");
  const end = new Date("2026-03-03T11:00:00");
  return {
    id,
    title,
    start,
    end,
    employeeId,
    employeeColor: "#3b82f6",
    appointment: {
      id: `apt-${id}`,
      salonId: "salon-1",
      clientId: "client-1",
      employeeId,
      serviceId: "service-1",
      startTime: start,
      endTime: end,
      status: "scheduled",
      notes: null,
      depositAmount: null,
      depositPaid: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      client: null,
    },
  };
}

/** Udaje szerokość ekranu: telefon (< md) albo szeroki ekran (≥ md). */
function mockViewport(phone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === MD_UP_QUERY ? !phone : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const originalMatchMedia = window.matchMedia;
const onSlotClick = vi.fn();

interface GridOptions {
  employees?: Employee[];
  events?: CalendarEvent[];
  currentView?: "day" | "week";
  initialMobileEmployeeId?: string | null;
}

/** Siatka z wyborem pracownika w stanie „strony” (jak page.tsx przez useCalendarNavigation). */
function GridWithPageState({
  employees = [ewa, marta],
  events = [],
  currentView = "day",
  initialMobileEmployeeId = null,
}: GridOptions) {
  const [mobileEmployeeId, setMobileEmployeeId] = useState<string | null>(initialMobileEmployeeId);
  return (
    <CalendarGrid
      currentDate={DAY}
      currentView={currentView}
      loading={false}
      colorMode="status"
      employees={employees}
      filteredEmployees={employees}
      filteredEvents={events}
      filteredTimeBlocks={[]}
      workSchedules={[]}
      draggedEvent={null}
      dateDisplay="wtorek, 3 marca 2026"
      onDragStart={vi.fn()}
      onDragEnd={vi.fn()}
      onDrop={vi.fn()}
      onEventClick={vi.fn()}
      onEventCancel={vi.fn()}
      onEventComplete={vi.fn()}
      onDayClick={vi.fn()}
      onSlotClick={onSlotClick}
      mobileEmployeeId={mobileEmployeeId}
      onMobileEmployeeChange={setMobileEmployeeId}
    />
  );
}

/** Pracownicy, których kolumny (sloty) są w siatce. */
function renderedEmployeeColumns(container: HTMLElement): string[] {
  const ids = Array.from(container.querySelectorAll<HTMLElement>("[data-time][data-employee-id]")).map(
    (el) => el.dataset.employeeId!
  );
  return [...new Set(ids)];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BEFORE_DAY);
});

afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = originalMatchMedia;
});

describe("Widok dnia — telefon (< md)", () => {
  beforeEach(() => mockViewport(true));

  it("pokazuje jedną kolumnę — pierwszego pracownika — i zakładki wszystkich", () => {
    const { container } = render(<GridWithPageState />);

    expect(renderedEmployeeColumns(container)).toEqual([ewa.id]);
    const tabs = within(screen.getByRole("tablist", { name: "Pracownik" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Ewa Kowalska", "Marta Nowak"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");
  });

  it("zmiana zakładki zmienia kolumnę", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <GridWithPageState events={[makeEvent("ev-ewa", ewa.id, "Wizyta Ewy"), makeEvent("ev-marta", marta.id, "Wizyta Marty")]} />
    );
    expect(screen.getByText("Wizyta Ewy")).toBeInTheDocument();
    expect(screen.queryByText("Wizyta Marty")).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Marta Nowak" }));

    expect(renderedEmployeeColumns(container)).toEqual([marta.id]);
    expect(screen.getByRole("tab", { name: "Marta Nowak" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Ewa Kowalska" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("Wizyta Marty")).toBeInTheDocument();
    expect(screen.queryByText("Wizyta Ewy")).not.toBeInTheDocument();
    // Panel jest opisany wybraną zakładką
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("aria-labelledby", screen.getByRole("tab", { name: "Marta Nowak" }).id);
  });

  it("klik w slot przekazuje wybranego pracownika", async () => {
    const user = userEvent.setup();
    render(<GridWithPageState />);

    await user.click(screen.getByRole("tab", { name: "Marta Nowak" }));
    await user.click(screen.getByRole("button", { name: "Dodaj wizytę: Marta Nowak, 10:30" }));

    expect(onSlotClick).toHaveBeenCalledTimes(1);
    const [time, employeeId] = onSlotClick.mock.calls[0]!;
    expect(employeeId).toBe(marta.id);
    expect((time as Date).toISOString()).toBe(new Date("2026-03-03T10:30:00").toISOString());
  });

  it("strzałki przechodzą między zakładkami (z zawinięciem), aktywna ma tabindex 0", async () => {
    const user = userEvent.setup();
    const { container } = render(<GridWithPageState employees={[ewa, marta, ola]} />);
    screen.getByRole("tab", { name: "Ewa Kowalska" }).focus();

    await user.keyboard("{ArrowRight}");
    expect(renderedEmployeeColumns(container)).toEqual([marta.id]);
    expect(screen.getByRole("tab", { name: "Marta Nowak" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Marta Nowak" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Ewa Kowalska" })).toHaveAttribute("tabindex", "-1");

    await user.keyboard("{End}");
    expect(renderedEmployeeColumns(container)).toEqual([ola.id]);
    await user.keyboard("{ArrowRight}");
    expect(renderedEmployeeColumns(container)).toEqual([ewa.id]);
    await user.keyboard("{ArrowLeft}");
    expect(renderedEmployeeColumns(container)).toEqual([ola.id]);
    await user.keyboard("{Home}");
    expect(renderedEmployeeColumns(container)).toEqual([ewa.id]);
  });

  it("zapamiętany pracownik spoza listy (np. odfiltrowany) — pierwsza kolumna", () => {
    const { container } = render(<GridWithPageState initialMobileEmployeeId="emp-gone" />);
    expect(renderedEmployeeColumns(container)).toEqual([ewa.id]);
    expect(screen.getByRole("tab", { name: "Ewa Kowalska" })).toHaveAttribute("aria-selected", "true");
  });

  it("zapamiętany pracownik z listy — jego kolumna od razu", () => {
    const { container } = render(<GridWithPageState initialMobileEmployeeId={marta.id} />);
    expect(renderedEmployeeColumns(container)).toEqual([marta.id]);
  });

  it("jeden pracownik: bez zakładek", () => {
    const { container } = render(<GridWithPageState employees={[ewa]} />);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(renderedEmployeeColumns(container)).toEqual([ewa.id]);
  });
});

describe("Widok dnia — szeroki ekran (≥ md)", () => {
  beforeEach(() => mockViewport(false));

  it("pokazuje kolumny wszystkich pracowników, bez zakładek", () => {
    const { container } = render(<GridWithPageState employees={[ewa, marta, ola]} />);
    expect(renderedEmployeeColumns(container)).toEqual([ewa.id, marta.id, ola.id]);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("zapamiętany wybór z telefonu nie zawęża siatki", () => {
    const { container } = render(<GridWithPageState initialMobileEmployeeId={marta.id} />);
    expect(renderedEmployeeColumns(container)).toEqual([ewa.id, marta.id]);
  });
});

describe("useCalendarNavigation — widok na telefonie", () => {
  it("forceDayView: wybór tygodnia daje dzień, wybór wraca bez wymuszenia", () => {
    const { result, rerender } = renderHook(
      ({ forceDayView }: { forceDayView: boolean }) => useCalendarNavigation({ forceDayView }),
      { initialProps: { forceDayView: false } }
    );

    act(() => result.current.setCurrentView("week"));
    expect(result.current.currentView).toBe("week");

    rerender({ forceDayView: true });
    expect(result.current.currentView).toBe("day");

    rerender({ forceDayView: false });
    expect(result.current.currentView).toBe("week");
  });

  it("pamięta wybranego pracownika w stanie strony", () => {
    const { result } = renderHook(() => useCalendarNavigation());
    expect(result.current.mobileEmployeeId).toBeNull();
    act(() => result.current.setMobileEmployeeId(marta.id));
    expect(result.current.mobileEmployeeId).toBe(marta.id);
  });
});
