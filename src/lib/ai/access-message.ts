/**
 * Tekst o braku dostępu do funkcji AI — jedno źródło dla odpowiedzi 403
 * `PLAN_UPGRADE_REQUIRED` z bramki tras (`gate.ts`) i dla komunikatów
 * w interfejsie (bramka stron AI, toasty po odmowie serwera).
 *
 * Tylko dla salonu bez pełnego dostępu (brak subskrypcji, koniec okresu
 * próbnego). Salon z pełnym dostępem nie ma AI tylko przy wyłączniku
 * `AI_IN_PLAN` zamkniętym — wtedy serwer odpowiada `AI_DISABLED`
 * (`AI_DISABLED_MESSAGE`), a bramka stron wybiera ten tekst po
 * `fullAccess` z `useSubscription`. Zdanie o subskrypcji byłoby
 * nieprawdziwe dla salonu, który ją ma.
 *
 * Moduł celowo nie ma importów: komponenty klienta biorą tekst stąd, bez
 * ciągnięcia kodu serwera, który ładuje `gate.ts`.
 */
export const AI_ACCESS_REQUIRED_MESSAGE =
  "Funkcje AI wymagają aktywnej subskrypcji albo trwającego okresu próbnego.";

/**
 * Tekst odmowy AI do pokazania w interfejsie: pole `error` z ciała odpowiedzi
 * serwera, gdy jest niepustym napisem, inaczej `fallback`. Kontrola typu
 * chroni render: obiekt w `error` przekazany do toastu albo JSX wywróciłby
 * komponent. Ciało może być czymkolwiek (także `null` po nieudanym `json()`).
 */
export function aiDenialMessage(body: unknown, fallback: string): string {
  if (typeof body === "object" && body !== null && "error" in body) {
    const { error } = body as { error: unknown };
    if (typeof error === "string" && error.trim() !== "") return error;
  }
  return fallback;
}
