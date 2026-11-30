"use client";

import { useEffect, useRef, useState } from "react";
import { isSameDay } from "@/lib/date-utils";

/** How often the "now" line moves. The grid is minute-precise, so a faster tick buys nothing. */
export const NOW_TICK_MS = 60_000;

const MINUTES_PER_HOUR = 60;

interface NowLineInput {
  now: Date;
  /** The day rendered by the column; only its calendar date matters. */
  day: Date;
  startHour: number;
  endHour: number;
  slotDuration: number; // minutes
  slotHeight: number; // px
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

/** Current time, refreshed every `intervalMs`. One interval per caller, cleared on unmount. */
export function useCurrentTime(intervalMs: number = NOW_TICK_MS): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);

  return now;
}

interface NowIndicatorProps {
  top: number;
  /**
   * Scroll the line into view when it first appears and whenever `scrollKey` changes.
   * Only one column per grid should set it, otherwise the columns fight over the scroll.
   */
  autoScroll?: boolean;
  /** Identifies the shown day; a minute tick does not change it, so the view never jumps mid-use. */
  scrollKey?: string;
}

export function NowIndicator({ top, autoScroll = false, scrollKey }: NowIndicatorProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoScroll) return;
    // Optional call: some test DOMs do not implement scrollIntoView.
    ref.current?.scrollIntoView?.({ block: "center" });
  }, [autoScroll, scrollKey]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="now-line"
      // Above events (z-[2]) so it stays visible, but never takes their clicks.
      className="pointer-events-none absolute left-0 right-0 z-[3] h-0.5 bg-primary"
      style={{ top }}
    >
      <span className="absolute -left-1 -top-1 size-2.5 rounded-full bg-primary" />
    </div>
  );
}
