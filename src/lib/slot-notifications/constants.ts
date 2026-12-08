/**
 * Powiadomienia o okienkach (wiadomość do klientki o wolnym terminie): stałe
 * wspólne dla schematu bazy, wysyłki i testów.
 *
 * Plik bez zależności serwerowych, więc można go importować także w testach
 * i komponentach. CHECK-i w schemacie i migracji 0044 powtarzają te kształty.
 */

/**
 * Numer wersji treści e-maila o okienku (`<cel>.<kanał>.v<N>`). Wiersz śladu
 * wysyłki zapisuje go obok terminu i salonu, więc z wiersza da się odtworzyć,
 * co klientka dostała. Zmiana treści szablonu = nowy numer.
 */
export const SLOT_OFFER_EMAIL_TEMPLATE_VERSION = "okienka.email.v1";

/** Kształt numeru wersji treści (CHECK `slot_offer_sends_template_version_format`). */
export const SLOT_OFFER_TEMPLATE_VERSION_PATTERN = /^[a-z0-9_-]+\.[a-z0-9_-]+\.v[0-9]+$/;

/**
 * Limit częstotliwości od jednego salonu do jednej klientki (ocena prawna
 * okienek, warunek 4): najwyżej 1 wiadomość na dobę i najwyżej 2 w tygodniu
 * kalendarzowym (od poniedziałku), liczone na zegarze salonu. Dobowy limit
 * pilnuje indeks unikalny w bazie (`slot_offer_sends_client_day_uq`),
 * tygodniowy — zapis śladu w tej samej transakcji co odczyt licznika.
 */
export const SLOT_OFFER_DAILY_LIMIT = 1;
export const SLOT_OFFER_WEEKLY_LIMIT = 2;

/**
 * Najwięcej odbiorców jednego ogłoszenia. Wysyłka idzie po kolei (zgoda
 * sprawdzana tuż przed każdą wiadomością), więc granica trzyma czas żądania
 * w ryzach; przy 4 okienkach miesięcznie na salon to wartość z zapasem.
 */
export const SLOT_OFFER_MAX_RECIPIENTS = 200;
