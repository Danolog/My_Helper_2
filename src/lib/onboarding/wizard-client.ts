/**
 * Kreator 4.0 — operacje przeglądarki w jednym module, żeby testy mogły je
 * podmienić (jsdom nie pozwala nadpisać `window.location.replace`).
 */
import { WIZARD_ENTRY_VALUES, type OnboardingEventStep, type WizardEntry } from "@/lib/onboarding/event-constants";
import { trackOnboardingEvent } from "@/lib/onboarding/track-event";
import { WIZARD_ENTRY_PARAM, wizardPathWithEntry, wizardSkipCookieString } from "@/lib/onboarding/wizard-gate";
import { WIZARD_READY_PARAM_VALUE, WIZARD_STEP_PARAM, hasReadyMarker } from "@/lib/onboarding/wizard-start-step";

/**
 * Twarda nawigacja z zastąpieniem wpisu historii (D1): `router.push`
 * zostawiłby starą gałąź layoutu panelu (konto bez salonu), a „Wstecz”
 * wracałby do formularza zakładania.
 */
export function replaceLocation(url: string): void {
  window.location.replace(url);
}

/**
 * Dokąd po założeniu salonu: kreator przy włączonej fladze (z miejscem
 * wejścia dla zdarzenia `wizard_started`), inaczej „Dziś”.
 */
export function afterSalonCreatedPath(wizardOn: boolean): string {
  return wizardOn ? wizardPathWithEntry("po_zalozeniu") : "/dashboard";
}

/**
 * „Przejdę do panelu”: ciasteczko pominięcia kreatora, potem „Dziś”.
 * Kolejność ma znaczenie: bez ciasteczka „Dziś” odesłałby z powrotem.
 * `navigate` podmienialne w testach (wywołanie wewnątrz modułu omija atrapę).
 * `step` podany (ekrany 2–3) → zdarzenie `wizard_exited` z krokiem przed
 * nawigacją (wysyłka `keepalive`).
 */
export function exitWizardToPanel(
  navigate: (url: string) => void = replaceLocation,
  step: OnboardingEventStep | null = null
): void {
  if (step) trackOnboardingEvent({ name: "wizard_exited", step });
  document.cookie = wizardSkipCookieString(window.location.protocol === "https:");
  navigate("/dashboard");
}

/** Czy adres kreatora ma znacznik ekranu „Gotowe” (odświeżenie zostaje na „Gotowe”). */
export function readReadyMarker(): boolean {
  return hasReadyMarker(window.location.search);
}

/**
 * Znacznik „Gotowe” w adresie bez nowego wpisu historii: ustawiany przy
 * wejściu na „Gotowe”, zdejmowany przy powrocie do wcześniejszego ekranu.
 */
export function writeReadyMarker(on: boolean): void {
  const url = new URL(window.location.href);
  if (on) url.searchParams.set(WIZARD_STEP_PARAM, WIZARD_READY_PARAM_VALUE);
  else url.searchParams.delete(WIZARD_STEP_PARAM);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url.href);
}

/**
 * Miejsce wejścia do kreatora z adresu (`?wejscie=`), zdjęte z adresu bez
 * nowego wpisu historii — odświeżenie strony liczy się jako wejście ręczne.
 * Brak albo nieznana wartość → `reczne`.
 */
export function takeWizardEntry(): WizardEntry {
  const url = new URL(window.location.href);
  const value = url.searchParams.get(WIZARD_ENTRY_PARAM);
  if (value !== null) {
    url.searchParams.delete(WIZARD_ENTRY_PARAM);
    window.history.replaceState(window.history.state, "", url.href);
  }
  return (WIZARD_ENTRY_VALUES as readonly string[]).includes(value ?? "") ? (value as WizardEntry) : "reczne";
}
