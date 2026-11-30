/**
 * Tekst o braku dostępu do funkcji AI — jedno źródło dla odpowiedzi 403
 * `PLAN_UPGRADE_REQUIRED` z bramki tras (`gate.ts`) i dla komunikatów
 * w interfejsie (bramka stron AI, toasty po odmowie serwera).
 *
 * Moduł celowo nie ma importów: komponenty klienta biorą tekst stąd, bez
 * ciągnięcia kodu serwera, który ładuje `gate.ts`.
 */
export const AI_ACCESS_REQUIRED_MESSAGE =
  "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.";
