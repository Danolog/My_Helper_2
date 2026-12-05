/**
 * Kreator zakładania salonu 4.0 — kiedy „Dziś” (`/dashboard`) przekierowuje
 * do kreatora. Czysta funkcja bez zależności serwerowych: wejścia liczy
 * wołający na serwerze (flaga `isOnboardingWizardOn()`, rola z
 * `getSalonContext()`, `isDemoSalon`, ta sama reguła zapisu co
 * `requireWritableSalon`, istnienie usługi przez `forSalon`, ciasteczko
 * `mh_wizard_skip`). Nie w proxy: tam nie ma bazy.
 */
import type { SalonRole } from "@/lib/server/system/session";

/** Adres kreatora. */
export const WIZARD_PATH = "/dashboard/start";

/**
 * Parametr adresu kreatora z miejscem wejścia (zdarzenie `wizard_started`,
 * spec 1.1, 7.3): `po_zalozeniu` (ekran 1) albo `przekierowanie` („Dziś”).
 * Brak parametru = wejście ręczne. Powłoka zdejmuje go z adresu po odczycie.
 */
export const WIZARD_ENTRY_PARAM = "wejscie";

/** Adres kreatora z miejscem wejścia. */
export function wizardPathWithEntry(entry: "po_zalozeniu" | "przekierowanie"): string {
  return `${WIZARD_PATH}?${WIZARD_ENTRY_PARAM}=${entry}`;
}

/**
 * Ciasteczko sesyjne ustawiane przez „Przejdę do panelu” (wartość "1", bez
 * `Max-Age`, `SameSite=Lax`, `Path=/dashboard`, bez danych osobowych).
 * Widzi je serwer, więc pominięty kreator nie wraca w pętli przekierowań.
 * Wpis na liście ciasteczek niezbędnych: `src/lib/legal/content/privacy.ts`, sekcja 8.
 */
export const WIZARD_SKIP_COOKIE = "mh_wizard_skip";

/** Czy ścieżka należy do kreatora (`/dashboard/start` i niżej). */
export function isWizardPath(pathname: string | null | undefined): boolean {
  return pathname === WIZARD_PATH || (pathname ?? "").startsWith(`${WIZARD_PATH}/`);
}

/**
 * Treść `document.cookie` dla ciasteczka pominięcia: wartość "1", sesyjne
 * (bez `Max-Age` i `Expires`), `Path=/dashboard`, `SameSite=Lax`;
 * `Secure` na https.
 */
export function wizardSkipCookieString(secure: boolean): string {
  return `${WIZARD_SKIP_COOKIE}=1; Path=/dashboard; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export interface WizardGateInput {
  /** `isOnboardingWizardOn()`. */
  wizardOn: boolean;
  /** Rola w salonie z kontekstu sesji; `null` = konto bez salonu. */
  role: SalonRole | null;
  /** `isDemoSalon(salonId)`. */
  isDemo: boolean;
  /** Salon przyjmuje zapisy (ta sama reguła co `requireWritableSalon`). */
  writable: boolean;
  /** Salon ma co najmniej jedną usługę (`EXISTS … LIMIT 1` przez `forSalon`). */
  hasServices: boolean;
  /** Wartość ciasteczka `mh_wizard_skip`; `undefined` = brak ciasteczka. */
  skipCookie: string | undefined;
}

/**
 * Tak tylko, gdy jednocześnie: flaga włączona, rola właściciela, salon nie
 * demo, salon zapisywalny, salon bez usług i brak ciasteczka pominięcia
 * (dowolna wartość, także pusta, oznacza pominięcie).
 */
export function shouldOpenWizard(input: WizardGateInput): boolean {
  return (
    input.wizardOn &&
    input.role === "owner" &&
    !input.isDemo &&
    input.writable &&
    !input.hasServices &&
    input.skipCookie === undefined
  );
}
