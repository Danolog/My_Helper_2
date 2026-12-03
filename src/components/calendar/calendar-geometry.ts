/**
 * One vertical scale for every calendar grid (day view, week view, mobile day view).
 *
 * The hour lines, the appointment tiles and the drop targets must all be drawn from the same
 * pixels-per-minute value: when the tile computed its own height at a different scale, a 30-minute
 * visit looked like 55 minutes and back-to-back visits overlapped (H-4).
 */

import { getDurationMinutes } from "./drop-slot";

const MS_PER_MINUTE = 60 * 1000;

/** Grid scale: a 30-minute slot is 40 px tall. */
export const PX_PER_MINUTE = 40 / 30;

/**
 * Smallest tile height, equal to a 15-minute visit. It can never be taller than the shortest
 * bookable step, so a visit ending at 10:15 never covers one that starts at 10:15.
 * Only visits shorter than 15 minutes (or broken data with end <= start) are raised to it.
 */
export const MIN_EVENT_HEIGHT_PX = 15 * PX_PER_MINUTE;

/** Visits up to this length get the one-line tile (time + client); taller ones show every row. */
export const COMPACT_EVENT_MAX_MINUTES = 30;

/** Height in px of one grid slot of `slotDuration` minutes. */
export function getSlotHeight(slotDuration: number): number {
  return slotDuration * PX_PER_MINUTE;
}

export function isCompactEvent(durationMinutes: number): boolean {
  return durationMinutes <= COMPACT_EVENT_MAX_MINUTES;
}

export interface EventGeometry {
  /** Offset in px from the top of the grid (the start hour of the rendered day). */
  top: number;
  /** Tile height in px; at least MIN_EVENT_HEIGHT_PX. */
  height: number;
}

/**
 * Position of an appointment tile inside a day column.
 *
 * `top` and `height` use the same scale, so for back-to-back visits the bottom of the first
 * (top + height) is exactly the top of the second.
 */
export function getEventGeometry(
  start: Date | string,
  end: Date | string,
  day: Date,
  startHour: number
): EventGeometry {
  const gridStart = new Date(day);
  gridStart.setHours(startHour, 0, 0, 0);
  const minutesFromStart = (new Date(start).getTime() - gridStart.getTime()) / MS_PER_MINUTE;
  const durationMinutes = getDurationMinutes({ start, end });
  return {
    top: minutesFromStart * PX_PER_MINUTE,
    height: Math.max(durationMinutes * PX_PER_MINUTE, MIN_EVENT_HEIGHT_PX),
  };
}
