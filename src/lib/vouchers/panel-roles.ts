/**
 * Kto w panelu co robi z bonami (PR bony 1b-ii). Właściciel zawsze może wszystko.
 * Od części B wszystkie działania na bonach ma tylko właściciel: wpłata BLIK za bon przychodzi na
 * telefon właścicielki, a „Wpłata otrzymana” od części B wysyła kupującej kod o wartości pieniężnej
 * (decyzja sesji głównej; Ryan, warunek B pkt 3: bez uprawnienia API bez ekranu). Recepcja nie ma
 * listy ani oznaczania wpłaty (inaczej niż przy zadatkach BLIK).
 * Plik bez zależności serwerowych: czyta go też panel.
 */
/** Role salonu poza właścicielem (ten sam zbiór co `SalonRole` w `@/lib/server/system`). */
type NonOwnerRole = "receptionist" | "employee";

export const VOUCHER_PANEL_ROLES = {
  list: [],
  markPaid: [],
  resend: [],
  cancel: [],
  extend: [],
  settings: [],
} as const satisfies Record<string, readonly NonOwnerRole[]>;
