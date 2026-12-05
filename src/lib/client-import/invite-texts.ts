/**
 * Zaproszenia po imporcie klientek: teksty do skopiowania (A — post, B — kartka,
 * D — zdanie do klauzuli RODO) i teksty ekranu sekcji „Zaproś klientki”.
 *
 * A i D — brzmienie Ryana, zmiana tylko po jego zgodzie; D zależy od załącznika A
 * do DPA (lista podprocesorów): zmiana listy podprocesorów = przegląd D.
 * B — brzmienie Mili, zmiana tylko po jej zgodzie.
 *
 * Teksty nie zawierają nazwy salonu ani danych klientek. Link to wyłącznie
 * publiczny krótki adres salonu, bez parametrów i znaczników źródła — każdy
 * znacznik wymaga wcześniejszej oceny prywatności (wydrukowanego kodu nie da się
 * wycofać). Aplikacja niczego z tych tekstów nie wysyła: salon kopiuje je sam.
 *
 * Moduł bez importów klienckich — używa go ekran i testy.
 */
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";

const LINK_PLACEHOLDER = "[link]";
const SUBPROCESSORS_PLACEHOLDER = "[link do /podprocesorzy]";

/** A. Post na Facebooka i Instagrama (wariant „do nas”). */
export const INVITE_POST_TEMPLATE =
  "Od dziś zapisujecie się do nas przez nowy kalendarz: [link]. Widzicie wolne terminy i umawiacie się o każdej porze. Umówione wizyty zostają bez zmian. Pytania? Piszcie śmiało.";

/** B. Zdanie kartki — to samo w tekście do skopiowania i na kartkach do druku (PDF). */
export const INVITE_CARD_SENTENCE = "Umów kolejną wizytę — zeskanuj kod telefonem.";

/** B. Kartka przy lustrze albo w recepcji: zdanie, pusta linia i link (dla tych, które nie skanują kodów). */
export const INVITE_CARD_TEMPLATE = `${INVITE_CARD_SENTENCE}\n\n[link]`;

/**
 * D. Zdanie do informacji o przetwarzaniu danych salonu. Zależy od załącznika A
 * do DPA: zmiana podprocesorów (np. dostawcy e-maili albo miejsca przechowywania)
 * wymaga przeglądu tego zdania przez Ryana.
 */
export const PRIVACY_SENTENCE_TEMPLATE =
  "Dane naszych klientek i klientów (imię, nazwisko, telefon, e-mail, terminy i historia wizyt, notatki, a za zgodą klienta także informacje o alergiach) przechowujemy w aplikacji do rezerwacji MyHelper. Jej dostawca przetwarza te dane wyłącznie w naszym imieniu, na podstawie umowy powierzenia, i nie używa ich do własnych celów. Dane są przechowywane w Polsce (Google Cloud, Warszawa). E-maile wysyłane z aplikacji obsługuje firma Resend z USA, na podstawie decyzji Komisji Europejskiej o odpowiednim stopniu ochrony danych (EU-U.S. Data Privacy Framework). Pełna lista firm, które pomagają dostawcy aplikacji: [link do /podprocesorzy].";

/** Stały tekst nad zdaniem D (bez kopiowania). */
export const PRIVACY_SENTENCE_INTRO =
  "To zdanie dopisz do swojej informacji o przetwarzaniu danych (klauzuli RODO). Nie zastępuje ono całej klauzuli.";

/** Wstawia wartość dosłownie (bez wzorców zamiany `$&`, `$1` z String.replace). */
function fill(template: string, placeholder: string, value: string): string {
  return template.split(placeholder).join(value);
}

/** Tekst A z pełnym krótkim adresem salonu. */
export function invitePostText(url: string): string {
  return fill(INVITE_POST_TEMPLATE, LINK_PLACEHOLDER, url);
}

/** Tekst B z pełnym krótkim adresem salonu. */
export function inviteCardText(url: string): string {
  return fill(INVITE_CARD_TEMPLATE, LINK_PLACEHOLDER, url);
}

/** Tekst D z bezwzględnym adresem listy podprocesorów (ścieżka z rejestru dokumentów prawnych). */
export function privacySentenceText(origin: string): string {
  const href = `${origin.replace(/\/+$/, "")}${LEGAL_DOCUMENTS.subprocessors.href}`;
  return fill(PRIVACY_SENTENCE_TEMPLATE, SUBPROCESSORS_PLACEHOLDER, href);
}

// ── Teksty ekranu ────────────────────────────────────────────────────────────

/** Nagłówek sekcji na kroku 6 (wynik importu). */
export const INVITE_HEADING_RESULT = "Teraz zaproś klientki";

/** Nagłówek sekcji na stronie importu (także tekst rozwijanego nagłówka). */
export const INVITE_HEADING_PAGE = "Zaproszenia i wizytówka";

export const INVITE_INTRO_RESULT =
  "Klientki są już w kartotece. Teraz daj im znać, gdzie mogą się zapisywać. Nie wysyłamy klientkom zaproszeń w Twoim imieniu: skopiuj tekst i wklej go tam, gdzie chcesz.";

/** Na stronie importu bez zdania o kartotece — prawdziwego tylko zaraz po imporcie. */
export const INVITE_INTRO_PAGE =
  "Daj klientkom znać, gdzie mogą się zapisywać. Nie wysyłamy klientkom zaproszeń w Twoim imieniu: skopiuj tekst i wklej go tam, gdzie chcesz.";

export const INVITE_LINK_TITLE = "Twój link i kod QR";
export const INVITE_LINK_LABEL = "Link do wizytówki";
export const INVITE_LINK_CHECK_TEXT =
  "Zanim wyślesz link, otwórz go i sprawdź, czy widać Twoje usługi i wolne terminy.";

export const INVITE_POST_TITLE = "Post na Facebooka i Instagrama";
export const INVITE_CARD_TITLE = "Kartka przy lustrze albo w recepcji";
export const INVITE_CARD_HINT =
  "Wydrukuj to zdanie razem z kodem QR — przycisk „Pobierz kod QR” jest wyżej.";

/** Kartki do druku: jedna strona A4 z czterema kartkami A6 (tekst B, kod QR, link). */
export const INVITE_CARD_PDF_LABEL = "Pobierz kartki do druku (PDF)";
export const INVITE_CARD_PDF_HINT = "Cztery kartki na jednej stronie A4 — wytnij je wzdłuż linii.";
export const INVITE_CARD_PDF_ERROR = "Nie udało się przygotować kartek do druku. Spróbuj ponownie.";

export const INVITE_PRIVACY_TITLE = "Zdanie do Twojej klauzuli RODO";

export const INVITE_WEEK_TITLE = "Twój tydzień przeprowadzki";
export const INVITE_WEEK_STEPS = [
  "Dzień 1: przenieś klientki i pobierz kod QR.",
  "Dzień 1–2: wrzuć post i postaw kartkę z kodem przy lustrze.",
  "Dni 2–7: pokaż kod albo daj link każdej klientce, która przyjdzie na wizytę.",
  "Booksy zostaw włączone, dopóki nie odbędą się wizyty, które są tam już umówione.",
] as const;

export const INVITE_COPIED_TEXT = "Skopiowano";
export const INVITE_COPY_ERROR_TEXT = "Nie udało się skopiować. Tekst jest zaznaczony, skopiuj go ręcznie.";

export const INVITE_NO_SLUG_TEXT =
  "Twoja wizytówka nie ma jeszcze adresu. Ustaw go, a pokażemy tu link, kod QR i gotowy post.";
export const INVITE_SET_SLUG_LABEL = "Ustaw adres wizytówki";

export const INVITE_LOAD_ERROR_TEXT = "Nie udało się wczytać Twojego linku. Odśwież stronę.";

/**
 * Panel tylko do odczytu — tekst dla właścicielki. Nie `ONLINE_BOOKING_UNAVAILABLE_MESSAGE`:
 * tamta stała mówi do klientki. Bez wezwania do zakupu (zakup bywa zamknięty;
 * baner panelu to obsługuje).
 */
export const INVITE_READ_ONLY_MESSAGE =
  "Rezerwacje online są wstrzymane, dopóki panel jest w trybie tylko do odczytu, więc nie pokazujemy zaproszeń. Wrócą tu, gdy panel znów będzie w pełni dostępny.";
