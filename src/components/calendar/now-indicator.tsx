"use client";

import { type RefObject, useEffect, useRef, useState } from "react";
import { isSameDay } from "@/lib/date-utils";

/** How often the "now" line moves. The grid is minute-precise, so a faster tick buys nothing. */
export const NOW_TICK_MS = 60_000;

const MINUTES_PER_HOUR = 60;

interface GridGeometry {
  startHour: number;
  endHour: number;
  slotDuration: number; // minutes
  slotHeight: number; // px
}

interface NowLineInput extends GridGeometry {
  now: Date;
  /** The day rendered by the column; only its calendar date matters. */
  day: Date;
}

/**
 * Vertical offset (px) of the "now" line inside a day column, or null when it must not show:
 * the column is not today, or the current time is outside the rendered hour range.
 *
 * Uses the same local wall-clock time as event and time-block positioning in the grids,
 * so the line always agrees with the appointments drawn next to it.
 */
export function getNowLineTop({
  now,
  day,
  startHour,
  endHour,
  slotDuration,
  slotHeight,
}: NowLineInput): number | null {
  if (!isSameDay(now, day)) return null;

  const minutesFromStart =
    now.getHours() * MINUTES_PER_HOUR + now.getMinutes() - startHour * MINUTES_PER_HOUR;
  const visibleMinutes = (endHour - startHour) * MINUTES_PER_HOUR;
  if (minutesFromStart < 0 || minutesFromStart >= visibleMinutes) return null;

  return (minutesFromStart / slotDuration) * slotHeight;
}

/**
 * Calls `onTick` at the wall-clock moments given by `msUntilNext`, and at once when the tab
 * becomes visible again: timers are throttled in a background tab and stop while the laptop
 * sleeps, so the clock would otherwise lag until the next scheduled moment.
 * The next timeout is armed inside the previous one, so there is a single pending timer.
 * Returns the cleanup for `useEffect`.
 */
function subscribeToWallClock(msUntilNext: (now: Date) => number, onTick: () => void): () => void {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const schedule = () => {
    timeoutId = setTimeout(fire, msUntilNext(new Date()));
  };
  const fire = () => {
    onTick();
    schedule();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState !== "visible") return;
    // Re-arm from the fresh time, not from the stale pre-sleep schedule
    clearTimeout(timeoutId);
    fire();
  };

  schedule();
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    clearTimeout(timeoutId);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

/**
 * Current time, refreshed on every `intervalMs` boundary of the wall clock (a full minute by
 * default), so the line moves together with the clock instead of up to a minute late.
 */
export function useCurrentTime(intervalMs: number = NOW_TICK_MS): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(
    () =>
      subscribeToWallClock(
        // Epoch milliseconds are aligned to UTC minutes, which are local minutes in every
        // whole-minute time zone, so this waits exactly until the next full local minute.
        (current) => intervalMs - (current.getTime() % intervalMs),
        () => setNow(new Date())
      ),
    [intervalMs]
  );

  return now;
}

/** Milliseconds until the next local midnight (DST-safe: built from calendar fields). */
function msUntilNextMidnight(now: Date): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return nextMidnight.getTime() - now.getTime();
}

/**
 * Today's date, refreshed at local midnight. Lets a grid highlight "today" with one render a
 * day instead of re-rendering every minute with the clock.
 */
export function useToday(): Date {
  const [today, setToday] = useState(() => new Date());

  useEffect(
    () =>
      subscribeToWallClock(msUntilNextMidnight, () =>
        // Keep the same object while the date is unchanged (e.g. returning to the tab), so
        // consumers do not re-render
        setToday((prev) => (isSameDay(prev, new Date()) ? prev : new Date()))
      ),
    []
  );

  return today;
}

interface ScrollToNowOptions extends GridGeometry {
  /** The element with `overflow: auto` that owns the grid's scrolling. */
  containerRef: RefObject<HTMLElement | null>;
  /** Where day columns start inside the container (below a header); defaults to the container. */
  contentRef?: RefObject<HTMLElement | null>;
  /** Days rendered by the grid; the first one that is today decides the scroll position. */
  days: Date[];
  /** Identifies the shown day/week. The grid scrolls at most once per key. */
  scrollKey: string;
}

/**
 * Centres the "now" line in the grid's own scroll container when a day/week is opened.
 *
 * - Never scrolls the page: `scrollIntoView` would scroll every scrollable ancestor and push
 *   the toolbar off screen, so only the container's `scrollTop` is set. A container without a
 *   bounded height cannot scroll, so the assignment is then a harmless no-op.
 * - Once per `scrollKey`: a key is consumed even when the line is not visible at open time,
 *   so a calendar opened at 07:50 does not jump when the line appears at 08:00, and a filter
 *   change (same key) never moves the view.
 */
export function useScrollToNowOnOpen({
  containerRef,
  contentRef,
  days,
  scrollKey,
  ...geometry
}: ScrollToNowOptions) {
  const handledKeyRef = useRef<string | null>(null);

  // No dependency list on purpose: the key check below makes every run after the first one a
  // no-op, and reading the latest props avoids stale geometry without extra memoisation.
  useEffect(() => {
    if (handledKeyRef.current === scrollKey) return;
    handledKeyRef.current = scrollKey;

    const container = containerRef.current;
    if (!container) return;

    const now = new Date();
    let top: number | null = null;
    for (const day of days) {
      top = getNowLineTop({ now, day, ...geometry });
      if (top !== null) break;
    }
    if (top === null) return;

    const content = contentRef?.current ?? container;
    const contentOffset =
      content === container
        ? 0
        : content.getBoundingClientRect().top -
          container.getBoundingClientRect().top +
          container.scrollTop;
    container.scrollTop = Math.max(0, contentOffset + top - container.clientHeight / 2);
  });
}

interface NowIndicatorProps {
  top: number;
  /** Horizontal placement; the day view starts the line after its time-label column. */
  className?: string;
}

export function NowIndicator({ top, className = "left-0 right-0" }: NowIndicatorProps) {
  return (
    <div
      aria-hidden="true"
      data-testid="now-line"
      // Above events (z-[2]) so it stays visible, but never takes their clicks.
      className={`pointer-events-none absolute z-[3] h-0.5 bg-primary ${className}`}
      style={{ top }}
    >
      <span className="absolute -left-1 -top-1 size-2.5 rounded-full bg-primary" />
    </div>
  );
}

interface NowLineProps extends GridGeometry {
  day: Date;
  className?: string;
}

/**
 * The ticking part of the "now" line. The clock lives here, in a leaf, so a minute tick
 * re-renders only this line and never the grid with its slots and appointments.
 */
export function NowLine({ day, className, ...geometry }: NowLineProps) {
  const now = useCurrentTime();
  const top = getNowLineTop({ now, day, ...geometry });
  if (top === null) return null;
  return <NowIndicator top={top} {...(className ? { className } : {})} />;
}
