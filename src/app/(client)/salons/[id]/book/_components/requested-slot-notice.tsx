import { displayTime, slotDateLong } from "@/lib/slot-announcements/slot-labels";
import type { SlotRequest } from "@/lib/slot-announcements/slot-link";

/**
 * Termin z linku okienka albo z paska okazał się zajęty (ktoś zarezerwował go
 * wcześniej albo nie mieści się w wybranej usłudze). Wybór godziny niżej
 * pokazuje inne wolne terminy tego dnia.
 */
export function RequestedSlotNotice({ slot }: { slot: SlotRequest }) {
  return (
    <div
      role="status"
      className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
      data-testid="requested-slot-taken"
    >
      Termin {slotDateLong(slot.date)}, {displayTime(slot.time)} nie jest już wolny. Wybierz inną godzinę tego
      dnia poniżej albo inny dzień.
    </div>
  );
}
