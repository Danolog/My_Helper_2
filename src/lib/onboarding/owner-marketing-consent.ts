/**
 * Zgoda właściciela salonu na e-maile marketingowe MyHelper (spec kreatora
 * 1.1, 7.2; tabela `owner_marketing_consents`, migracja 0026).
 *
 * Rejestr wersji treści, jak dokumenty prawne: tekst o danym numerze jest
 * niezmienny, każda zmiana słowa = nowa wersja tutaj. Ekran zakładania salonu
 * pokazuje tekst bieżącej wersji i wysyła jej numer; serwer zapisuje przy
 * zgodzie numer wersji, którą właściciel zobaczył (tylko numer z rejestru).
 *
 * Pole jest ukryte flagą `OWNER_MARKETING_CONSENT` (`isOwnerMarketingConsentOn`).
 * Moduł bez importów: używa go przeglądarka i serwer.
 */

/** Wersja 1 — treść 1.7 z aneksu A specyfikacji (Ryan R2.1, akceptacja właściciela produktu). */
export const OWNER_MARKETING_CONSENT_V1 = "wlasciciel.marketing.v1";

/**
 * Treści wszystkich wersji. Starych wpisów nie usuwamy: zapisane zgody
 * wskazują na nie numerem.
 */
export const OWNER_MARKETING_CONSENT_TEXTS: Readonly<Record<string, string>> = {
  [OWNER_MARKETING_CONSENT_V1]:
    "Chcę dostawać od MyHelper e-mailem porady, nowości i oferty dotyczące MyHelper. Zgodę mogę wycofać w każdej chwili.",
};

/** Wersja pokazywana dziś na ekranie zakładania salonu. */
export const OWNER_MARKETING_CONSENT_CURRENT_VERSION = OWNER_MARKETING_CONSENT_V1;

/** Etykieta odnośnika pod treścią zgody (1.7). */
export const OWNER_MARKETING_CONSENT_PRIVACY_LINK_LABEL = "Polityka prywatności";

/** Czy numer wersji jest w rejestrze. */
export function isKnownOwnerMarketingConsentVersion(version: unknown): version is string {
  return typeof version === "string" && Object.prototype.hasOwnProperty.call(OWNER_MARKETING_CONSENT_TEXTS, version);
}

/** Treść wersji; nieznany numer → `null`. */
export function ownerMarketingConsentText(version: string): string | null {
  return isKnownOwnerMarketingConsentVersion(version) ? (OWNER_MARKETING_CONSENT_TEXTS[version] ?? null) : null;
}
