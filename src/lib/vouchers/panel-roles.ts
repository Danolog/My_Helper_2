/**
 * Kto w panelu co robi z bonami (PR bony 1b-ii, część 2). Właściciel zawsze może wszystko.
 * Od części B wszystkie działania na bonach ma tylko właściciel: wpłata BLIK za bon przychodzi na
 * telefon właścicielki, a „Wpłata otrzymana” od części B wysyła kupującej kod o wartości pieniężnej
 * (decyzja sesji głównej; Ryan, warunek B pkt 3: bez uprawnienia API bez ekranu). Recepcja nie ma
 * listy ani oznaczania wpłaty (inaczej niż przy zadatkach BLIK).
 *
 * Wyjątek od części 2: realizacja bonu (sprawdzenie kodu i odjęcie kwoty) to obsługa wizyty,
 * więc ma ją też recepcja. Anulowanie i przedłużenie dalej tylko właścicielka.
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
  redeem: ["receptionist"],
  /**
   * Sprzedaż bonu przy ladzie (gotówka albo karta w kasie salonu). Na razie tylko właściciel:
   * recepcja dostanie sprzedaż razem z rejestrem, który pokaże, kto sprzedał (recenzja Ryana,
   * PR #770). Pracownik nie.
   */
  sellInSalon: [],
  /** Rejestr, eksport i szczegóły bonu (PR bony 2b): dane kupujących, więc tylko właścicielka. */
  registry: [],
} as const satisfies Record<string, readonly NonOwnerRole[]>;
