/**
 * Pełna nazwa firmy salonu (sprzedawcy i administratora danych klientów), np.
 * „Anna Kowalska Studio Ania” albo „Studio Ania sp. z o.o.”. Salon nie ma takiej
 * kolumny: wartość leży w `salons.settingsJson.sellerLegalName` (bez migracji, jak NIP
 * w `salon-nip.ts`). Wymagana przed akceptacją informacji hostowanej i do bonów
 * (decyzja CRCO). Nie wypełniamy jej z góry nazwą salonu ani imieniem z konta.
 *
 * Reguła wspólna z bramką publikacji: `isValidSalonLegalName`. Plik bez zależności
 * serwerowych: czyta go też panel. Odczyt ustawień salonu idzie przez forSalon
 * w wołającym.
 */
import { isValidSalonLegalName } from "@/lib/legal/salon-notice";

export const SALON_SELLER_LEGAL_NAME_KEY = "sellerLegalName";

/** Nazwa po obcięciu odstępów albo null (brak klucza, inny typ, wpis niespełniający reguły). */
export function readSalonSellerLegalName(settingsJson: unknown): string | null {
  if (!settingsJson || typeof settingsJson !== "object" || Array.isArray(settingsJson)) return null;
  const value = (settingsJson as Record<string, unknown>)[SALON_SELLER_LEGAL_NAME_KEY];
  return isValidSalonLegalName(value) ? (value as string).trim() : null;
}
