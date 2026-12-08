/**
 * Kontakt do wsparcia MyHelper w tekstach dla salonu. Używany w toaście po nieudanym zwrocie
 * zadatku. Adres e-mail, nie link do /contact: strona kontaktu zwraca 404 do czasu publikacji
 * dokumentów prawnych. Ten sam adres co na /pricing i w informacji o okresie próbnym.
 */
export const SUPPORT_CONTACT = "kontakt@nordsignal.cc";

/** Zdanie o zmianie planu przez kontakt e-mail (zmianę robi administrator na prośbę salonu). */
function planChangeContactText(planName: "Basic" | "Pro"): string {
  return `Zmianę planu na ${planName} zgłoś e-mailem na ${SUPPORT_CONTACT}.`;
}

/**
 * Ścieżka zmiany planu na Pro, gdy Pro jest w sprzedaży, a zakup planu jest
 * zamknięty (`isPlanPurchaseOpen()`): zmianę robi administrator na prośbę
 * salonu, więc w miejscu przycisku zakupu jest adres, nie obietnica zakupu.
 */
export const PLAN_CHANGE_CONTACT_TEXT = planChangeContactText("Pro");

/**
 * Ścieżka zmiany planu z Pro na Basic w okresie próbnym i dla subskrypcji
 * opłacanej w Stripe: trasa obniżenia planu (`POST /api/subscriptions/downgrade`)
 * obsługuje tylko subskrypcję `active` bez subskrypcji w Stripe (okres próbny
 * nie ma końca okresu rozliczeniowego, a w Stripe plan zmienia obsługa —
 * 409 PLAN_CHANGE_UNSUPPORTED). Zmianę robi administrator na prośbę salonu.
 */
export const PLAN_DOWNGRADE_CONTACT_TEXT = planChangeContactText("Basic");
