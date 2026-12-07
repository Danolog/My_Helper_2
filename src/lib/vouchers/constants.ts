/**
 * Bony podarunkowe: dozwolone wartości i granice. Te same wartości pilnują CHECK-i tabel
 * `voucher_definitions` i `vouchers` (migracja 0030, `src/lib/schema.ts`); zmiana tutaj wymaga
 * migracji. Plik bez zależności serwerowych: czyta go też strona panelu.
 */

/** Bon na kwotę albo na konkretną usługę salonu. */
export const VOUCHER_KINDS = ["amount", "service"] as const;
export type VoucherKind = (typeof VOUCHER_KINDS)[number];

/** Stawki VAT bonu: 23, 8, 5, 0 procent albo zwolnienie („zw”). */
export const VOUCHER_VAT_RATES = ["23", "8", "5", "0", "zw"] as const;
export type VoucherVatRate = (typeof VOUCHER_VAT_RATES)[number];

/**
 * Rodzaj bonu pod VAT: jednego przeznaczenia (VAT przy sprzedaży bonu) albo różnego
 * przeznaczenia (VAT dopiero przy wykorzystaniu). Ustala go `voucherVatKind` (`vat-kind.ts`).
 */
export const VOUCHER_VAT_KINDS = ["single_purpose", "multi_purpose"] as const;
export type VoucherVatKind = (typeof VOUCHER_VAT_KINDS)[number];

/**
 * Stan sprzedanego bonu. Dozwolone przejścia (wyzwalacz `vouchers_guard`, migracja 0031):
 * pending_payment → active (tylko razem z oznaczeniem wpłaty) | cancelled;
 * active → used (tylko przy saldzie 0, razem z wykorzystaniem; migracja 0034) | expired (po dacie
 *   ważności) | cancelled;
 * expired → active (tylko razem z przedłużeniem ważności poza dziś);
 * used i cancelled są końcowe.
 */
export const VOUCHER_STATUSES = ["pending_payment", "active", "used", "expired", "cancelled"] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

/**
 * Zdarzenia bonu (`voucher_events`, migracja 0031): ślad audytowy tylko do dopisywania.
 * - issued — wydanie (zamówienie) bonu, stan „pending_payment”;
 * - payment_marked — oznaczenie wpłaty przez personel; nowa wartość = data ważności;
 * - validity_extended — przedłużenie ważności; wartości = stara i nowa data;
 * - vat_kind_corrected — korekta rodzaju bonu pod VAT; wartości = stary i nowy rodzaj;
 * - cancelled — anulowanie (w 1b-ii: nieopłacone zamówienie, odstąpienie); wartości = stany;
 * - code_reissued — nowy kod bonu aktywnego (ponowna wysyłka PDF przez personel; migracja 0033);
 *   bez wartości: kod ani jego skrót nie trafiają do zdarzenia;
 * - code_sent — e-mail z PDF bonu przyjęty przez dostawcę dla ostatniego kodu; bez wartości;
 * - redeemed — wykorzystanie bonu w salonie przez personel (migracja 0034); wartości = saldo
 *   w groszach przed i po; kwota, konto i wizyta są w wierszu `voucher_redemptions`.
 * Te same wartości pilnuje CHECK `voucher_events_kind_valid`.
 */
export const VOUCHER_EVENT_KINDS = [
  "issued",
  "payment_marked",
  "validity_extended",
  "vat_kind_corrected",
  "cancelled",
  "code_reissued",
  "code_sent",
  "redeemed",
] as const;
export type VoucherEventKind = (typeof VOUCHER_EVENT_KINDS)[number];

/** Kto wywołał zdarzenie: konto personelu (z id), kupująca z formularza publicznego, system. */
export const VOUCHER_EVENT_ACTOR_KINDS = ["staff", "buyer", "system"] as const;
export type VoucherEventActorKind = (typeof VOUCHER_EVENT_ACTOR_KINDS)[number];

/** Ważność bonu: co najmniej 12 miesięcy (warunek z oceny prawnej), najwyżej 5 lat. */
export const VOUCHER_MIN_VALIDITY_MONTHS = 12;
export const VOUCHER_MAX_VALIDITY_MONTHS = 60;

/**
 * Cena brutto bonu w groszach (wpisywana przez salon, 07.12): od 1 gr do 100 000 zł.
 * Netto wyliczone z brutto nigdy nie jest większe od brutto, więc mieści się też w granicach
 * net_value_gr tabeli vouchers (1..10 000 000).
 */
export const VOUCHER_MIN_GROSS_GR = 1;
export const VOUCHER_MAX_GROSS_GR = 10_000_000;

/** Nazwa bonu w ofercie salonu. */
export const VOUCHER_NAME_MAX_LENGTH = 80;
