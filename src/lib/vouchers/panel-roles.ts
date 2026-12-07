/**
 * Kto w panelu co robi z bonami (PR bony 1b-ii). Właściciel zawsze może wszystko.
 * Lista zamówień i oznaczenie wpłaty: także recepcja — jak przy zadatkach BLIK na telefon salonu
 * (`/api/appointments/[id]/deposit`): wpłatę widzi osoba z dostępem do telefonu salonu.
 * Anulowanie (zwrot pieniędzy przez salon) i przedłużenie ważności: tylko właściciel.
 * Plik bez zależności serwerowych: czyta go też panel.
 */
/** Role salonu poza właścicielem (ten sam zbiór co `SalonRole` w `@/lib/server/system`). */
type NonOwnerRole = "receptionist" | "employee";

export const VOUCHER_PANEL_ROLES = {
  list: ["receptionist"],
  markPaid: ["receptionist"],
  cancel: [],
  extend: [],
  settings: [],
} as const satisfies Record<string, readonly NonOwnerRole[]>;
