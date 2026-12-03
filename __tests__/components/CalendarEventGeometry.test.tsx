/**
 * H-4 - appointment tiles must match the hour grid: one scale (px per minute) for the slots,
 * the tile position and the tile height, in the day view and in the week view alike.
 * Before the fix the tile set its own minHeight at 1.5 px/min (the grid is 1.33 px/min), so a
 * 30-minute visit looked like ~55 minutes and back-to-back visits overlapped.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { CalendarEventComponent } from "@/components/calendar/calendar-event";
import {
  COMPACT_EVENT_MAX_MINUTES,
  MIN_EVENT_HEIGHT_PX,
  PX_PER_MINUTE,
  getEventGeometry,
  getSlotHeight,
  isCompactEvent,
} from "@/components/calendar/calendar-geometry";
import { TimeGrid } from "@/components/calendar/time-grid";
import { WeekTimeGrid } from "@/components/calendar/week-time-grid";
import type { CalendarEvent, Employee } from "@/types/calendar";

// Pass-through spy: the real geometry runs, and the test can see which grid called it.
vi.mock("@/components/calendar/calendar-geometry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/calendar/calendar-geometry")>();
  return { ...actual, getEventGeometry: vi.fn(actual.getEventGeometry) };
});

vi.mock("@/hooks/use-draggable", () => ({
  useDraggable: () => ({ isDragging: false, dragProps: {}, dragStartPos: null }),
}));

const DAY = new Date("2026-03-03T00:00:00"); // Tuesday
const START_HOUR = 8; // grid default in both views

const employee: Employee = {
  id: "emp-1",
  salonId: "salon-1",
  firstName: "Ewa",
  lastName: "Kowalska",
  phone: null,
  email: null,
  photoUrl: null,
  role: "employee",
  isActive: true,
  color: "#3b82f6",
  createdAt: new Date(),
  updatedAt: new Date(),
};

function at(time: string): Date {
  return new Date(`2026-03-03T${time}:00`);
}

function makeEvent(
  id: string,
  start: string,
  end: string,
  status: CalendarEvent["appointment"]["status"] = "scheduled"
): CalendarEvent {
  const startDate = at(start);
  const endDate = at(end);
  return {
    id,
    title: `Usluga ${id}`,
    start: startDate,
    end: endDate,
    employeeId: employee.id,
    employeeColor: "#3b82f6",
    appointment: {
      id: `apt-${id}`,
      salonId: "salon-1",
      clientId: "client-1",
      employeeId: employee.id,
      serviceId: "service-1",
      startTime: startDate,
      endTime: endDate,
      status,
      notes: null,
      depositAmount: null,
      depositPaid: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      client: {
        id: "client-1",
        salonId: "salon-1",
        firstName: "Anna",
        lastName: "Nowak",
        phone: null,
        email: null,
        notes: null,
        preferences: null,
        allergies: null,
        favoriteEmployeeId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
  };
}

function renderDay(events: CalendarEvent[], slotDuration?: number) {
  return render(
    <TimeGrid
      date={DAY}
      employees={[employee]}
      events={events}
      onDragStart={vi.fn()}
      onDragEnd={vi.fn()}
      onDrop={vi.fn()}
      onEventClick={vi.fn()}
      draggedEvent={null}
      {...(slotDuration ? { slotDuration } : {})}
    />
  );
}

function renderWeek(events: CalendarEvent[], slotDuration?: number) {
  return render(
    <WeekTimeGrid
      weekStart={DAY}
      employees={[employee]}
      events={events}
      onEventClick={vi.fn()}
      onDayClick={vi.fn()}
      {...(slotDuration ? { slotDuration } : {})}
    />
  );
}

function tile(container: HTMLElement, eventId: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-event-id="${eventId}"]`);
  if (!el) throw new Error(`event ${eventId} not rendered`);
  return el;
}

/** The positioned wrapper the grid renders around the tile. */
function frame(container: HTMLElement, eventId: string): HTMLElement {
  const wrapper = tile(container, eventId).parentElement;
  if (!wrapper) throw new Error(`event ${eventId} has no wrapper`);
  return wrapper;
}

function px(value: string): number {
  if (!value.endsWith("px")) throw new Error(`expected a px value, got "${value}"`);
  return Number(value.slice(0, -2));
}

describe("calendar geometry (pure)", () => {
  it("uses the grid scale of 40 px per 30 minutes", () => {
    expect(PX_PER_MINUTE).toBeCloseTo(40 / 30);
    expect(getSlotHeight(30)).toBe(40);
    expect(getSlotHeight(15)).toBe(20);
    expect(getSlotHeight(60)).toBe(80);
  });

  it.each([
    [15, 20],
    [30, 40],
    [60, 80],
    [150, 200],
  ])("a %i-minute visit is %i px tall", (minutes, expectedHeight) => {
    const start = at("10:00");
    const end = new Date(start.getTime() + minutes * 60_000);
    const { top, height } = getEventGeometry(start, end, DAY, START_HOUR);

    expect(height).toBe(expectedHeight);
    // 10:00 is two hours after the 8:00 grid start: 120 min * 4/3 px
    expect(top).toBe(160);
  });

  it.each([
    ["08:00", 0],
    ["08:15", 20],
    ["10:15", 180],
    ["19:30", 920],
  ])("a visit at %s starts %i px below the grid top", (start, expectedTop) => {
    expect(getEventGeometry(at(start), at("19:59"), DAY, START_HOUR).top).toBe(expectedTop);
  });

  it("accepts ISO strings the same as dates", () => {
    expect(
      getEventGeometry("2026-03-03T10:00:00", "2026-03-03T11:00:00", DAY, START_HOUR)
    ).toEqual(getEventGeometry(at("10:00"), at("11:00"), DAY, START_HOUR));
  });

  it("back-to-back visits touch: bottom of the first equals top of the second", () => {
    const first = getEventGeometry(at("10:00"), at("11:00"), DAY, START_HOUR);
    const second = getEventGeometry(at("11:00"), at("12:00"), DAY, START_HOUR);

    expect(first.top + first.height).toBe(second.top);
  });

  it("a 15-minute visit followed at once by another does not cover it", () => {
    const short = getEventGeometry(at("10:00"), at("10:15"), DAY, START_HOUR);
    const next = getEventGeometry(at("10:15"), at("10:45"), DAY, START_HOUR);

    expect(short.height).toBe(MIN_EVENT_HEIGHT_PX);
    expect(short.top + short.height).toBe(next.top);
  });

  it("the minimum height is never taller than a 15-minute visit", () => {
    expect(MIN_EVENT_HEIGHT_PX).toBeLessThanOrEqual(15 * PX_PER_MINUTE);
  });

  it("a visit shorter than 15 minutes is raised to the minimum height", () => {
    expect(getEventGeometry(at("10:00"), at("10:05"), DAY, START_HOUR).height).toBe(MIN_EVENT_HEIGHT_PX);
  });

  it("broken data (end before or at start) still gets a visible minimum-height tile", () => {
    expect(getEventGeometry(at("10:00"), at("10:00"), DAY, START_HOUR).height).toBe(MIN_EVENT_HEIGHT_PX);
    expect(getEventGeometry(at("10:00"), at("09:00"), DAY, START_HOUR).height).toBe(MIN_EVENT_HEIGHT_PX);
  });

  it("short visits (up to 30 minutes) use the compact tile", () => {
    expect(COMPACT_EVENT_MAX_MINUTES).toBe(30);
    expect(isCompactEvent(15)).toBe(true);
    expect(isCompactEvent(30)).toBe(true);
    expect(isCompactEvent(31)).toBe(false);
    expect(isCompactEvent(60)).toBe(false);
  });
});

describe.each([
  ["day view (TimeGrid)", renderDay],
  ["week view (WeekTimeGrid)", renderWeek],
])("%s - tile matches the grid", (_name, renderGrid) => {
  beforeEach(() => {
    vi.mocked(getEventGeometry).mockClear();
  });

  it.each([
    [15, "10:00", "10:15", 160, 20],
    [30, "10:00", "10:30", 160, 40],
    [60, "10:00", "11:00", 160, 80],
    [150, "10:00", "12:30", 160, 200],
  ])("a %i-minute visit frame: top and height on the grid scale", (_m, start, end, top, height) => {
    const event = makeEvent("ev", start, end);
    const { container } = renderGrid([event]);

    const wrapper = frame(container, event.id);
    expect(px(wrapper.style.top)).toBe(top);
    expect(px(wrapper.style.height)).toBe(height);
  });

  it("frame height follows the visit, not the slot length (15-minute slots)", () => {
    const event = makeEvent("ev", "10:00", "11:00");
    const { container } = renderGrid([event], 15);

    const wrapper = frame(container, event.id);
    expect(px(wrapper.style.top)).toBe(160);
    expect(px(wrapper.style.height)).toBe(80);
  });

  it("back-to-back visits: bottom of the first frame is the top of the second", () => {
    const first = makeEvent("first", "10:00", "11:00", "completed");
    const second = makeEvent("second", "11:00", "12:00");
    const { container } = renderGrid([first, second]);

    const a = frame(container, first.id);
    const b = frame(container, second.id);
    expect(px(a.style.top) + px(a.style.height)).toBe(px(b.style.top));
  });

  it("the tile fills its frame and clips its content, with no height of its own", () => {
    const event = makeEvent("ev", "10:00", "10:30", "completed");
    const { container } = renderGrid([event]);

    const el = tile(container, event.id);
    expect(el).toHaveClass("h-full", "top-0", "overflow-hidden");
    expect(el.style.minHeight).toBe("");
    expect(el.style.height).toBe("");
  });

  it("computes every tile through the shared getEventGeometry", () => {
    const events = [makeEvent("a", "09:00", "09:45"), makeEvent("b", "13:00", "14:30")];
    renderGrid(events);

    const calledFor = vi.mocked(getEventGeometry).mock.calls.map(([start]) => new Date(start).getTime());
    for (const event of events) {
      expect(calledFor).toContain(new Date(event.start).getTime());
    }
  });
});

describe("day and week view agree", () => {
  it("the same visits get the same top and height in both views", () => {
    const events = [
      makeEvent("a", "08:30", "08:45"),
      makeEvent("b", "10:00", "11:00"),
      makeEvent("c", "11:00", "13:30"),
    ];
    const day = renderDay(events);
    const dayBoxes = events.map((e) => {
      const f = frame(day.container, e.id);
      return [f.style.top, f.style.height];
    });
    day.unmount();

    const week = renderWeek(events);
    const weekBoxes = events.map((e) => {
      const f = frame(week.container, e.id);
      return [f.style.top, f.style.height];
    });

    expect(weekBoxes).toEqual(dayBoxes);
  });
});

describe("CalendarEventComponent - compact tile", () => {
  function renderTile(event: CalendarEvent) {
    return render(
      <CalendarEventComponent event={event} onDragStart={vi.fn()} onDragEnd={vi.fn()} onClick={vi.fn()} />
    );
  }

  it.each([
    ["15", "10:15"],
    ["30", "10:30"],
  ])("a %s-minute visit shows one line: start time and client", (_m, end) => {
    const event = makeEvent("short", "10:00", end, "completed");
    const { container } = renderTile(event);

    const el = tile(container, event.id);
    expect(el).toHaveAttribute("data-compact", "true");
    expect(screen.getByText("10:00 Anna Nowak")).toBeInTheDocument();
    // The extra rows would be clipped anyway; the status stays in the colour and the label
    expect(screen.queryByText("Zakończona")).not.toBeInTheDocument();
    expect(screen.queryByText(`10:00 - ${end}`)).not.toBeInTheDocument();
    expect(el.getAttribute("aria-label")).toContain("Zakończona");
    expect(el.getAttribute("aria-label")).toContain(event.title);
    expect(el).toHaveAttribute("title", el.getAttribute("aria-label"));
  });

  it("a compact visit without a client shows the start time and the service", () => {
    const event = makeEvent("noclient", "10:00", "10:15");
    event.appointment.client = null;
    renderTile(event);

    expect(screen.getByText(`10:00 ${event.title}`)).toBeInTheDocument();
  });

  it("a cancelled compact visit is struck through", () => {
    const event = makeEvent("cx", "10:00", "10:30", "cancelled");
    renderTile(event);

    expect(screen.getByText("10:00 Anna Nowak")).toHaveClass("line-through");
  });

  it("a 60-minute visit keeps the full layout", () => {
    const event = makeEvent("long", "10:00", "11:00", "completed");
    const { container } = renderTile(event);

    const el = tile(container, event.id);
    expect(el).not.toHaveAttribute("data-compact");
    expect(el).not.toHaveAttribute("title");
    expect(screen.getByText(event.title)).toBeInTheDocument();
    expect(screen.getByText("10:00 - 11:00")).toBeInTheDocument();
    expect(screen.getByText("Anna Nowak")).toBeInTheDocument();
    expect(screen.getByText("Zakończona")).toBeInTheDocument();
  });
});
