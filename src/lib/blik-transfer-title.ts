/** Tytuł przelewu, po którym salon rozpozna wpłatę: pierwsze 6 znaków id wizyty. */
const BLIK_TITLE_ID_LENGTH = 6;

/**
 * Tytuł przelewu BLIK zadatku. Wspólny dla ekranu po rezerwacji z zadatkiem
 * (`POST /api/deposits/blik-booking`) i strony „Twoja wizyta”, żeby oba
 * miejsca podawały ten sam tytuł.
 */
export function blikTransferTitle(appointmentId: string): string {
  return `Zadatek MH-${appointmentId.slice(0, BLIK_TITLE_ID_LENGTH).toUpperCase()}`;
}

/**
 * Tytuł przelewu BLIK za bon podarunkowy: pierwsze 6 znaków id bonu, ten sam kształt co przy
 * zadatku, z innym słowem na początku, żeby salon odróżnił wpłatę za bon od zadatku.
 */
export function voucherBlikTransferTitle(voucherId: string): string {
  return `Bon MH-${voucherId.slice(0, BLIK_TITLE_ID_LENGTH).toUpperCase()}`;
}
