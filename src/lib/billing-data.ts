/**
 * Dane firmy salonu do faktury za plan MyHelper: pełna nazwa firmy, NIP i adres.
 * Fakturę za plan wystawiamy ręcznie, więc bez tych danych nie ma z czego jej
 * wystawić. Checkout planu odmawia wtedy 409 `BILLING_DATA_MISSING` z listą braków,
 * zanim cokolwiek trafi do Stripe.
 *
 * Reguły pól są te same co przy danych sprzedawcy bonów (src/lib/vouchers/seller-data.ts):
 * pełna nazwa firmy z `settingsJson.sellerLegalName` (`readSalonSellerLegalName`; nazwa
 * handlowa salonu jej nie zastępuje), NIP z `settingsJson.nip` z sumą kontrolną
 * (`readSalonNip`), adres niepusty. Plik bez zależności serwerowych: panel może pokazać
 * te same braki. Odczyt salonu idzie przez forSalon w wołającym.
 */
import { readSalonNip } from "@/lib/salon-nip";
import { readSalonSellerLegalName } from "@/lib/salon-seller-legal-name";

export const BILLING_FIELDS = ["legalName", "nip", "address"] as const;
export type BillingField = (typeof BILLING_FIELDS)[number];

export const BILLING_FIELD_LABELS: Readonly<Record<BillingField, string>> = {
  legalName: "pełna nazwa firmy",
  nip: "NIP",
  address: "adres",
};

export const BILLING_DATA_MISSING_CODE = "BILLING_DATA_MISSING";

export interface BillingDataSource {
  address: string | null;
  settingsJson: unknown;
}

const filled = (v: string | null): boolean => typeof v === "string" && v.trim().length > 0;

/**
 * Brakujące albo niepoprawne dane do faktury, w stałej kolejności (BILLING_FIELDS);
 * pusta lista = komplet. Brak wiersza salonu = brak wszystkich pól.
 */
export function missingBillingFields(salon: BillingDataSource | null | undefined): BillingField[] {
  if (!salon) return [...BILLING_FIELDS];
  const missing: BillingField[] = [];
  if (readSalonSellerLegalName(salon.settingsJson) === null) missing.push("legalName");
  if (readSalonNip(salon.settingsJson) === null) missing.push("nip");
  if (!filled(salon.address)) missing.push("address");
  return missing;
}

/** Komunikat dla właściciela z listą braków, np. „… uzupełnij w Ustawienia → Dane salonu: NIP, adres. …”. */
export function billingDataMessage(missing: readonly BillingField[]): string {
  return `Aby kupić plan, uzupełnij w Ustawienia → Dane salonu: ${missing
    .map((f) => BILLING_FIELD_LABELS[f])
    .join(", ")}. Te dane trafią na fakturę. Nic nie zostało pobrane.`;
}
