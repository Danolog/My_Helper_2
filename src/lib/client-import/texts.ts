/**
 * Import klientek — teksty kroków 1–3 (wybór źródła, plik/wklej, dopasowanie
 * kolumn). Spec „Przeprowadzka”, sekcje 2–4 i 7.
 *
 * Brzmienia dosłownie ze spec: wyjaśnienie przy kolumnie zdrowotnej (sekcja 7 pkt 1) i nazwy pól
 * (sekcja 3, krok 3). Komunikaty o umowie powierzenia przeredagowane w #840/#841
 * (akceptacja na ekranie importu zamiast kontaktu z pomocą). Pozostałe teksty (instrukcje źródeł, komunikaty błędów
 * czytników, podpowiedzi przy kolumnach) to wersja robocza do przeglądu Mili.
 *
 * Bez importów czytników: ten moduł ładuje się z ekranem, a czytniki dopiero
 * po wyborze pliku (E-1).
 */
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import type { ColumnReason, ImportField } from "./columns";
import type { ImportReadErrorCode } from "./readers/decode";

/** Nazwy pól na karcie kolumny (spec sekcja 3, krok 3). */
export const FIELD_LABELS: Record<ImportField, string> = {
  firstName: "Imię",
  lastName: "Nazwisko",
  fullName: "Imię i nazwisko",
  phone: "Telefon",
  email: "E-mail",
  notes: "Notatka",
};

export const SKIP_LABEL = "Pomiń";

/**
 * Spec sekcja 3, krok 1 — salon bez zapisanej akceptacji umowy powierzenia.
 * Ten sam tekst wraca z serwera przy 403 `DPA_REQUIRED` (SUBMIT_ERROR_TEXTS), więc
 * nie odsyła do pola „poniżej” — pole akceptacji stoi przy nim tylko na ekranie.
 */
export const DPA_REQUIRED_TEXT =
  "Zanim przeniesiesz klientki, przeczytaj umowę powierzenia danych i zaakceptuj ją.";

/** Salon ma akceptację tylko starszej wersji umowy powierzenia (403 `DPA_REQUIRED`). */
export const DPA_CHANGED_TEXT =
  "Umowa powierzenia danych się zmieniła, a Twoja akceptacja dotyczy starszej wersji. Zanim przeniesiesz klientki, przeczytaj aktualną umowę i zaakceptuj ją ponownie.";

/** Recepcja albo pracownik: umowę w imieniu salonu akceptuje tylko właścicielka. */
export const DPA_OWNER_ONLY_TEXT =
  "Umowę powierzenia może zaakceptować tylko właścicielka salonu. Poproś ją o akceptację, a potem wróć do importu.";

/** Odnośnik do treści umowy (nowa karta). */
export function dpaLinkText(version: string): string {
  return `Umowa powierzenia przetwarzania danych (wersja ${version})`;
}

/** Etykieta pola akceptacji; wersja ta sama, którą formularz wyśle. */
export function dpaCheckboxLabel(version: string): string {
  return `Akceptuję umowę powierzenia przetwarzania danych (wersja ${version})`;
}

/** 409 `DPA_VERSION_MISMATCH`: umowa zmieniła się, gdy ekran był otwarty. */
export const DPA_VERSION_CHANGED_TEXT =
  "Umowa powierzenia zmieniła się, gdy ekran był otwarty. Przeczytaj aktualną wersję i zaakceptuj ją jeszcze raz.";

/** Błąd sieci albo serwera przy zapisie akceptacji. */
export const DPA_ACCEPT_ERROR_TEXT = "Nie udało się zapisać akceptacji. Spróbuj jeszcze raz za chwilę.";

/** Dokumenty nieopublikowane (409 `DPA_NOT_PUBLISHED`) — nie ma wersji do zaakceptowania. */
export const DPA_UNAVAILABLE_TEXT =
  "Treść umowy powierzenia nie jest jeszcze dostępna, więc teraz nie przeniesiesz klientek.";

/** Panel w trybie tylko do odczytu (403 `SALON_READ_ONLY` z GET …/import/keys). */
export const IMPORT_READ_ONLY_TEXT =
  "Panel jest w trybie tylko do odczytu, więc teraz nie przeniesiesz klientek. Wcześniejszy import możesz dalej cofnąć w historii importów poniżej.";

/** Spec sekcja 7 pkt 1 — kolumna zdrowotna, zawsze „Pomiń”. */
export const HEALTH_COLUMN_TEXT =
  "Alergii nie przenosimy. Zapytaj klientkę przy najbliższej wizycie i wpisz je w jej karcie po jej zgodzie.";

export type ImportSourceKind = "booksy" | "sheet" | "contacts" | "paste";

export interface ImportSourceText {
  title: string;
  /** Przycisk na kafelku kroku 1 (recenzja #690, Mila 3.1). */
  action: string;
  /** Nagłówek kroku 2 (recenzja #690, Mila 3.2). */
  inputHeading: string;
  /** 2–3 zdania „jak wyciągnąć listę” (spec sekcja 3, krok 1; treść z sekcji 2). */
  howTo: string;
}

export const SOURCE_TEXTS: Record<ImportSourceKind, ImportSourceText> = {
  booksy: {
    title: "Booksy",
    action: "Przenieś z Booksy",
    inputHeading: "Wybierz plik z Booksy",
    // Eksportu Booksy nie znamy (spec sekcja 2), więc „poszukaj”, nie „pobierz” (recenzja #690, Mila 3.3).
    howTo:
      "W panelu Booksy Biz poszukaj eksportu listy klientów do pliku CSV albo Excel. Najprościej wyślij plik sobie mailem, zapisz go na telefonie i wybierz tutaj. Kolumny dopasujesz w następnym kroku.",
  },
  sheet: {
    title: "Arkusz (Excel, Google)",
    action: "Przenieś z arkusza",
    inputHeading: "Wybierz plik z arkuszem",
    howTo:
      "Zapisz arkusz jako CSV albo XLSX — w Arkuszach Google: Plik → Pobierz. Kolumny mogą być w dowolnej kolejności, dopasujesz je w następnym kroku.",
  },
  contacts: {
    title: "Kontakty z telefonu",
    action: "Przenieś z kontaktów",
    inputHeading: "Wybierz plik z kontaktami",
    howTo:
      "iPhone: w Kontaktach zaznacz osoby i wybierz Udostępnij. Android: Kontakty → Eksportuj do pliku .vcf. Z listy kontaktów wybierzesz potem tylko klientki.",
  },
  paste: {
    title: "Wklej albo wpisz",
    action: "Wklej listę",
    inputHeading: "Wklej listę",
    howTo:
      "Skopiuj kolumny z arkusza albo wpisz listę z zeszytu: jedna klientka w linii, np. „Anna Kowalska; 600 700 800”.",
  },
};

/** Podpowiedź pod kartą kolumny (poza kolumną zdrowotną). */
export const COLUMN_REASON_HINTS: Partial<Record<ColumnReason, string>> = {
  notesOptIn:
    "Notatki są domyślnie pomijane. Jeśli je przeniesiesz, przed zapisem potwierdzisz, że nie ma w nich informacji o zdrowiu.",
  duplicateField: "Te same dane są już w kolumnie wyżej, więc tę pomijamy. Możesz to zmienić.",
  numberNotPhone:
    "To nie wygląda na numery telefonów, więc tę kolumnę pomijamy. Jeśli to telefony, wybierz „Telefon”.",
  // defaultSkip = rozpoznane pole, którego MVP nie przenosi (urodziny, adres); unknown = nagłówka
  // nie rozpoznano (też pusty). Brzmienia: recenzja #698, Mila pyt. 1.
  defaultSkip: "Tych danych nie przenosimy, więc kolumnę pomijamy.",
  unknown:
    "Nie rozpoznaliśmy tej kolumny, więc ją pomijamy. Jeśli to imię, nazwisko, telefon albo e-mail, wybierz pole z listy.",
};

/**
 * Opcja pola zajętego przez inną kolumnę (natywny select nie pozwala stylować
 * opcji, więc powód blokady jest w tekście; recenzja #690, Mila 3.4).
 */
export function takenFieldOptionLabel(field: ImportField, otherColumnTitle: string): string {
  return `${FIELD_LABELS[field]} (już w kolumnie „${otherColumnTitle}”)`;
}

/**
 * Wskaźnik „Krok X z N” w nagłówku kroku (recenzja #690, Mila pkt 2). Przy
 * kontaktach z telefonu kroków jest 5 (bez dopasowania kolumn).
 */
export function stepCounterText(current: number, total: number): string {
  return `Krok ${current} z ${total}`;
}

/** Podpowiedź, gdy właścicielka sama wybrała Notatkę. */
export const NOTES_SELECTED_HINT =
  "Przed zapisem potwierdzisz, że notatki nie zawierają informacji o zdrowiu. Notatki z takimi słowami pominiemy.";

/** Krok 3 bez kolumny z imieniem — przycisk „Dalej” jest nieaktywny. */
export const NAME_COLUMN_REQUIRED_TEXT =
  "Wskaż kolumnę z imieniem albo z imieniem i nazwiskiem.";

export type ImportReadOrigin = "file" | "paste";

const READ_ERROR_TEXTS: Record<ImportReadErrorCode, string> = {
  FILE_TOO_LARGE:
    "Plik jest za duży. CSV i arkusz mogą mieć najwyżej 5 MB, kontakty (.vcf) — 25 MB. Podziel listę na mniejsze pliki.",
  EMPTY_FILE: "Plik jest pusty — nie ma w nim żadnej klientki.",
  TOO_MANY_ROWS: `Jednorazowo przeniesiesz najwyżej 2000 klientek. Podziel listę na mniejsze pliki albo napisz do nas na ${SUPPORT_CONTACT}.`,
  TOO_MANY_COLUMNS:
    "Plik ma ponad 100 kolumn. Zostaw w nim imię, nazwisko, telefon i e-mail, zapisz i wczytaj jeszcze raz.",
  XLSX_TOO_LARGE_UNPACKED:
    "Ten arkusz jest za duży, żeby otworzyć go w przeglądarce. Zapisz go jako CSV i wczytaj jeszcze raz.",
  XLS_NOT_SUPPORTED:
    "Nie możemy otworzyć tego pliku: to stary format Excela (.xls) albo plik chroniony hasłem. Otwórz go w Excelu, usuń hasło, jeśli jest, i zapisz jako .xlsx albo CSV.",
  UNSUPPORTED_FORMAT: "Ten rodzaj pliku nie jest obsługiwany. Wybierz plik CSV, XLSX albo kontakty .vcf.",
  CSV_MALFORMED:
    "Nie możemy odczytać tego pliku CSV: w którymś wierszu brakuje cudzysłowu zamykającego. Otwórz plik w arkuszu, zapisz ponownie jako CSV i wczytaj jeszcze raz.",
  UNREADABLE_FILE:
    "Nie udało się odczytać pliku. Sprawdź, czy otwiera się w arkuszu albo w kontaktach, i spróbuj jeszcze raz.",
};

/** Przy „Wklej” część kodów dotyczy tekstu, nie pliku. */
const PASTE_ERROR_TEXTS: Partial<Record<ImportReadErrorCode, string>> = {
  FILE_TOO_LARGE: "Wklejony tekst jest za długi (ponad 5 MB). Wklej listę w kilku częściach.",
  EMPTY_FILE: "Pole jest puste. Wklej listę albo wpisz jedną klientkę w linii.",
  TOO_MANY_COLUMNS: "Wklejony tekst ma ponad 100 kolumn. Skopiuj tylko imię, nazwisko, telefon i e-mail.",
  CSV_MALFORMED:
    "W tekście brakuje cudzysłowu zamykającego. Usuń cudzysłowy albo skopiuj listę z arkusza jeszcze raz.",
  UNREADABLE_FILE: "Nie udało się odczytać tekstu. Skopiuj listę jeszcze raz.",
};

const READ_ERROR_CODES = new Set<string>(Object.keys(READ_ERROR_TEXTS));

/** Kod błędu czytnika z dowolnego wyjątku (inny wyjątek → UNREADABLE_FILE). */
export function readErrorCode(error: unknown): ImportReadErrorCode {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code: unknown }).code
      : undefined;
  return typeof code === "string" && READ_ERROR_CODES.has(code)
    ? (code as ImportReadErrorCode)
    : "UNREADABLE_FILE";
}

/** Tekst dla błędu czytnika. Nigdy nie zawiera wartości z pliku. */
export function readErrorText(error: unknown, origin: ImportReadOrigin = "file"): string {
  const code = readErrorCode(error);
  return (origin === "paste" ? PASTE_ERROR_TEXTS[code] : undefined) ?? READ_ERROR_TEXTS[code];
}
