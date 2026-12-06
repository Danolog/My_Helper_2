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

/** Stan sprzedanego bonu (w 1a tylko schemat; przejścia dochodzą w 1b i 2). */
export const VOUCHER_STATUSES = ["pending_payment", "active", "used", "expired", "cancelled"] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

/** Ważność bonu: co najmniej 12 miesięcy (warunek z oceny prawnej), najwyżej 5 lat. */
export const VOUCHER_MIN_VALIDITY_MONTHS = 12;
export const VOUCHER_MAX_VALIDITY_MONTHS = 60;

/** Kwota netto bonu w groszach: od 1 gr do 100 000 zł. */
export const VOUCHER_MIN_NET_GR = 1;
export const VOUCHER_MAX_NET_GR = 10_000_000;

/** Nazwa bonu w ofercie salonu. */
export const VOUCHER_NAME_MAX_LENGTH = 80;
