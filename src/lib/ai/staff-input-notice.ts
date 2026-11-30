/**
 * Napisy przy polach, które personel salonu wypełnia, a które trafiają do
 * modelu Google (Vertex AI). Umowa powierzenia przerzuca na salon obowiązek
 * niewpisywania tam informacji o zdrowiu klientów, więc informacja musi być
 * widoczna przy samym polu. Teksty mają charakter prawny: trzymamy je w jednym
 * miejscu, żeby przy zmianie dokumentów prawnych łatwo je znaleźć i poprawić.
 *
 * Moduł celowo nie ma importów, żeby mogły z niego korzystać zarówno
 * komponenty, jak i testy bez ciągnięcia zależności UI.
 */

/**
 * Pod polami Opis / Techniki / Użyte produkty w galerii. Tekst nie idzie do
 * Google przy zapisie zdjęcia, tylko przy generowaniu podpisu, stąd
 * warunkowe brzmienie.
 */
export const AI_GALLERY_INPUT_NOTICE =
  "Te pola trafiają do Google (AI), gdy generujesz podpis zdjęcia. Nie wpisuj informacji o zdrowiu ani danych kontaktowych klientów.";

/** Nad przyciskiem „Generuj podpis” w oknie generowania podpisu zdjęcia. */
export const AI_CAPTION_NOTICE =
  "Opis, techniki i produkty tego zdjęcia trafiają do Google (AI). Nie wpisuj w nich informacji o zdrowiu ani danych kontaktowych klientów.";
