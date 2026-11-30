/**
 * Zadanie 3.5: szybkie dodawanie wizyty kliknięciem w wolny termin kalendarza.
 *
 * Wolny slot (w godzinach pracy, bez blokady, bez wizyty, która trzyma termin) jest
 * przyciskiem: klik albo Enter/Spacja przekazuje datę, godzinę i pracownika. Sloty poza
 * godzinami pracy, zablokowane i zajęte nie reagują. Wartości trafiają do okna nowej wizyty.
 */
import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { TimeGrid } from "@/components/calendar/time-grid";
import { WeekTimeGrid } from "@/components/calendar/week-time-grid";
import { CalendarDialogs } from "@/app/dashboard/calendar/_components/calendar-dialogs";
import {
  formatSlotTime,
  useCalendarNavigation,
  type NewAppointmentDefaults,
} from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import type { CalendarEvent, Employee, TimeBlock, WorkSchedule } from "@/types/calendar";

vi.mock("@/hooks/use-draggable", () => ({
  useDraggable: () => ({ isDragging: false, dragProps: {}, dragStartPos: null }),
}));

// Dialogi ładowane leniwie nie renderują się; test czyta tylko ich propsy.
const dialogProps = vi.hoisted(() => ({ all: [] as Record<string, unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: () => (props: Record<string, unknown>) => {
    dialogProps.all.push(props);
    return null;
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/components/dashboard/role-provider", () => ({
  useSalonRole: () => "owner",
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const DAY = new Date("2026-03-03T00:00:00"); // wtorek
const WEEK_START = new Date("2026-03-02T00:00:00"); // poniedziałek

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

function makeEvent(
  id: string,
  status: CalendarEvent["appointment"]["status"],
  startIso: string,
  endIso: string,
  employeeId = ewa.id
): CalendarEvent {
  const start = new Date(startIso);
  const end = new Date(endIso);
  return {
    id,
    title: "Strzyżenie",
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
      status,
      notes: null,
      depositAmount: null,
      depositPaid: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      client: null,
    },
  };
}

function makeSchedule(employeeId: string, dayOfWeek: number, startTime: string, endTime: string): WorkSchedule {
  return { id: `ws-${employeeId}-${dayOfWeek}`, employeeId, dayOfWeek, startTime, endTime, createdAt: new Date() };
}

function makeBlock(employeeId: string, startIso: string, endIso: string): TimeBlock {
  return {
    id: "block-1",
    employeeId,
    startTime: new Date(startIso),
    endTime: new Date(endIso),
    blockType: "break",
    reason: null,
    createdAt: new Date(),
  };
}

/** Slot siatki dnia po pracowniku i lokalnej godzinie. */
function daySlot(container: HTMLElement, employeeId: string, hhmm: string): HTMLElement {
  const [h, m] = hhmm.split(":").map(Number);
  const t = new Date(DAY);
  t.setHours(h!, m!, 0, 0);
  const el = container.querySelector<HTMLElement>(
    `[data-employee-id="${employeeId}"][data-time="${t.toISOString()}"]`
  );
  if (!el) throw new Error(`slot ${employeeId} ${hhmm} not rendered`);
  return el;
}

/** Slot siatki tygodnia po dniu (0 = poniedziałek) i lokalnej godzinie. */
function weekSlot(container: HTMLElement, dayIdx: number, hhmm: string): HTMLElement {
  const [h, m] = hhmm.split(":").map(Number);
  const t = new Date(WEEK_START);
  t.setDate(t.getDate() + dayIdx);
  t.setHours(h!, m!, 0, 0);
  const el = container.querySelector<HTMLElement>(`[data-time="${t.toISOString()}"]`);
  if (!el) throw new Error(`week slot ${dayIdx} ${hhmm} not rendered`);
  return el;
}

interface DayOptions {
  employees?: Employee[];
  events?: CalendarEvent[];
  workSchedules?: WorkSchedule[];
  timeBlocks?: TimeBlock[];
  draggedEvent?: CalendarEvent | null;
  withHandler?: boolean;
}

const onSlotClick = vi.fn();
const onEventClick = vi.fn();
const onDrop = vi.fn();

function renderDay({
  employees = [ewa],
  events = [],
  workSchedules = [],
  timeBlocks = [],
  draggedEvent = null,
  withHandler = true,
}: DayOptions = {}) {
  return render(
    <TimeGrid
      date={DAY}
      employees={employees}
      events={events}
      workSchedules={workSchedules}
      timeBlocks={timeBlocks}
      onDragStart={vi.fn()}
      onDragEnd={vi.fn()}
      onDrop={onDrop}
      onEventClick={onEventClick}
      {...(withHandler ? { onSlotClick } : {})}
      draggedEvent={draggedEvent}
    />
  );
}

function renderWeek({
  employees = [ewa],
  events = [],
  workSchedules = [],
  timeBlocks = [],
}: Omit<DayOptions, "draggedEvent" | "withHandler"> = {}) {
  return render(
    <WeekTimeGrid
      weekStart={WEEK_START}
      employees={employees}
      events={events}
      workSchedules={workSchedules}
      timeBlocks={timeBlocks}
      onEventClick={onEventClick}
      onDayClick={vi.fn()}
      onSlotClick={onSlotClick}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dialogProps.all = [];
});

describe("TimeGrid (widok dnia) — szybkie dodawanie", () => {
  it("klik w wolny slot przekazuje godzinę i pracownika", async () => {
    const user = userEvent.setup();
    const { container } = renderDay({ employees: [ewa, marta] });

    await user.click(daySlot(container, marta.id, "10:30"));

    expect(onSlotClick).toHaveBeenCalledTimes(1);
    const [time, employeeId] = onSlotClick.mock.calls[0]!;
    expect(employeeId).toBe(marta.id);
    expect((time as Date).toISOString()).toBe(new Date("2026-03-03T10:30:00").toISOString());
  });

  it("wolny slot to przycisk z opisem pracownika i godziny", () => {
    renderDay();
    const slot = screen.getByRole("button", { name: "Dodaj wizytę: Ewa Kowalska, 10:00" });
    expect(slot).toHaveAttribute("tabindex", "0");
    expect(slot).toHaveAttribute("data-quick-add", "true");
  });

  it.each([
    ["Enter", "{Enter}"],
    ["Spacja", " "],
  ])("klawisz %s na wolnym slocie otwiera dodawanie", async (_name, key) => {
    const user = userEvent.setup();
    const { container } = renderDay();
    daySlot(container, ewa.id, "12:00").focus();

    await user.keyboard(key);

    expect(onSlotClick).toHaveBeenCalledTimes(1);
    expect(onSlotClick.mock.calls[0]![1]).toBe(ewa.id);
  });

  it("inny klawisz nie otwiera dodawania", async () => {
    const user = userEvent.setup();
    const { container } = renderDay();
    daySlot(container, ewa.id, "12:00").focus();

    await user.keyboard("a");

    expect(onSlotClick).not.toHaveBeenCalled();
  });

  it("slot poza godzinami pracy nie reaguje", async () => {
    const user = userEvent.setup();
    const { container } = renderDay({ workSchedules: [makeSchedule(ewa.id, 2, "09:00", "17:00")] });
    const slot = daySlot(container, ewa.id, "08:00");

    await user.click(slot);

    expect(onSlotClick).not.toHaveBeenCalled();
    expect(slot).not.toHaveAttribute("role");
    expect(slot).not.toHaveAttribute("tabindex");
    // Ten sam pracownik w godzinach pracy dalej przyjmuje klik
    await user.click(daySlot(container, ewa.id, "09:00"));
    expect(onSlotClick).toHaveBeenCalledTimes(1);
  });

  it("dzień wolny: żaden slot pracownika nie reaguje", () => {
    // Grafik tylko na poniedziałek — wtorek to dzień wolny
    renderDay({ workSchedules: [makeSchedule(ewa.id, 1, "09:00", "17:00")] });
    expect(screen.queryAllByRole("button", { name: /^Dodaj wizytę/ })).toHaveLength(0);
  });

  it("zablokowany slot nie reaguje", async () => {
    const user = userEvent.setup();
    const { container } = renderDay({
      timeBlocks: [makeBlock(ewa.id, "2026-03-03T13:00:00", "2026-03-03T14:00:00")],
    });
    const slot = daySlot(container, ewa.id, "13:30");

    await user.click(slot);

    expect(onSlotClick).not.toHaveBeenCalled();
    expect(slot).not.toHaveAttribute("role");
    // Granica półotwarta: slot zaczynający się o końcu blokady jest wolny
    expect(daySlot(container, ewa.id, "14:00")).toHaveAttribute("role", "button");
  });

  it("slot zajęty przez wizytę nie reaguje, anulowana zwalnia termin", async () => {
    const user = userEvent.setup();
    const { container } = renderDay({
      events: [
        makeEvent("ev-active", "scheduled", "2026-03-03T10:00:00", "2026-03-03T11:00:00"),
        makeEvent("ev-cancelled", "cancelled", "2026-03-03T15:00:00", "2026-03-03T16:00:00"),
      ],
    });

    await user.click(daySlot(container, ewa.id, "10:30"));
    expect(onSlotClick).not.toHaveBeenCalled();
    expect(daySlot(container, ewa.id, "10:00")).not.toHaveAttribute("role");
    expect(daySlot(container, ewa.id, "11:00")).toHaveAttribute("role", "button");
    expect(daySlot(container, ewa.id, "15:00")).toHaveAttribute("role", "button");
  });

  it("wizyta jednego pracownika nie zajmuje slotu drugiego", () => {
    const { container } = renderDay({
      employees: [ewa, marta],
      events: [makeEvent("ev-1", "confirmed", "2026-03-03T10:00:00", "2026-03-03T11:00:00", ewa.id)],
    });
    expect(daySlot(container, ewa.id, "10:00")).not.toHaveAttribute("role");
    expect(daySlot(container, marta.id, "10:00")).toHaveAttribute("role", "button");
  });

  it("klik w wizytę otwiera wizytę, nie dodawanie", async () => {
    const user = userEvent.setup();
    const event = makeEvent("ev-1", "scheduled", "2026-03-03T10:00:00", "2026-03-03T11:00:00");
    const { container } = renderDay({ events: [event] });

    await user.click(container.querySelector<HTMLElement>('[data-event-id="ev-1"]')!);

    expect(onEventClick).toHaveBeenCalledWith(event);
    expect(onSlotClick).not.toHaveBeenCalled();
  });

  it("w trakcie przeciągania klik w slot nie otwiera dodawania (koniec drag ≠ klik)", async () => {
    const user = userEvent.setup();
    const dragged = makeEvent("ev-drag", "scheduled", "2026-03-03T10:00:00", "2026-03-03T11:00:00", marta.id);
    const { container } = renderDay({ draggedEvent: dragged });

    await user.click(daySlot(container, ewa.id, "12:00"));

    expect(onSlotClick).not.toHaveBeenCalled();
  });

  it("bez onSlotClick sloty nie są przyciskami", () => {
    renderDay({ withHandler: false });
    expect(screen.queryAllByRole("button", { name: /^Dodaj wizytę/ })).toHaveLength(0);
  });
});

describe("WeekTimeGrid (widok tygodnia) — szybkie dodawanie", () => {
  it("jeden pracownik w filtrze: data, godzina i pracownik", async () => {
    const user = userEvent.setup();
    const { container } = renderWeek({ employees: [ewa] });

    await user.click(weekSlot(container, 2, "14:00")); // środa

    expect(onSlotClick).toHaveBeenCalledTimes(1);
    const [time, employeeId] = onSlotClick.mock.calls[0]!;
    expect((time as Date).toISOString()).toBe(new Date("2026-03-04T14:00:00").toISOString());
    expect(employeeId).toBe(ewa.id);
    expect(
      screen.getByRole("button", { name: "Dodaj wizytę: Ewa Kowalska, Śr 4.03, 14:00" })
    ).toBeInTheDocument();
  });

  it("wielu pracowników: data i godzina bez pracownika", async () => {
    const user = userEvent.setup();
    const { container } = renderWeek({ employees: [ewa, marta] });

    await user.click(weekSlot(container, 0, "09:30"));

    expect(onSlotClick).toHaveBeenCalledTimes(1);
    const [time, employeeId] = onSlotClick.mock.calls[0]!;
    expect((time as Date).toISOString()).toBe(new Date("2026-03-02T09:30:00").toISOString());
    expect(employeeId).toBeUndefined();
    expect(screen.getByRole("button", { name: "Dodaj wizytę: Pon 2.03, 09:30" })).toBeInTheDocument();
  });

  it("klawiatura: Enter na slocie tygodnia", async () => {
    const user = userEvent.setup();
    const { container } = renderWeek();
    weekSlot(container, 4, "16:00").focus();

    await user.keyboard("{Enter}");

    expect(onSlotClick).toHaveBeenCalledTimes(1);
  });

  it("poza godzinami pracy (jeden pracownik) nie reaguje", async () => {
    const user = userEvent.setup();
    const { container } = renderWeek({ workSchedules: [makeSchedule(ewa.id, 2, "09:00", "17:00")] });

    await user.click(weekSlot(container, 1, "08:00")); // wtorek przed otwarciem
    await user.click(weekSlot(container, 0, "10:00")); // poniedziałek bez grafiku = dzień wolny

    expect(onSlotClick).not.toHaveBeenCalled();
    expect(weekSlot(container, 1, "09:00")).toHaveAttribute("role", "button");
  });

  it("zablokowany i zajęty slot nie reagują", async () => {
    const user = userEvent.setup();
    const { container } = renderWeek({
      employees: [ewa, marta],
      events: [makeEvent("ev-1", "scheduled", "2026-03-03T10:00:00", "2026-03-03T11:00:00", marta.id)],
      timeBlocks: [makeBlock(ewa.id, "2026-03-05T12:00:00", "2026-03-05T13:00:00")],
    });

    await user.click(weekSlot(container, 1, "10:00"));
    await user.click(weekSlot(container, 3, "12:30"));

    expect(onSlotClick).not.toHaveBeenCalled();
    expect(weekSlot(container, 1, "11:00")).toHaveAttribute("role", "button");
  });
});

describe("useCalendarNavigation — wartości dla okna nowej wizyty", () => {
  it("formatSlotTime daje HH:MM lokalnie", () => {
    expect(formatSlotTime(new Date("2026-03-03T09:05:00"))).toBe("09:05");
    expect(formatSlotTime(new Date("2026-03-03T18:30:00"))).toBe("18:30");
  });

  it("klik w slot otwiera okno z datą, godziną i pracownikiem", () => {
    const { result } = renderHook(() => useCalendarNavigation());
    const time = new Date("2026-03-03T10:30:00");

    act(() => result.current.handleSlotClick(time, ewa.id));

    expect(result.current.newAppointmentDialogOpen).toBe(true);
    expect(result.current.newAppointmentDefaults).toEqual({ date: time, time: "10:30", employeeId: ewa.id });
  });

  it("klik w slot bez pracownika (tydzień, wielu pracowników)", () => {
    const { result } = renderHook(() => useCalendarNavigation());

    act(() => result.current.handleSlotClick(new Date("2026-03-04T14:00:00")));

    expect(result.current.newAppointmentDefaults?.employeeId).toBeUndefined();
    expect(result.current.newAppointmentDefaults?.time).toBe("14:00");
  });

  it("przycisk „Nowa wizyta” otwiera okno bez wartości ze slotu", () => {
    const { result } = renderHook(() => useCalendarNavigation());
    act(() => result.current.handleSlotClick(new Date("2026-03-03T10:30:00"), ewa.id));
    act(() => result.current.setNewAppointmentDialogOpen(false));

    act(() => result.current.openNewAppointment());

    expect(result.current.newAppointmentDialogOpen).toBe(true);
    expect(result.current.newAppointmentDefaults).toBeNull();
  });
});

describe("CalendarDialogs — okno nowej wizyty dostaje wartości ze slotu", () => {
  const CURRENT_DATE = new Date("2026-03-01T12:00:00");

  function renderDialogs(
    newAppointmentDefaults: NewAppointmentDefaults | null,
    scheduleNextData: { clientId: string; serviceId: string; employeeId: string; suggestedDate: string } | null = null
  ) {
    render(
      <CalendarDialogs
        rescheduleDialogOpen={false}
        onRescheduleOpenChange={vi.fn()}
        pendingReschedule={null}
        onConfirmReschedule={vi.fn()}
        onCancelReschedule={vi.fn()}
        isRescheduling={false}
        newAppointmentDialogOpen
        onNewAppointmentOpenChange={vi.fn()}
        onAppointmentCreated={vi.fn()}
        defaultDate={CURRENT_DATE}
        newAppointmentDefaults={newAppointmentDefaults}
        scheduleNextData={scheduleNextData}
        cancelDialogOpen={false}
        onCancelDialogOpenChange={vi.fn()}
        cancelAppointmentId={null}
        onAppointmentCancelled={vi.fn()}
        blockTimeDialogOpen={false}
        onBlockTimeOpenChange={vi.fn()}
        employees={[ewa]}
        onBlockCreated={vi.fn()}
        completeDialogOpen={false}
        onCompleteDialogOpenChange={vi.fn()}
        completeAppointment={null}
        completeMaterials={[]}
        onCompleted={vi.fn()}
        onScheduleNext={vi.fn()}
      />
    );
    // Okno nowej wizyty to jedyne z onAppointmentCreated
    const props = dialogProps.all.filter((p) => "onAppointmentCreated" in p).at(-1);
    if (!props) throw new Error("NewAppointmentDialog not rendered");
    return props;
  }

  it("slot: data, godzina i pracownik", () => {
    const date = new Date("2026-03-03T10:30:00");
    const props = renderDialogs({ date, time: "10:30", employeeId: ewa.id });

    expect(props.defaultDate).toBe(date);
    expect(props.defaultTime).toBe("10:30");
    expect(props.defaultEmployeeId).toBe(ewa.id);
  });

  it("slot tygodnia bez pracownika: pracownik pusty", () => {
    const props = renderDialogs({ date: new Date("2026-03-04T14:00:00"), time: "14:00", employeeId: undefined });

    expect(props.defaultTime).toBe("14:00");
    expect(props.defaultEmployeeId).toBeUndefined();
  });

  it("bez slotu (pasek narzędzi): bieżąca data, bez godziny i pracownika", () => {
    const props = renderDialogs(null);

    expect(props.defaultDate).toBe(CURRENT_DATE);
    expect(props.defaultTime).toBeUndefined();
    expect(props.defaultEmployeeId).toBeUndefined();
  });

  it("blokada czasu nie dostaje daty ze slotu", () => {
    renderDialogs({ date: new Date("2026-03-03T10:30:00"), time: "10:30", employeeId: ewa.id });
    const blockProps = dialogProps.all.filter((p) => "onBlockCreated" in p).at(-1);
    expect(blockProps?.defaultDate).toBe(CURRENT_DATE);
  });
});
