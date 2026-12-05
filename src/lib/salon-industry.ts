/**
 * Branże salonu (kolumna `salons.industry_type`). Jedna lista w kodzie dla
 * zapisu salonu: `PUT /api/salons/[id]` (`updateSalonSchema`) i zakładanie
 * salonu w `POST /api/register-subscription` (`registerSubscriptionSchema`).
 * Moduł bez zależności, więc może go czytać także interfejs.
 *
 * Kafelki ekranu 1 kreatora pokazują cztery pierwsze; „Inne” wysyła `null`.
 * `spa` i `medical` zostają do wyboru w ustawieniach salonu.
 */
export const SALON_INDUSTRY_TYPES = [
  "nails",
  "hair_salon",
  "beauty_salon",
  "barbershop",
  "spa",
  "medical",
] as const;

export type SalonIndustryType = (typeof SALON_INDUSTRY_TYPES)[number];

/** Komunikat dla branży spoza listy. */
export const SALON_INDUSTRY_INVALID_MESSAGE = "Nieprawidlowy typ branzy";
