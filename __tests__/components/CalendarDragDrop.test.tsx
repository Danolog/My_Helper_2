/**
 * Przenoszenie wizyty przeciągnięciem (mysz, HTML5 drag and drop) w kalendarzu panelu.
 *
 * Siatka (CalendarGrid) dostaje stan strony z prawdziwego useCalendarNavigation, więc test
 * sprawdza całą drogę: przeciągnięcie karty → upuszczenie → okno potwierdzenia
 * (rescheduleDialogOpen + pendingReschedule z pracownikiem i godziną). Zapis przez API
 * po potwierdzeniu jest w use-calendar-data i tu nie jest powtarzany.
 *
 * happy-dom nie liczy układu: getBoundingClientRect zwraca 0, więc kolumna zaczyna się
 * na clientY = 0, a slot n (30 min, 40 px) leży na clientY 40·n … 40·n + 39 od 8:00.
 * fireEvent.dragOver/drop w happy-dom gubi clientY (zwykły Event), więc upuszczenie
 * z pozycją kursora idzie jako MouseEvent z dołożonym dataTransfer.
 */
import { useEffect } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CalendarGrid } from "@/app/dashboard/calendar/_components/calendar-grid";
import { useCalendarNavigation } from "@/app/dashboard/calendar/_hooks/use-calendar-navigation";
import { CalendarEventComponent } from "@/components/calendar/calendar-event";
import { MD_UP_QUERY } from "@/hooks/use-media-query";
import type { CalendarEvent, CalendarView, Employee, TimeBlock, WorkSchedule } from "@/types/calendar";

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
const BEFORE_DAY = new Date("2026-03-03T07:00:00");
const SLOT_PX = 40; // 30 min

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
  employeeId: string,
  start: string,
  end: string,
  status: CalendarEvent["appointment"]["status"] = "scheduled"
): CalendarEvent {
  const s = new Date(start);
  const e = new Date(end);
  return {
    id,
    title: `Wizyta ${id}`,
    start: s,
    end: e,
    employeeId,
    employeeColor: "#3b82f6",
    appointment: {
      id: `apt-${id}`,
      salonId: "salon-1",
      clientId: "client-1",
      employeeId,
      serviceId: "service-1",
      startTime: s,
      endTime: e,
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

// Ewa pracuje pon–pt 9:00–17:00; Marta nie ma grafiku (bez ograniczeń).
const ewaSchedule: WorkSchedule[] = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  id: `ws-${dayOfWeek}`,
  employeeId: ewa.id,
  dayOfWeek,
  startTime: "09:00",
  endTime: "17:00",
  createdAt: new Date(),
}));

const ewaVisit = makeEvent("ewa-10", ewa.id, "2026-03-03T10:00:00", "2026-03-03T11:00:00");
const martaVisit = makeEvent("marta-12", marta.id, "2026-03-03T12:00:00", "2026-03-03T13:00:00");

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

type Nav = ReturnType<typeof useCalendarNavigation>;
// Latest page state after each render (set in an effect, read by the assertions)
const page: { nav: Nav | null } = { nav: null };
function nav(): Nav {
  if (!page.nav) throw new Error("calendar page not rendered");
  return page.nav;
}

interface PageOptions {
  view: CalendarView;
  events?: CalendarEvent[];
  timeBlocks?: TimeBlock[];
  readOnly?: boolean;
}

/** Siatka ze stanem strony z useCalendarNavigation, podpięta jak w page.tsx. */
function CalendarPage({ view, events = [ewaVisit, martaVisit], timeBlocks = [], readOnly = false }: PageOptions) {
  const state = useCalendarNavigation();
  useEffect(() => {
    page.nav = state;
  });
  return (
    <CalendarGrid
      currentDate={DAY}
      currentView={view}
      loading={false}
      colorMode="status"
      employees={[ewa, marta]}
      filteredEmployees={[ewa, marta]}
      filteredEvents={events}
      filteredTimeBlocks={timeBlocks}
      workSchedules={ewaSchedule}
      draggedEvent={state.draggedEvent}
      dateDisplay="wtorek, 3 marca 2026"
      onDragStart={state.handleDragStart}
      onDragEnd={state.handleDragEnd}
      onDrop={state.handleDrop}
      onEventClick={state.handleEventClick}
      onEventCancel={state.handleEventCancel}
      onEventComplete={state.handleEventComplete}
      onDayClick={vi.fn()}
      onSlotClick={state.handleSlotClick}
      mobileEmployeeId={state.mobileEmployeeId}
      onMobileEmployeeChange={state.setMobileEmployeeId}
      readOnly={readOnly}
    />
  );
}

function card(container: HTMLElement, eventId: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-event-id="${eventId}"]`);
  if (!el) throw new Error(`event ${eventId} not rendered`);
  return el;
}

function daySlot(container: HTMLElement, employeeId: string, time: string): HTMLElement {
  const iso = new Date(time).toISOString();
  const el = container.querySelector<HTMLElement>(`[data-employee-id="${employeeId}"][data-time="${iso}"]`);
  if (!el) throw new Error(`slot ${employeeId} ${time} not rendered`);
  return el;
}

function weekSlot(container: HTMLElement, time: string): HTMLElement {
  const iso = new Date(time).toISOString();
  const el = container.querySelector<HTMLElement>(`[data-time="${iso}"]`);
  if (!el) throw new Error(`week slot ${time} not rendered`);
  return el;
}

function dataTransfer() {
  return { setData: vi.fn(), getData: vi.fn(), effectAllowed: "", dropEffect: "" };
}

/** dragover/drop z pozycją kursora (MouseEvent niesie clientY, dataTransfer dołożony). */
function pointerDragEvent(type: "dragover" | "drop", clientY: number, dt: ReturnType<typeof dataTransfer>) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
  Object.defineProperty(event, "dataTransfer", { value: dt });
  return event;
}

interface Pointer {
  /** Wysokość kursora przy upuszczeniu (bez niej cel to element pod kursorem). */
  clientY?: number;
  /** Chwyt karty: wysokość kursora przy dragstart i górna krawędź karty (happy-dom nie liczy układu). */
  grab?: { clientY: number; cardTop: number };
}

/** Pełne przeciągnięcie myszą: start na karcie, nad celem, upuszczenie, koniec. */
function dragAndDrop(source: HTMLElement, target: HTMLElement, pointer: Pointer = {}) {
  const dt = dataTransfer();
  const { clientY, grab } = pointer;
  if (grab) {
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(new DOMRect(0, grab.cardTop, 100, 2 * SLOT_PX));
    const start = new MouseEvent("dragstart", { bubbles: true, cancelable: true, clientY: grab.clientY });
    Object.defineProperty(start, "dataTransfer", { value: dt });
    fireEvent(source, start);
  } else {
    fireEvent.dragStart(source, { dataTransfer: dt });
  }
  const over =
    clientY === undefined
      ? fireEvent.dragOver(target, { dataTransfer: dt })
      : fireEvent(target, pointerDragEvent("dragover", clientY, dt));
  if (clientY === undefined) fireEvent.drop(target, { dataTransfer: dt });
  else fireEvent(target, pointerDragEvent("drop", clientY, dt));
  fireEvent.dragEnd(source, { dataTransfer: dt });
  // fireEvent zwraca false, gdy handler wywołał preventDefault (cel przyjmuje upuszczenie)
  return { dropAllowed: over === false };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BEFORE_DAY);
  mockViewport(false);
  page.nav = null;
});

afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = originalMatchMedia;
});

describe("Widok dnia — przeciągnięcie myszą", () => {
  it("upuszczenie na wolny slot innego pracownika otwiera okno z tym pracownikiem i godziną", () => {
    const { container } = render(<CalendarPage view="day" />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), daySlot(container, marta.id, "2026-03-03T14:00:00"));

    expect(dropAllowed).toBe(true);
    expect(nav().rescheduleDialogOpen).toBe(true);
    expect(nav().pendingReschedule?.event.id).toBe(ewaVisit.id);
    expect(nav().pendingReschedule?.newEmployeeId).toBe(marta.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T14:00:00"));
  });

  it("upuszczenie na samą przeciąganą kartę (przesunięcie o 30 min) przyjmuje slot pod kursorem", () => {
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, ewaVisit.id);

    // 10:30 = slot 5 od 8:00
    const { dropAllowed } = dragAndDrop(source, source, { clientY: 5 * SLOT_PX + 10 });

    expect(dropAllowed).toBe(true);
    expect(nav().rescheduleDialogOpen).toBe(true);
    expect(nav().pendingReschedule?.newEmployeeId).toBe(ewa.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T10:30:00"));
  });

  it("upuszczenie na kartę innej wizyty przyjmuje slot pod kursorem w kolumnie tej karty", () => {
    const { container } = render(<CalendarPage view="day" />);

    // 12:30 = slot 9 w kolumnie Marty (kolizję odrzuca API, okno pokazuje wybór)
    dragAndDrop(card(container, ewaVisit.id), card(container, martaVisit.id), { clientY: 9 * SLOT_PX + 5 });

    expect(nav().rescheduleDialogOpen).toBe(true);
    expect(nav().pendingReschedule?.newEmployeeId).toBe(marta.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T12:30:00"));
  });

  it("slot poza godzinami pracy nie przyjmuje upuszczenia", () => {
    const { container } = render(<CalendarPage view="day" />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), daySlot(container, ewa.id, "2026-03-03T18:00:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
    expect(nav().pendingReschedule).toBeNull();
    expect(nav().draggedEvent).toBeNull();
  });

  it("slot z blokadą czasu nie przyjmuje upuszczenia", () => {
    const block: TimeBlock = {
      id: "tb-1",
      employeeId: marta.id,
      startTime: new Date("2026-03-03T15:00:00"),
      endTime: new Date("2026-03-03T16:00:00"),
      blockType: "break",
      reason: null,
      createdAt: new Date(),
    };
    const { container } = render(<CalendarPage view="day" timeBlocks={[block]} />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), daySlot(container, marta.id, "2026-03-03T15:00:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
  });

  it("upuszczenie w tym samym terminie i u tego samego pracownika nie otwiera okna", () => {
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, ewaVisit.id);

    dragAndDrop(source, source, { clientY: 4 * SLOT_PX + 10 }); // 10:00 — bez zmiany

    expect(nav().rescheduleDialogOpen).toBe(false);
    expect(nav().pendingReschedule).toBeNull();
    expect(nav().draggedEvent).toBeNull();
  });

  it("upuszczenie bez przeciąganej wizyty (np. plik z pulpitu) jest ignorowane", () => {
    const { container } = render(<CalendarPage view="day" />);
    const target = daySlot(container, marta.id, "2026-03-03T14:00:00");

    const allowed = fireEvent.dragOver(target, { dataTransfer: dataTransfer() });
    fireEvent.drop(target, { dataTransfer: dataTransfer() });

    expect(allowed).toBe(true); // brak preventDefault: przeglądarka nie pokaże „przenieś”
    expect(nav().rescheduleDialogOpen).toBe(false);
  });

  it("wizyta zakończona nie jest przeciągalna", () => {
    const done = makeEvent("done-9", ewa.id, "2026-03-03T09:00:00", "2026-03-03T09:30:00", "completed");
    const { container } = render(<CalendarPage view="day" events={[done]} />);

    expect(card(container, done.id)).not.toHaveAttribute("draggable");
  });
});

describe("Widok tygodnia — przeciągnięcie myszą", () => {
  it("karta wizyty jest przeciągalna i upuszczenie na slot innego dnia otwiera okno z pracownikiem wizyty", () => {
    const { container } = render(<CalendarPage view="week" />);
    const source = card(container, ewaVisit.id);

    expect(source).toHaveAttribute("draggable", "true");
    const { dropAllowed } = dragAndDrop(source, weekSlot(container, "2026-03-05T14:00:00"));

    expect(dropAllowed).toBe(true);
    expect(nav().rescheduleDialogOpen).toBe(true);
    expect(nav().pendingReschedule?.event.id).toBe(ewaVisit.id);
    expect(nav().pendingReschedule?.newEmployeeId).toBe(ewa.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-05T14:00:00"));
  });

  it("upuszczenie na kartę w kolumnie dnia przyjmuje slot pod kursorem", () => {
    const { container } = render(<CalendarPage view="week" />);

    // Karta Marty we wtorek; 12:30 = slot 9
    dragAndDrop(card(container, ewaVisit.id), card(container, martaVisit.id), { clientY: 9 * SLOT_PX + 5 });

    expect(nav().rescheduleDialogOpen).toBe(true);
    expect(nav().pendingReschedule?.newEmployeeId).toBe(ewa.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T12:30:00"));
  });

  it("dzień wolny pracownika wizyty nie przyjmuje upuszczenia", () => {
    const { container } = render(<CalendarPage view="week" />);

    // Niedziela 8.03 — Ewa nie ma grafiku na ten dzień
    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), weekSlot(container, "2026-03-08T10:00:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
  });

  it("godzina poza grafikiem pracownika wizyty nie przyjmuje upuszczenia", () => {
    const { container } = render(<CalendarPage view="week" />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), weekSlot(container, "2026-03-04T18:00:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
  });
});

describe("Miejsce chwytu karty — termin z przesunięcia, nie z pozycji kursora", () => {
  // Karta 10:00–11:00 zaczyna się w slocie 4 (160 px); chwyt w jej drugim slocie (dolna połowa)
  const grabSecondSlot = { clientY: 5 * SLOT_PX + 10, cardTop: 4 * SLOT_PX };

  it("widok dnia: chwyt w dolnej połowie i puszczenie bez ruchu nie otwiera okna", () => {
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, ewaVisit.id);

    const { dropAllowed } = dragAndDrop(source, source, { clientY: grabSecondSlot.clientY, grab: grabSecondSlot });

    expect(dropAllowed).toBe(true);
    expect(nav().rescheduleDialogOpen).toBe(false);
    expect(nav().pendingReschedule).toBeNull();
    expect(nav().draggedEvent).toBeNull();
  });

  it("widok dnia: chwyt w dolnej połowie, kursor o 1 slot niżej — wizyta o 30 min później", () => {
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, ewaVisit.id);

    dragAndDrop(source, source, { clientY: grabSecondSlot.clientY + SLOT_PX, grab: grabSecondSlot });

    expect(nav().rescheduleDialogOpen).toBe(true);
    expect(nav().pendingReschedule?.newEmployeeId).toBe(ewa.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T10:30:00"));
  });

  it("widok dnia: upuszczenie na element slotu też odejmuje miejsce chwytu", () => {
    const { container } = render(<CalendarPage view="day" />);

    // Kursor na slocie 14:00 Marty, chwyt o slot niżej niż górna krawędź karty → start 13:30
    dragAndDrop(card(container, ewaVisit.id), daySlot(container, marta.id, "2026-03-03T14:00:00"), { grab: grabSecondSlot });

    expect(nav().pendingReschedule?.newEmployeeId).toBe(marta.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T13:30:00"));
  });

  it("widok tygodnia: chwyt w dolnej połowie i puszczenie bez ruchu nie otwiera okna", () => {
    const { container } = render(<CalendarPage view="week" />);
    const source = card(container, ewaVisit.id);

    dragAndDrop(source, source, { clientY: grabSecondSlot.clientY, grab: grabSecondSlot });

    expect(nav().rescheduleDialogOpen).toBe(false);
    expect(nav().draggedEvent).toBeNull();
  });

  it("widok tygodnia: chwyt w dolnej połowie, upuszczenie na slot czwartku 14:00 — start 13:30", () => {
    const { container } = render(<CalendarPage view="week" />);

    dragAndDrop(card(container, ewaVisit.id), weekSlot(container, "2026-03-05T14:00:00"), { grab: grabSecondSlot });

    expect(nav().pendingReschedule?.newEmployeeId).toBe(ewa.id);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-05T13:30:00"));
  });
});

describe("Odmowa upuszczenia — cała wizyta w grafiku, bez blokad, nie w przeszłości", () => {
  const martaBlock = (start: string, end: string, employeeId = marta.id): TimeBlock => ({
    id: `tb-${employeeId}-${start}`,
    employeeId,
    startTime: new Date(start),
    endTime: new Date(end),
    blockType: "break",
    reason: null,
    createdAt: new Date(),
  });

  it("widok dnia: wizyta 60 min na ostatni slot przed końcem grafiku (16:30) — odmowa; 16:00 przyjęte", () => {
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, ewaVisit.id);

    expect(dragAndDrop(source, daySlot(container, ewa.id, "2026-03-03T16:30:00")).dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);

    expect(dragAndDrop(source, daySlot(container, ewa.id, "2026-03-03T16:00:00")).dropAllowed).toBe(true);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T16:00:00"));
  });

  it("widok dnia: blokada na drugiej połowie wizyty — odmowa, choć slot startu jest wolny", () => {
    const block = martaBlock("2026-03-03T14:30:00", "2026-03-03T15:00:00");
    const { container } = render(<CalendarPage view="day" timeBlocks={[block]} />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), daySlot(container, marta.id, "2026-03-03T14:00:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
  });

  it("widok dnia: nowy start w przeszłości — odmowa", () => {
    vi.setSystemTime(new Date("2026-03-03T12:10:00"));
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, martaVisit.id);

    expect(dragAndDrop(source, daySlot(container, marta.id, "2026-03-03T12:00:00")).dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);

    expect(dragAndDrop(source, daySlot(container, marta.id, "2026-03-03T12:30:00")).dropAllowed).toBe(true);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-03T12:30:00"));
  });

  it("widok tygodnia: blokada czasu pracownika wizyty — odmowa, także na drugiej połowie wizyty", () => {
    const block = martaBlock("2026-03-05T14:00:00", "2026-03-05T15:00:00", ewa.id);
    const { container } = render(<CalendarPage view="week" timeBlocks={[block]} />);
    const source = card(container, ewaVisit.id);

    expect(dragAndDrop(source, weekSlot(container, "2026-03-05T14:00:00")).dropAllowed).toBe(false);
    expect(dragAndDrop(source, weekSlot(container, "2026-03-05T13:30:00")).dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);

    // Tuż przed blokadą: 13:00–14:00 mieści się
    expect(dragAndDrop(source, weekSlot(container, "2026-03-05T13:00:00")).dropAllowed).toBe(true);
    expect(nav().pendingReschedule?.newStartTime).toEqual(new Date("2026-03-05T13:00:00"));
  });

  it("widok tygodnia: blokada innego pracownika nie odmawia", () => {
    const block = martaBlock("2026-03-05T14:00:00", "2026-03-05T15:00:00", marta.id);
    const { container } = render(<CalendarPage view="week" timeBlocks={[block]} />);

    expect(dragAndDrop(card(container, ewaVisit.id), weekSlot(container, "2026-03-05T14:00:00")).dropAllowed).toBe(true);
  });

  it("widok tygodnia: wizyta wychodząca poza grafik (16:30 + 60 min) — odmowa", () => {
    const { container } = render(<CalendarPage view="week" />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), weekSlot(container, "2026-03-04T16:30:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
  });

  it("widok tygodnia: dzień w przeszłości (poniedziałek) — odmowa", () => {
    const { container } = render(<CalendarPage view="week" />);

    const { dropAllowed } = dragAndDrop(card(container, ewaVisit.id), weekSlot(container, "2026-03-02T10:00:00"));

    expect(dropAllowed).toBe(false);
    expect(nav().rescheduleDialogOpen).toBe(false);
  });
});

describe("Dotyk — bez udawanego przeciągania", () => {
  it("dotknięcie karty nie zaczyna przeciągania i nie wyłącza szybkiego dodawania", () => {
    const { container } = render(<CalendarPage view="day" />);
    const source = card(container, ewaVisit.id);

    // touchcancel (przeglądarka przejmuje gest przewijania) — bez touchend
    act(() => {
      fireEvent.touchStart(source, { touches: [{ clientX: 10, clientY: 10 }] });
      fireEvent.touchCancel(source);
    });

    expect(nav().draggedEvent).toBeNull();
    expect(source.className).not.toMatch(/opacity-50/);
    expect(daySlot(container, marta.id, "2026-03-03T14:00:00")).toHaveAttribute("data-quick-add", "true");
  });
});

describe("Panel tylko do odczytu (D2) — przeciąganie wyłączone", () => {
  it.each(["day", "week"] as const)("widok %s: karta nie jest przeciągalna, upuszczenie nie otwiera okna", (view) => {
    const { container } = render(<CalendarPage view={view} readOnly />);
    const source = card(container, ewaVisit.id);
    expect(source).not.toHaveAttribute("draggable", "true");
    expect(source.className).not.toMatch(/cursor-grab/);

    const target =
      view === "day"
        ? daySlot(container, marta.id, "2026-03-03T14:00:00")
        : weekSlot(container, "2026-03-03T14:00:00");
    const { dropAllowed } = dragAndDrop(source, target);

    expect(dropAllowed).toBe(false);
    expect(nav().draggedEvent).toBeNull();
    expect(nav().rescheduleDialogOpen).toBe(false);
    expect(nav().pendingReschedule).toBeNull();
  });

  it("kliknięcie karty nadal otwiera szczegóły wizyty", () => {
    const onClick = vi.fn();
    const noop = vi.fn();
    render(
      <CalendarEventComponent event={ewaVisit} onDragStart={noop} onDragEnd={noop} onClick={onClick} dragDisabled />
    );
    const el = screen.getByRole("button", { name: /Wizyta ewa-10/ });
    expect(el).not.toHaveAttribute("draggable", "true");
    fireEvent.click(el);
    expect(onClick).toHaveBeenCalledWith(ewaVisit);
  });

  it("bez trybu tylko do odczytu karta zaplanowanej wizyty jest przeciągalna", () => {
    const { container } = render(<CalendarPage view="day" />);
    expect(card(container, ewaVisit.id)).toHaveAttribute("draggable", "true");
  });
});

describe("Karta po przeniesieniu", () => {
  it("pokazuje nową godzinę, gdy wizyta wraca z nowym terminem (to samo id)", () => {
    const noop = vi.fn();
    const { rerender } = render(
      <CalendarEventComponent event={ewaVisit} onDragStart={noop} onDragEnd={noop} onClick={noop} />
    );
    expect(screen.getByText("10:00 - 11:00")).toBeInTheDocument();

    const moved = makeEvent(ewaVisit.id, ewa.id, "2026-03-03T14:00:00", "2026-03-03T15:00:00");
    rerender(<CalendarEventComponent event={moved} onDragStart={noop} onDragEnd={noop} onClick={noop} />);

    expect(screen.getByText("14:00 - 15:00")).toBeInTheDocument();
  });
});
