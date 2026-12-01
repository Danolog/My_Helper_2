import type { DragEvent } from "react";

/**
 * Slot index under the pointer for a drag over a day/employee column of the calendar grid.
 *
 * Appointment cards are absolute overlays above the slots, so a drop often lands on a card
 * (another visit, or the dragged card itself when it moves by less than its own length)
 * rather than on a slot. The column therefore takes the drop and works out the slot: the
 * slot element under the pointer when there is one (`data-slot-index`), otherwise the
 * pointer's height in the column, whose top is the top of the first slot.
 *
 * Returns null when the pointer is outside the column's slots.
 */
export function getDropSlotIndex(
  event: DragEvent<HTMLElement>,
  slotHeight: number,
  slotCount: number
): number | null {
  const column = event.currentTarget;
  const slot = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-slot-index]") : null;

  const index =
    slot && column.contains(slot)
      ? Number(slot.dataset.slotIndex)
      : Math.floor((event.clientY - column.getBoundingClientRect().top) / slotHeight);

  return Number.isInteger(index) && index >= 0 && index < slotCount ? index : null;
}
