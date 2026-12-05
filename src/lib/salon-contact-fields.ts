/**
 * Granice telefonu i adresu salonu podawanych przy zakładaniu salonu (ekran 1
 * kreatora → `POST /api/register-subscription`). Moduł bez zależności, żeby
 * formularz w przeglądarce i schemat serwera (`registerSubscriptionSchema`
 * w @/lib/api-validation) miały te same granice i komunikaty.
 */

export const SALON_PHONE_MAX_LENGTH = 20;
export const SALON_ADDRESS_MAX_LENGTH = 200;
export const SALON_PHONE_INVALID_MESSAGE = "Podaj numer telefonu, np. 600 100 200";
