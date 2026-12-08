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
 * Jedyna ścieżka zmiany planu z Pro na Basic (okres próbny i każda aktywna
 * subskrypcja): trasa obniżenia planu (`POST /api/subscriptions/downgrade`)
 * odpowiada 409 PLAN_CHANGE_UNSUPPORTED każdej aktywnej subskrypcji, a w okresie
 * próbnym 404. Zmianę robi obsługa na prośbę salonu
 * (docs/operations/zmiana-planu-oplaconej-subskrypcji.md).
 */
export const PLAN_DOWNGRADE_CONTACT_TEXT = planChangeContactText("Basic");
