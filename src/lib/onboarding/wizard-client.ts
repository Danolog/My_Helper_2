/**
 * Kreator 4.0 — operacje przeglądarki w jednym module, żeby testy mogły je
 * podmienić (jsdom nie pozwala nadpisać `window.location.replace`).
 */
import { WIZARD_PATH, wizardSkipCookieString } from "@/lib/onboarding/wizard-gate";

/**
 * Twarda nawigacja z zastąpieniem wpisu historii (D1): `router.push`
 * zostawiłby starą gałąź layoutu panelu (konto bez salonu), a „Wstecz”
 * wracałby do formularza zakładania.
 */
export function replaceLocation(url: string): void {
  window.location.replace(url);
}

/** Dokąd po założeniu salonu: kreator przy włączonej fladze, inaczej „Dziś”. */
export function afterSalonCreatedPath(wizardOn: boolean): string {
  return wizardOn ? WIZARD_PATH : "/dashboard";
}

/**
 * „Przejdę do panelu”: ciasteczko pominięcia kreatora, potem „Dziś”.
 * Kolejność ma znaczenie: bez ciasteczka „Dziś” odesłałby z powrotem.
 * `navigate` podmienialne w testach (wywołanie wewnątrz modułu omija atrapę).
 */
export function exitWizardToPanel(navigate: (url: string) => void = replaceLocation): void {
  document.cookie = wizardSkipCookieString(window.location.protocol === "https:");
  navigate("/dashboard");
}
