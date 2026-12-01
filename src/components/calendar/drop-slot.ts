import type { DragEvent } from "react";
import type { TimeBlock, WorkSchedule } from "@/types/calendar";

const MS_PER_MINUTE = 60 * 1000;

/** Slot index of a pointer height in a column whose top is the top of the first slot. */
function slotAt(clientY: number, column: Element, slotHeight: number): number {
  return Math.floor((clientY - column.getBoundingClientRect().top) / slotHeight);
}

/**
 * How many slots below the top of the dragged card the pointer grabbed it, read at
 * `dragstart` on the column (capture phase, before the card's own handler).
 *
 * The new time follows how far the card moved, not where the pointer ends up: a 60-minute
 * card grabbed in its second slot and released without moving must give back its own start.
 * Both sides are taken in whole slots of the column (pointer slot minus the slot the card's
 * top edge is in), so the offset is the same whichever branch of getDropSlotIndex answers.
 *
 * Returns 0 when the drag does not start on a card in this column or has no pointer height
 * (keyboard or synthetic events).
 */
export function getGrabSlotOffset(event: DragEvent<HTMLElement>, slotHeight: number): number {
  const column = event.currentTarget;
  const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[draggable="true"]') : null;
  if (!card || !column.contains(card) || !Number.isFinite(event.clientY)) return 0;

  const cardSlot = Math.floor((card.getBoundingClientRect().top - column.getBoundingClientRect().top) / slotHeight);
  const offset = slotAt(event.clientY, column, slotHeight) - cardSlot;
  return Number.isInteger(offset) && offset > 0 ? offset : 0;
}

/**
 * Slot index for the top of a dragged appointment over a day/employee column of the grid.
 *
 * Appointment cards are absolute overlays above the slots, so a drop often lands on a card
 * (another visit, or the dragged card itself when it moves by less than its own length)
 * rather than on a slot. The column therefore takes the drop and works out the slot: the
 * slot element under the pointer when there is one (`data-slot-index`), otherwise the
 * pointer's height in the column, whose top is the top of the first slot. The grab offset
 * (getGrabSlotOffset) is taken off, so the result is where the card's top lands.
 *
 * Returns null when the card's top would be outside the column's slots.
 */
export function getDropSlotIndex(
  event: DragEvent<HTMLElement>,
  slotHeight: number,
  slotCount: number,
  grabSlotOffset = 0
): number | null {
  const column = event.currentTarget;
  const slot = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-slot-index]") : null;

  const pointerIndex =
    slot && column.contains(slot) ? Number(slot.dataset.slotIndex) : slotAt(event.clientY, column, slotHeight);
  const index = pointerIndex - grabSlotOffset;

  return Number.isInteger(index) && index >= 0 && index < slotCount ? index : null;
}

interface MoveCheckInput {
  employeeId: string;
  /** New start of the appointment. */
  start: Date;
  /** Length of the appointment; the whole of it has to fit, not only the first slot. */
  durationMinutes: number;
  workSchedules: WorkSchedule[];
  timeBlocks: TimeBlock[];
  now: Date;
}

/** "HH:MM" of a local time, the format of WorkSchedule.startTime/endTime. */
function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Whether a dragged appointment may be dropped at a new start for this employee.
 *
 * Refused when the new start is already in the past, when [start, end) leaves the employee's
 * working hours for that weekday (a day off included; an employee with no schedule at all has
 * no restrictions, as in the grid), or when any time block of the employee overlaps it. The
 * API (PUT /api/appointments/[id]) refuses the same cases on the salon clock with a 409; this
 * check keeps such a drop from opening the reschedule window at all.
 * Collisions with other appointments are left to the API (409), the reschedule window says why.
 */
export function canMoveAppointmentTo({
  employeeId,
  start,
  durationMinutes,
  workSchedules,
  timeBlocks,
  now,
}: MoveCheckInput): boolean {
  const startMs = start.getTime();
  if (startMs < now.getTime()) return false;

  // A zero-length (or broken) appointment is still checked over one minute, so it cannot
  // slip into a block that starts exactly at its start.
  const endMs = startMs + Math.max(durationMinutes, 1) * MS_PER_MINUTE;

  const own = workSchedules.filter((s) => s.employeeId === employeeId);
  if (own.length > 0) {
    const schedule = own.find((s) => s.dayOfWeek === start.getDay());
    if (!schedule) return false;
    const end = new Date(endMs);
    // Past midnight counts as "24:00", which is after any working day's end
    const endHhmm = end.toDateString() === start.toDateString() ? hhmm(end) : "24:00";
    if (hhmm(start) < schedule.startTime || endHhmm > schedule.endTime) return false;
  }

  return !timeBlocks.some(
    (b) =>
      b.employeeId === employeeId &&
      new Date(b.startTime).getTime() < endMs &&
      new Date(b.endTime).getTime() > startMs
  );
}

/** Length of an appointment in minutes (0 when the end is not after the start). */
export function getDurationMinutes(event: { start: Date | string; end: Date | string }): number {
  const ms = new Date(event.end).getTime() - new Date(event.start).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms / MS_PER_MINUTE : 0;
}
