import { displayTime, slotDateLong } from "@/lib/slot-announcements/slot-labels";
import type { SlotRequest } from "@/lib/slot-announcements/slot-link";
import type { RequestedSlotIssue, RequestedSlotIssueReason } from "../_types";

/** Treść komunikatu dla każdego powodu; termin zawsze z datą i godziną. */
const NOTICE_TEXT: Record<RequestedSlotIssueReason, (term: string) => string> = {
  taken: (term) => `Termin ${term} nie jest już wolny. Wybierz inną godzinę tego dnia poniżej albo inny dzień.`,
  // Nie twierdzimy na pewno, że usługa się nie mieści: termin mógł też zostać zajęty.
  "service-may-not-fit": (term) =>
    `W terminie ${term} wybrana usługa się nie zmieści albo termin jest już zajęty. Wolne godziny tego dnia dla tej usługi są poniżej.`,
  past: (term) => `Termin ${term} już minął. Wolne godziny na dziś są poniżej, a inny dzień można wybrać w kalendarzu.`,
};

function termLabel(slot: SlotRequest): string {
  return `${slotDateLong(slot.date)}, ${displayTime(slot.time)}`;
}

/**
 * Termin z linku okienka albo z paska nie dał się zaznaczyć: zajęty, za krótki
 * na wybraną usługę albo już miniony. Wybór godziny niżej pokazuje inne wolne
 * terminy.
 */
export function RequestedSlotNotice({ issue }: { issue: RequestedSlotIssue }) {
  return (
    <div
      role="status"
      className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
      data-testid="requested-slot-taken"
      data-reason={issue.reason}
    >
      {NOTICE_TEXT[issue.reason](termLabel(issue.slot))}
    </div>
  );
}
