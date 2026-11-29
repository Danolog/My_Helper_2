/**
 * Dostawca modelu czatu w rejestrze użycia AI (`ai_generated_media.provider`)
 * i w kluczu kosztu `text:<dostawca>` (`COST_MAP` w usage-limits.ts).
 *
 * Moduł celowo bez importów: czytają go bramka planu (przez usage-limits.ts)
 * i zapis użycia, które nie mogą ładować SDK dostawcy ani ustawiać domyślnego
 * dostawcy z model.ts. `model.ts` re-eksportuje stałą, więc zmiana dostawcy
 * w `getChatModel()` i ta wartość są w jednym katalogu, obok siebie.
 */
export const CHAT_PROVIDER_ID = "vertex" as const;
