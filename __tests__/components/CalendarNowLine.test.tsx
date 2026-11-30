/**
 * Calendar "now" line (plan 3.5): position, visibility and the ticking clock behind it.
 */
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getNowLineTop,
  NOW_TICK_MS,
  useCurrentTime,
  useToday,
} from "@/components/calendar/now-indicator";
import { TimeGrid } from "@/components/calendar/time-grid";
import { WeekTimeGrid } from "@/components/calendar/week-time-grid";
import type { CalendarEvent, Employee } from "@/types/calendar";

vi.mock("@/hooks/use-draggable", () => ({
  useDraggable: () => ({ isDragging: false, dragProps: {}, dragStartPos: null }),
}));

// Not memoised on purpose: every render of the grid body renders this stub again, so its
// counter measures grid re-renders. It also records the drag handlers it receives.
const eventStub = vi.hoisted(() => ({ renders: 0, dragStartHandlers: [] as unknown[] }));
vi.mock("@/components/calendar/calendar-event", () => ({
  CalendarEventComponent: (props: { event: { id: string }; onDragStart: unknown }) => {
    eventStub.renders += 1;
    eventStub.dragStartHandlers.push(props.onDragStart);
    return <div data-testid="event-stub">{props.event.id}</div>;
  },
}));

// Grid defaults: 08:00-20:00, 30-minute slots, 40 px per slot
const GRID = { startHour: 8, endHour: 20, slotDuration: 30, slotHeight: 40 };
const DAY = new Date("2026-03-03T00:00:00"); // Tuesday
const at = (time: string) => new Date(`2026-03-03T${time}`);

function makeEmployee(id: string): Employee {
  return {
    id,
    salonId: "salon-1",
    firstName: "Ewa",
    lastName: id,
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

const employees = [makeEmployee("emp-1"), makeEmployee("emp-2")];

function makeEvent(id: string, employeeId: string): CalendarEvent {
  const start = at("09:00:00");
  const end = at("10:00:00");
  return {
    id,
    title: id,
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

// Stable handler references, so a re-render with "the same props" really has the same props
const handlers = {
  onDragStart: vi.fn(),
  onDragEnd: vi.fn(),
  onDrop: vi.fn(),
  onEventClick: vi.fn(),
  onDayClick: vi.fn(),
};

function dayGrid(date: Date = DAY, gridEmployees: Employee[] = employees, events: CalendarEvent[] = []) {
  return (
    <TimeGrid
      date={date}
      employees={gridEmployees}
      events={events}
      onDragStart={handlers.onDragStart}
      onDragEnd={handlers.onDragEnd}
      onDrop={handlers.onDrop}
      onEventClick={handlers.onEventClick}
      draggedEvent={null}
    />
  );
}

function weekGrid(weekStart: Date = DAY, gridEmployees: Employee[] = employees, events: CalendarEvent[] = []) {
  return (
    <WeekTimeGrid
      weekStart={weekStart}
      employees={gridEmployees}
      events={events}
      onEventClick={handlers.onEventClick}
      onDayClick={handlers.onDayClick}
    />
  );
}

const renderDay = (date: Date = DAY) => render(dayGrid(date));
const renderWeek = (weekStart: Date = DAY) => render(weekGrid(weekStart));

const nowLines = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('[data-testid="now-line"]'));

describe("getNowLineTop", () => {
  it("maps the time of day to px from the grid start", () => {
    expect(getNowLineTop({ now: at("10:30:00"), day: DAY, ...GRID })).toBe(200);
    expect(getNowLineTop({ now: at("08:15:00"), day: DAY, ...GRID })).toBe(20);
  });

  it("puts the line at 0 px exactly at the first hour", () => {
    expect(getNowLineTop({ now: at("08:00:00"), day: DAY, ...GRID })).toBe(0);
  });

  it("respects a different slot length and height", () => {
    expect(
      getNowLineTop({ now: at("10:30:00"), day: DAY, ...GRID, slotDuration: 60, slotHeight: 80 })
    ).toBe(200);
  });

  it("ignores seconds (minute precision, like the grid)", () => {
    expect(getNowLineTop({ now: at("10:30:59"), day: DAY, ...GRID })).toBe(200);
  });

  it.each([
    ["before the first hour", "07:59:00"],
    ["at the closing hour", "20:00:00"],
    ["late evening", "23:30:00"],
    ["just after midnight", "00:01:00"],
  ])("hides the line %s", (_label, time) => {
    expect(getNowLineTop({ now: at(time), day: DAY, ...GRID })).toBeNull();
  });

  it.each([
    ["the day before", new Date("2026-03-02T00:00:00")],
    ["the day after", new Date("2026-03-04T00:00:00")],
    ["the same weekday a week later", new Date("2026-03-10T00:00:00")],
  ])("hides the line on %s", (_label, day) => {
    expect(getNowLineTop({ now: at("10:30:00"), day, ...GRID })).toBeNull();
  });

  it("treats any time of the shown day as the same day", () => {
    expect(getNowLineTop({ now: at("10:30:00"), day: at("23:59:59"), ...GRID })).toBe(200);
  });
});

describe("useCurrentTime", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: at("10:30:00") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts at the current time and moves every minute", () => {
    const { result } = renderHook(() => useCurrentTime());
    expect(result.current.getTime()).toBe(at("10:30:00").getTime());

    act(() => {
      vi.advanceTimersByTime(NOW_TICK_MS - 1);
    });
    expect(result.current.getTime()).toBe(at("10:30:00").getTime());

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.getTime()).toBe(at("10:31:00").getTime());
  });

  it("ticks on the full minute, not a minute after mount (L1)", () => {
    vi.setSystemTime(at("10:30:45"));
    const { result } = renderHook(() => useCurrentTime());

    act(() => {
      vi.advanceTimersByTime(15_000 - 1);
    });
    expect(result.current.getMinutes()).toBe(30);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.getTime()).toBe(at("10:31:00").getTime());

    // Following ticks stay on the minute boundary
    act(() => {
      vi.advanceTimersByTime(NOW_TICK_MS);
    });
    expect(result.current.getTime()).toBe(at("10:32:00").getTime());
  });

  it("catches up at once when the tab becomes visible again", () => {
    const { result } = renderHook(() => useCurrentTime());

    // Simulate a sleeping laptop: the wall clock moves on, no timer fires
    vi.setSystemTime(at("13:05:20"));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(result.current.getTime()).toBe(at("13:05:20").getTime());
    // Still a single pending timer, re-armed for the next full minute
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(40_000);
    });
    expect(result.current.getTime()).toBe(at("13:06:00").getTime());
  });

  it("clears its timer and listener on unmount", () => {
    const removeSpy = vi.spyOn(document, "removeEventListener");
    const { unmount } = renderHook(() => useCurrentTime());
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(vi.getTimerCount()).toBe(0);
    expect(removeSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    removeSpy.mockRestore();
  });
});

describe("useToday", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the same date all day and switches at midnight", () => {
    vi.useFakeTimers({ now: at("23:58:00") });
    const { result } = renderHook(() => useToday());
    const first = result.current;

    act(() => {
      vi.advanceTimersByTime(NOW_TICK_MS);
    });
    expect(result.current).toBe(first);

    act(() => {
      vi.advanceTimersByTime(NOW_TICK_MS);
    });
    expect(result.current.getDate()).toBe(4);
  });
});

describe("now line in the grids", () => {
  const scrollIntoView = vi.fn();
  const windowScrollTo = vi.fn();
  const originalScrollIntoView = Element.prototype.scrollIntoView;
  const originalWindowScrollTo = window.scrollTo;
  let scrollTopSet: ReturnType<typeof vi.spyOn>;

  /** Elements whose scrollTop was set, with the value, in call order. */
  const scrolls = () =>
    scrollTopSet.mock.calls.map((call: unknown[], i: number) => ({
      element: scrollTopSet.mock.contexts[i] as HTMLElement,
      top: call[0] as number,
    }));

  beforeEach(() => {
    scrollIntoView.mockClear();
    windowScrollTo.mockClear();
    eventStub.renders = 0;
    eventStub.dragStartHandlers = [];
    Element.prototype.scrollIntoView = scrollIntoView;
    window.scrollTo = windowScrollTo as typeof window.scrollTo;
    scrollTopSet = vi.spyOn(Element.prototype, "scrollTop", "set");
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = originalScrollIntoView;
    window.scrollTo = originalWindowScrollTo;
    scrollTopSet.mockRestore();
    vi.useRealTimers();
  });

  describe("day view (TimeGrid)", () => {
    it("draws one line across the employee columns at the current time", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderDay();

      const lines = nowLines(container);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.style.top).toBe("200px");
      // Starts after the time-label column (w-20) and spans every employee column
      expect(lines[0]!.className).toMatch(/\bleft-20\b/);
      expect(lines[0]!.className).toMatch(/\bright-0\b/);
    });

    it("uses the existing primary token, not a new colour", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderDay();

      expect(nowLines(container)[0]!.className).toMatch(/\bbg-primary\b/);
      expect(nowLines(container)[0]!.className).toMatch(/\bpointer-events-none\b/);
    });

    it("moves the line as time passes", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderDay();

      act(() => {
        vi.advanceTimersByTime(30 * NOW_TICK_MS);
      });

      expect(nowLines(container)[0]!.style.top).toBe("240px");
    });

    it("removes the line when the clock passes the last hour", () => {
      vi.useFakeTimers({ now: at("19:59:00") });
      const { container } = renderDay();
      expect(nowLines(container)).toHaveLength(1);

      act(() => {
        vi.advanceTimersByTime(NOW_TICK_MS);
      });

      expect(nowLines(container)).toHaveLength(0);
    });

    it("draws no line outside the grid hours", () => {
      vi.useFakeTimers({ now: at("07:00:00") });
      const { container } = renderDay();
      expect(nowLines(container)).toHaveLength(0);
    });

    it("draws no line on a day other than today", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderDay(new Date("2026-03-04T00:00:00"));
      expect(nowLines(container)).toHaveLength(0);
      expect(scrolls()).toHaveLength(0);
    });

    it("scrolls its own container to the line once on open, not on every tick", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      renderDay();

      // jsdom has no layout: header offset and container height are 0, so the target is the line
      expect(scrolls()).toHaveLength(1);
      expect(scrolls()[0]!.element.getAttribute("role")).toBe("grid");
      expect(scrolls()[0]!.top).toBe(200);

      act(() => {
        vi.advanceTimersByTime(5 * NOW_TICK_MS);
      });

      expect(scrolls()).toHaveLength(1);
    });

    it("never scrolls the page (M2c)", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      renderDay();

      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(windowScrollTo).not.toHaveBeenCalled();
      for (const { element } of scrolls()) {
        expect(element).not.toBe(document.documentElement);
        expect(element).not.toBe(document.body);
      }
    });

    it("does not jump when the line appears at 08:00 mid-use (M2a)", () => {
      vi.useFakeTimers({ now: at("07:50:00") });
      const { container } = renderDay();
      expect(nowLines(container)).toHaveLength(0);

      act(() => {
        vi.advanceTimersByTime(10 * NOW_TICK_MS);
      });

      expect(nowLines(container)).toHaveLength(1);
      expect(scrolls()).toHaveLength(0);
    });

    it("does not scroll again when the employee filter changes (M2b)", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { rerender } = render(dayGrid(DAY, employees));
      expect(scrolls()).toHaveLength(1);

      rerender(dayGrid(new Date(DAY), [employees[1]!]));
      rerender(dayGrid(new Date(DAY), employees));

      expect(scrolls()).toHaveLength(1);
    });

    it("scrolls again when the user comes back to today from another day", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { rerender } = render(dayGrid(DAY));
      rerender(dayGrid(new Date("2026-03-04T00:00:00")));
      expect(scrolls()).toHaveLength(1);

      rerender(dayGrid(DAY));

      expect(scrolls()).toHaveLength(2);
    });

    it("moves only the line on a tick, without re-rendering the grid (M1)", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = render(dayGrid(DAY, employees, [makeEvent("ev-1", "emp-1")]));
      const rendersAfterMount = eventStub.renders;
      expect(rendersAfterMount).toBeGreaterThan(0);

      act(() => {
        vi.advanceTimersByTime(30 * NOW_TICK_MS);
      });

      expect(nowLines(container)[0]!.style.top).toBe("240px");
      expect(eventStub.renders).toBe(rendersAfterMount);
    });

    it("stops its clock when unmounted", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { unmount } = renderDay();
      // The minute clock of the line plus the grid's midnight timer (useToday, past slots)
      expect(vi.getTimerCount()).toBe(2);

      unmount();

      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("week view (WeekTimeGrid)", () => {
    it("draws the line only in today's column", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderWeek();

      const lines = nowLines(container);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.style.top).toBe("200px");
      // Columns are Mon..Sun; 2026-03-03 is a Tuesday
      const dayColumns = Array.from(lines[0]!.parentElement!.parentElement!.children).slice(1);
      expect(dayColumns.indexOf(lines[0]!.parentElement!)).toBe(1);
    });

    it("scrolls the grid body once on open, never the page", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderWeek();

      expect(scrolls()).toHaveLength(1);
      expect(scrolls()[0]!.element.contains(nowLines(container)[0]!)).toBe(true);
      expect(scrolls()[0]!.top).toBe(200);
      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(windowScrollTo).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(5 * NOW_TICK_MS);
      });
      expect(scrolls()).toHaveLength(1);
    });

    it("does not scroll again when the employee filter changes", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { rerender } = render(weekGrid(DAY, employees));

      // The parent passes a fresh weekStart object on every render
      rerender(weekGrid(new Date(DAY), [employees[0]!]));

      expect(scrolls()).toHaveLength(1);
    });

    it("draws no line in a week without today", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderWeek(new Date("2026-03-10T00:00:00"));
      expect(nowLines(container)).toHaveLength(0);
      expect(scrolls()).toHaveLength(0);
    });

    it("moves only the line on a tick, without re-rendering the grid or events (M1)", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = render(weekGrid(DAY, employees, [makeEvent("ev-1", "emp-1")]));
      const rendersAfterMount = eventStub.renders;
      expect(rendersAfterMount).toBeGreaterThan(0);

      act(() => {
        vi.advanceTimersByTime(30 * NOW_TICK_MS);
      });

      expect(nowLines(container)[0]!.style.top).toBe("240px");
      expect(eventStub.renders).toBe(rendersAfterMount);
    });

    it("passes the same drag handlers on every render, so the memoised event can skip", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const events = [makeEvent("ev-1", "emp-1")];
      const { rerender } = render(weekGrid(DAY, employees, events));
      rerender(weekGrid(DAY, employees, events));

      expect(eventStub.dragStartHandlers.length).toBeGreaterThanOrEqual(2);
      expect(new Set(eventStub.dragStartHandlers).size).toBe(1);
    });

    it("moves the today highlight to the next day at midnight (L2)", () => {
      vi.useFakeTimers({ now: at("23:59:00") });
      const { getByText } = renderWeek();
      // Header cells: "Wt" (Tue 3.03) is today, "Śr" (Wed 4.03) is not
      expect(getByText("Wt").className).toMatch(/\btext-primary\b/);
      expect(getByText("Śr").className).not.toMatch(/\btext-primary\b/);

      act(() => {
        vi.advanceTimersByTime(NOW_TICK_MS);
      });

      expect(getByText("Wt").className).not.toMatch(/\btext-primary\b/);
      expect(getByText("Śr").className).toMatch(/\btext-primary\b/);
    });

    it("draws no line outside the grid hours", () => {
      vi.useFakeTimers({ now: at("21:00:00") });
      const { container } = renderWeek();
      expect(nowLines(container)).toHaveLength(0);
    });

    it("stops its clocks when unmounted", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { unmount } = renderWeek();
      // One minute clock (today's line) plus the midnight timer for the highlight
      expect(vi.getTimerCount()).toBe(2);

      unmount();

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
