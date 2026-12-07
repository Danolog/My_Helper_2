/**
 * Treść potwierdzenia, którym właściciel salonu włącza pokazywanie numeru
 * BLIK, i jej wersja (w kodzie nazwy z „consent” zostają dla zgodności
 * z kolumnami i kontraktem trasy).
 *
 * Moduł bez importów — bezpieczny dla klienta i serwera (trasa
 * `/api/salon/blik-deposit` porównuje wersję).
 *
 * Zmiana któregokolwiek zdania albo etykiety wymaga nowej wersji
 * (`BLIK_CONSENT_VERSION`) i ponownej zgody właściciela. Test
 * `__tests__/lib/blik-consent.test.ts` trzyma skrót treści per wersja:
 * zmiana treści bez nowej wersji daje czerwony wynik.
 */

/** Wersja treści zgody zapisywana przez serwer obok `blikConsentAt`. */
export const BLIK_CONSENT_VERSION = "2026-12-06";

/**
 * Zdania, które właściciel czyta przed zaznaczeniem pola (kolejność wiąże).
 * Zdania o SMS-ach są prawdziwe niezależnie od flagi SMS_PROVIDER_ENABLED:
 * numer widać tylko na ekranie po rezerwacji. Ani SMS-y z telefonu salonu,
 * ani SMS z danymi wpłaty wysyłany przez dostawcę (po włączeniu wysyłki)
 * numeru nie zawierają: odsyłają do numeru z ekranu rezerwacji.
 * Zdanie o administratorze jest ostatnie, bo bezpośrednio pod nim komponent
 * pokazuje link do polityki prywatności (gdy `BLIK_PRIVACY_POLICY_HREF`
 * nie jest `null`).
 */
export const BLIK_CONSENT_SENTENCES = [
  "Ten numer telefonu będzie pokazywany jako numer do wpłaty zadatku BLIK.",
  "Zobaczy go każda osoba, która zarezerwuje w Twoim salonie wizytę z zadatkiem, także gość bez konta. MyHelper nie sprawdza, kim jest ta osoba.",
  "Numer pojawi się na ekranie po rezerwacji. Gotowe treści SMS, które wysyłasz ze swojego telefonu, nie zawierają tego numeru.",
  "SMS z danymi wpłaty, który MyHelper wysyła osobie rezerwującej, nie zawiera tego numeru: odsyła do numeru z ekranu rezerwacji.",
  "Numer możesz w każdej chwili usunąć w tym miejscu. Od tej chwili nie trafi do nowych rezerwacji. Nie usuniemy go z SMS-ów już wysłanych ani z historii powiadomień.",
  "Wpłaty przychodzą bezpośrednio na Twój telefon, poza MyHelper. Wpłatę oznaczasz w aplikacji sam.",
  "Najlepiej podaj numer służbowy, nie prywatny.",
  "W zakresie pokazywania numeru osobom rezerwującym administratorem danych jest MyHelper. Więcej informacji znajdziesz w polityce prywatności.",
] as const;

/**
 * Etykieta pola (checkbox wymagany do zapisu numeru). Podstawą pokazywania
 * numeru jest wykonanie usługi, którą właściciel sam włącza, więc pole jest
 * potwierdzeniem zapoznania się z zasadami i włączenia funkcji, a nie
 * zgodą w rozumieniu przepisów o ochronie danych.
 */
export const BLIK_CONSENT_LABEL =
  "Rozumiem, że ten numer zobaczy każda osoba rezerwująca wizytę z zadatkiem, i chcę włączyć wpłaty BLIK na ten numer.";

/**
 * Adres polityki prywatności. Ustawiony 07.12.2026 po zgodzie właściciela
 * produktu na treść opublikowanej polityki prywatności: zapis numeru BLIK jest
 * otwarty. Przy `null` serwer odrzuca zapis numeru (409
 * `BLIK_SETTINGS_NOT_AVAILABLE`); usunięcie numeru działa w obu stanach. Ta
 * stała otwiera zapis numeru — jej zmiana wymaga recenzji bezpieczeństwa
 * i zgody właściciela produktu na treść polityki prywatności. Wartość jest
 * literałem, a nie odczytem z rejestru dokumentów (moduł bez importów;
 * publikacja polityki sama niczego tu nie otwiera). Test `__tests__/lib/blik-consent.test.ts`
 * pilnuje, że wartość inna niż `null` wymaga opublikowanej polityki i adresu
 * równego adresowi z rejestru (bez linku do strony 404).
 *
 * Ta stała otwiera też sprzedaż bonów online (numer BLIK bonów), więc przed jej ustawieniem zadanie
 * harmonogramu `mh-voucher-orders-expiry` musi być `ENABLED` (`scheduler.sh --check`), inaczej
 * bony sprzedają się bez wygasania po 72 h: docs/runbook-bony-podarunkowe.md. Warunek spełniony
 * 07.12.2026 (zadanie `ENABLED`, potwierdzone przez właściciela).
 */
export const BLIK_PRIVACY_POLICY_HREF: string | null = "/privacy";

/** 409: wersja zgody z żądania inna niż bieżąca (karta otwarta przed zmianą treści). */
export const BLIK_CONSENT_VERSION_STALE = "BLIK_CONSENT_VERSION_STALE";

/** 409: zapis numeru zamknięty do czasu publikacji polityki prywatności. */
export const BLIK_SETTINGS_NOT_AVAILABLE = "BLIK_SETTINGS_NOT_AVAILABLE";
