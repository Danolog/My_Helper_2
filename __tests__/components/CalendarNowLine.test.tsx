/**
 * Calendar "now" line (plan 3.5): position, visibility and the ticking clock behind it.
 */
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getNowLineTop, NOW_TICK_MS, useCurrentTime } from "@/components/calendar/now-indicator";
import { TimeGrid } from "@/components/calendar/time-grid";
import { WeekTimeGrid } from "@/components/calendar/week-time-grid";
import type { Employee } from "@/types/calendar";

vi.mock("@/hooks/use-draggable", () => ({
  useDraggable: () => ({ isDragging: false, dragProps: {}, dragStartPos: null }),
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

function renderDay(date: Date = DAY) {
  return render(
    <TimeGrid
      date={date}
      employees={employees}
      events={[]}
      onDragStart={vi.fn()}
      onDragEnd={vi.fn()}
      onDrop={vi.fn()}
      onEventClick={vi.fn()}
      draggedEvent={null}
    />
  );
}

function renderWeek(weekStart: Date = DAY) {
  return render(
    <WeekTimeGrid
      weekStart={weekStart}
      employees={employees}
      events={[]}
      onEventClick={vi.fn()}
      onDayClick={vi.fn()}
    />
  );
}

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

  it("clears its interval on unmount", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const { unmount } = renderHook(() => useCurrentTime());
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    clearSpy.mockRestore();
  });
});

describe("now line in the grids", () => {
  const scrollIntoView = vi.fn();
  const originalScrollIntoView = Element.prototype.scrollIntoView;

  beforeEach(() => {
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    Element.prototype.scrollIntoView = originalScrollIntoView;
    vi.useRealTimers();
  });

  describe("day view (TimeGrid)", () => {
    it("draws the line in every employee column at the current time", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderDay();

      const lines = nowLines(container);
      expect(lines).toHaveLength(employees.length);
      for (const line of lines) expect(line.style.top).toBe("200px");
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
      expect(nowLines(container)).toHaveLength(employees.length);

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
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("scrolls to the line once on open, not on every tick", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      renderDay();
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });

      act(() => {
        vi.advanceTimersByTime(5 * NOW_TICK_MS);
      });

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });

    it("stops its clock when unmounted", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { unmount } = renderDay();
      expect(vi.getTimerCount()).toBe(1);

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
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });

    it("draws no line in a week without today", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { container } = renderWeek(new Date("2026-03-10T00:00:00"));
      expect(nowLines(container)).toHaveLength(0);
      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("draws no line outside the grid hours", () => {
      vi.useFakeTimers({ now: at("21:00:00") });
      const { container } = renderWeek();
      expect(nowLines(container)).toHaveLength(0);
    });

    it("stops its clock when unmounted", () => {
      vi.useFakeTimers({ now: at("10:30:00") });
      const { unmount } = renderWeek();
      expect(vi.getTimerCount()).toBe(1);

      unmount();

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
