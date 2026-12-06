/**
 * Dane sprzedawcy wymagane do sprzedaży bonów (ocena prawna, sekcja 3.2: salon jest stroną
 * umowy, a bon i potwierdzenie podają jego dane): nazwa, adres, NIP i e-mail salonu.
 * Bez kompletu moduł „Bony podarunkowe” nie da się włączyć (PUT /api/salons/[id]/modules
 * → 400 z listą braków). Plik bez zależności serwerowych: panel pokazuje te same braki.
 */
import { readSalonNip } from "@/lib/salon-nip";

export const VOUCHER_SELLER_FIELDS = ["name", "address", "nip", "email"] as const;
export type VoucherSellerField = (typeof VOUCHER_SELLER_FIELDS)[number];

export const VOUCHER_SELLER_FIELD_LABELS: Readonly<Record<VoucherSellerField, string>> = {
  name: "nazwa salonu",
  address: "adres",
  nip: "NIP",
  email: "e-mail kontaktowy",
};

export const VOUCHER_SELLER_DATA_MISSING_CODE = "VOUCHER_SELLER_DATA_MISSING";

export interface VoucherSellerSource {
  name: string | null;
  address: string | null;
  email: string | null;
  settingsJson: unknown;
}

const filled = (v: string | null): boolean => typeof v === "string" && v.trim().length > 0;
/** Minimalna kontrola adresu e-mail: coś@coś.domena, bez spacji. */
const looksLikeEmail = (v: string | null): boolean =>
  typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** Brakujące albo niepoprawne dane sprzedawcy, w stałej kolejności; pusta lista = komplet. */
export function missingVoucherSellerFields(salon: VoucherSellerSource): VoucherSellerField[] {
  const missing: VoucherSellerField[] = [];
  if (!filled(salon.name)) missing.push("name");
  if (!filled(salon.address)) missing.push("address");
  if (readSalonNip(salon.settingsJson) === null) missing.push("nip");
  if (!looksLikeEmail(salon.email)) missing.push("email");
  return missing;
}

/** Komunikat dla właściciela z listą braków, np. „Uzupełnij w Dane salonu: adres, NIP”. */
export function voucherSellerDataMessage(missing: readonly VoucherSellerField[]): string {
  return `Aby włączyć bony podarunkowe, uzupełnij w Ustawienia → Dane salonu: ${missing
    .map((f) => VOUCHER_SELLER_FIELD_LABELS[f])
    .join(", ")}.`;
}
