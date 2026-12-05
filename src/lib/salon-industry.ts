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

/**
 * Kafelki „Czym się zajmujesz?” ekranu 1 kreatora (Z11: dziedzina, nie
 * zawód). `null` = „Inne”: salon bez branży. Etykiety ustawień salonu
 * i listy salonów klienta nie są jeszcze z tej listy (dług PR-1a cz. 2).
 */
export const WIZARD_INDUSTRY_TILES: ReadonlyArray<{
  value: SalonIndustryType | null;
  label: string;
}> = [
  { value: "nails", label: "Paznokcie" },
  { value: "hair_salon", label: "Fryzjerstwo" },
  { value: "beauty_salon", label: "Kosmetyka" },
  { value: "barbershop", label: "Barber" },
  { value: null, label: "Inne" },
];

/** Komunikat dla branży spoza listy. */
export const SALON_INDUSTRY_INVALID_MESSAGE = "Nieprawidlowy typ branzy";
