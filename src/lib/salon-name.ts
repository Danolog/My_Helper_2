/**
 * Nazwa salonu podawana przez właściciela przy zakładaniu salonu
 * (ekran 1 kreatora `SalonSetupScreen` → POST /api/register-subscription).
 *
 * Osobny moduł bez zależności, żeby okno w przeglądarce i walidacja serwera
 * (registerSubscriptionSchema w @/lib/api-validation) miały te same granice.
 */

/** Najkrótsza nazwa po przycięciu spacji na brzegach. */
export const SALON_NAME_MIN_LENGTH = 2;

/** Najdłuższa nazwa po przycięciu spacji na brzegach. */
export const SALON_NAME_MAX_LENGTH = 80;

/** Komunikat dla braku nazwy albo nazwy spoza granic długości. */
export const SALON_NAME_INVALID_MESSAGE = `Podaj nazwę salonu (od ${SALON_NAME_MIN_LENGTH} do ${SALON_NAME_MAX_LENGTH} znaków)`;

/** Czy nazwa po przycięciu mieści się w granicach długości. */
export function isValidSalonName(name: string): boolean {
  const length = name.trim().length;
  return length >= SALON_NAME_MIN_LENGTH && length <= SALON_NAME_MAX_LENGTH;
}
