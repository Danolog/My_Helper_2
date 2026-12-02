/**
 * Kontakt do wsparcia MyHelper w tekstach dla salonu. Używany w toaście po nieudanym zwrocie
 * zadatku. Adres e-mail, nie link do /contact: strona kontaktu zwraca 404 do czasu publikacji
 * dokumentów prawnych. Ten sam adres co na /pricing i w informacji o okresie próbnym.
 */
export const SUPPORT_CONTACT = "kontakt@nordsignal.cc";

/**
 * Ścieżka zmiany planu na Pro, gdy Pro jest w sprzedaży, a zakup planu jest
 * zamknięty (`isPlanPurchaseOpen()`): zmianę robi administrator na prośbę
 * salonu, więc w miejscu przycisku zakupu jest adres, nie obietnica zakupu.
 */
export const PLAN_CHANGE_CONTACT_TEXT = `Zmianę planu na Pro zgłoś e-mailem na ${SUPPORT_CONTACT}.`;
