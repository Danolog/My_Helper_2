/**
 * Podsumowanie wizyty (AI) jako opcja salonu: treść ostrzeżenia, jej wersja
 * i odczyt zapisu `salons.settingsJson.aiVisitSummary`.
 *
 * Moduł bez importów — bezpieczny dla klienta i serwera (karta w ustawieniach,
 * trasa `/api/salon/ai-visit-summary`, bramka w trasie
 * `/api/ai/appointments/auto-summary`). Odczyt z bazy:
 * `@/lib/server/visit-summary-option`.
 *
 * Opcja jest domyślnie wyłączona: brak klucza oznacza wyłączenie, także przy
 * planie Pro. Włącza ją wyłącznie właściciel salonu po przeczytaniu
 * ostrzeżenia. Zmiana treści ostrzeżenia, etykiety pola albo zakresu danych
 * wysyłanych przez trasę podsumowania wymaga nowej wersji
 * (`AI_VISIT_SUMMARY_NOTICE_VERSION`): opcja zapisana przy starszej wersji
 * działa jak wyłączona, dopóki właściciel nie potwierdzi nowej treści.
 * Test `__tests__/lib/visit-summary-option.test.ts` trzyma skrót treści per
 * wersja, więc zmiana treści bez nowej wersji daje czerwony wynik.
 */

/** Klucz opcji w `salons.settingsJson`. Poza listą modułów (`@/lib/features`). */
export const AI_VISIT_SUMMARY_KEY = "aiVisitSummary";

/** Wersja treści ostrzeżenia, którą właściciel potwierdza przy włączeniu. */
export const AI_VISIT_SUMMARY_NOTICE_VERSION = "2026-11-29";

/** Ostrzeżenie pokazywane właścicielowi przed włączeniem (jedno źródło dla interfejsu i testów). */
export const AI_VISIT_SUMMARY_NOTICE =
  "Podsumowanie wizyty wysyła do Google (usługa Vertex AI) notatki z wizyty, notatki zabiegów i materiałów, preferencje klienta oraz notatki z pięciu poprzednich wizyt, bez imienia i nazwiska klienta. " +
  "Google może przechowywać te dane do 90 dni w Unii Europejskiej w celu wykrywania nadużyć, a upoważnieni pracownicy Google mogą je przejrzeć. " +
  "Nie wpisuj do notatek informacji o zdrowiu klientów: jako administrator danych odpowiadasz za to, co w nich zapisujesz. " +
  "Funkcję wyłączysz tutaj w każdej chwili.";

/** Etykieta pola, które właściciel zaznacza przed włączeniem (objęta wersją ostrzeżenia). */
export const AI_VISIT_SUMMARY_CONFIRM_LABEL = "Rozumiem ostrzeżenie i włączam podsumowanie wizyty";

/** Najwyżej tyle ostatnich zmian zostaje w historii zapisu. */
export const AI_VISIT_SUMMARY_HISTORY_LIMIT = 50;

/** Kod 403 trasy podsumowania przy wyłączonej albo nieaktualnej opcji. */
export const AI_VISIT_SUMMARY_DISABLED = "AI_VISIT_SUMMARY_DISABLED";

export const AI_VISIT_SUMMARY_DISABLED_MESSAGE =
  "Podsumowanie wizyty jest wyłączone. Właściciel salonu może je włączyć w Ustawieniach, w sekcji funkcji AI.";

/** Kod 409 przy włączeniu z wersją ostrzeżenia inną niż bieżąca. */
export const AI_VISIT_SUMMARY_NOTICE_OUTDATED = "NOTICE_OUTDATED";

/** Jedna zmiana opcji. Wpis składa serwer: z body tylko `enabled`, `changedBy` z sesji. */
export interface VisitSummaryOptionChange {
  enabled: boolean;
  /** Wersja ostrzeżenia obowiązująca w chwili zmiany. */
  noticeVersion: string;
  /** Czas serwera, ISO 8601. */
  changedAt: string;
  /** Id użytkownika z sesji, nigdy z treści żądania. */
  changedBy: string;
}

/** Kształt `settingsJson.aiVisitSummary`: ostatnia zmiana i historia (najnowsza na końcu). */
export interface StoredVisitSummaryOption extends VisitSummaryOptionChange {
  history: VisitSummaryOptionChange[];
}

/** Stan opcji dla bramki i ustawień. */
export interface VisitSummaryOption {
  /** Opcja działa: zapisane `enabled === true` przy bieżącej wersji ostrzeżenia. */
  enabled: boolean;
  /** Zapis dotyczy bieżącej wersji ostrzeżenia. */
  current: boolean;
  /**
   * Ostatnia zapisana zmiana to włączenie (`enabled === true`), niezależnie
   * od wersji. Karta ustawień odróżnia nim włączenie przy starszej treści
   * ostrzeżenia od ręcznego wyłączenia. Bramka używa tylko `enabled`.
   */
  storedEnabled: boolean;
  /** Czas ostatniej zmiany albo `null`, gdy opcji nigdy nie zmieniano. */
  changedAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Stan opcji z `salons.settingsJson`. Odporny na brak klucza i obcy kształt:
 * wszystko poza `enabled === true` przy bieżącej wersji to wyłączenie.
 */
export function readVisitSummaryOption(settingsJson: unknown): VisitSummaryOption {
  const stored = isRecord(settingsJson) ? settingsJson[AI_VISIT_SUMMARY_KEY] : undefined;
  if (!isRecord(stored)) {
    return { enabled: false, current: false, storedEnabled: false, changedAt: null };
  }

  const current = stored.noticeVersion === AI_VISIT_SUMMARY_NOTICE_VERSION;
  const storedEnabled = stored.enabled === true;
  return {
    enabled: storedEnabled && current,
    current,
    storedEnabled,
    changedAt: typeof stored.changedAt === "string" ? stored.changedAt : null,
  };
}
