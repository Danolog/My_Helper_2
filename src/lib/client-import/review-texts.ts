/**
 * Import klientek — teksty kroków 4–6 (podgląd, oświadczenia, wynik)
 * i historii importów. Spec „Przeprowadzka”, sekcje 3, 5, 7, 10 i 13.
 *
 * Brzmienia dosłownie ze spec: oświadczenia z kroku 5 (R-4, Ryan), zdanie
 * o zgodach, zdanie o alergiach (sekcja 7 pkt 4) i uwaga o notatce
 * (sekcja 7 pkt 3). Pozostałe teksty to wersja robocza do przeglądu Mili.
 *
 * Moduł czyta też serwer (`IMPORT_STATEMENT_VERSION`), więc bez importów
 * klienckich i bez czytników.
 */
import { pluralPl } from "@/lib/dashboard-first-steps";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import type { ImportRowError, ImportRowWarning } from "./rows";
import { DPA_REQUIRED_TEXT } from "./texts";

/**
 * Wersja brzmienia oświadczeń z kroku 5. JEDNA stała dla ekranu i serwera:
 * `POST /api/clients/import` przyjmuje tylko ją (inna → 400), więc wiersz
 * `client_imports.statement_version` wskazuje brzmienie, które właścicielka
 * naprawdę zaznaczyła (recenzja #691, Ryan). Zmiana któregokolwiek tekstu
 * `*_STATEMENT_TEXT` = nowa wersja.
 */
export const IMPORT_STATEMENT_VERSION = "oswiadczenia-2026-12-04";

/** Oświadczenie 1 — zawsze (R-4). */
export const CLIENTS_STATEMENT_TEXT =
  "Dodaję tylko osoby, które są klientami mojego salonu. Mój salon zebrał ich dane przy obsłudze wizyt i używam ich w tym samym celu.";

/** Oświadczenie 2 — tylko gdy zmapowano Notatkę (R-4). */
export const NOTES_STATEMENT_TEXT =
  "Notatki nie zawierają informacji o zdrowiu, np. o alergiach, chorobach, lekach, ciąży ani przeciwwskazaniach do zabiegów.";

/** Stały tekst pod oświadczeniami (sekcja 3, krok 5). */
export const CONSENTS_NOT_TRANSFERRED_TEXT =
  "Zgody na SMS-y i e-maile reklamowe nie przenoszą się z importem. Zapisz zgodę w karcie klientki dopiero wtedy, gdy ona sama jej udzieli.";

/** Ekran wyniku (sekcja 7 pkt 4, brzmienie zatwierdzone przez Ryana). */
export const ALLERGIES_LATER_TEXT = "Alergie uzupełnisz przy wizycie, po zgodzie klientki.";

/** „1 klientka”, „3 klientki”, „5 klientek”. */
export function clientsCount(n: number): string {
  return `${n} ${pluralPl(n, "klientka", "klientki", "klientek")}`;
}

/** Biernik: „1 klientkę”, „3 klientki”, „5 klientek” (dodaliśmy, usunęliśmy). */
export function clientsCountAcc(n: number): string {
  return `${n} ${pluralPl(n, "klientkę", "klientki", "klientek")}`;
}

/** Przycisk kroku 5: „Dodaj 1 klientkę”, „Dodaj 184 klientki”, „Dodaj 5 klientek”. */
export function addClientsLabel(n: number): string {
  return `Dodaj ${clientsCountAcc(n)}`;
}

// ── Krok 4: podgląd ──────────────────────────────────────────────────────────

/** Cztery grupy podglądu (spec sekcja 3, krok 4). Do importu idą tylko ready i warning. */
export type PreviewGroup = "ready" | "warning" | "duplicate" | "invalid";

export const PREVIEW_GROUP_ORDER: readonly PreviewGroup[] = ["ready", "warning", "duplicate", "invalid"];

export const PREVIEW_GROUP_LABELS: Record<PreviewGroup, string> = {
  ready: "Gotowe",
  warning: "Z uwagą",
  duplicate: "Duplikaty",
  invalid: "Do poprawy",
};

export const PREVIEW_GROUP_HINTS: Record<PreviewGroup, string> = {
  ready: "Te klientki dodamy.",
  warning: "Te klientki też dodamy. Sprawdź uwagi.",
  duplicate: "Tych klientek nie dodamy: są już w kartotece albo powtarzają się w pliku.",
  invalid:
    "Tych wierszy nie dodamy. Popraw je w pliku i wczytaj go jeszcze raz — dodane już klientki wrócą jako duplikaty.",
};

/** Powody „Do poprawy” (kody z `classifyImportRows`, bez wartości z pliku). */
export const ROW_ERROR_TEXTS: Record<ImportRowError, string> = {
  missingFirstName: "brak imienia",
  firstNameTooLong: "imię dłuższe niż 200 znaków",
  lastNameTooLong: "nazwisko dłuższe niż 200 znaków",
  unreadablePhone: "nieczytelny numer i brak poprawnego e-maila",
  notesTooLong: "notatka dłuższa niż 1000 znaków",
};

/** Uwagi przy wierszach „Z uwagą”. */
export const ROW_WARNING_TEXTS: Record<ImportRowWarning, string> = {
  foreignPhone: "numer zagraniczny",
  noLastName: "bez nazwiska",
  phoneSkipped: "nieczytelny numer — zapiszemy sam e-mail",
  emailSkipped: "e-mail pominięty",
  noContact: "brak telefonu i e-maila",
  notesHealthSkipped: "notatka pominięta — może zawierać informację o zdrowiu",
  notesTruncated: "notatka skrócona do 1000 znaków",
  possibleDuplicate: "możliwy duplikat",
};

export const DUPLICATE_EXISTING_TEXT = "już w kartotece";

export function duplicateInFileText(row: number | null): string {
  return row === null ? "duplikat w pliku" : `duplikat w pliku (jak wiersz ${row})`;
}

/** Numer wiersza w pliku na liście podglądu i wyniku. */
export function rowLabel(row: number): string {
  return `Wiersz ${row}`;
}

export const VCARD_SELECT_HINT =
  "Kontakty z telefonu są odznaczone. Zaznacz tylko klientki salonu — dodamy wyłącznie zaznaczone.";

// ── Krok 6: błędy zapisu (po polu `code` z odpowiedzi serwera) ─────────────

export const SUBMIT_ERROR_TEXTS = {
  DPA_REQUIRED: DPA_REQUIRED_TEXT,
  SALON_READ_ONLY:
    "Panel jest w trybie tylko do odczytu, więc teraz nie dodasz klientek. Nic nie zostało zapisane.",
  CLIENT_LIMIT: `Po tym imporcie salon miałby ponad 2000 klientek, a tyle na razie mieści kartoteka. Nic nie zostało zapisane. Napisz do nas na ${SUPPORT_CONTACT}.`,
  IMPORT_BUSY: "Trwa inny import albo cofnięcie importu. Nic nie zostało zapisane. Spróbuj ponownie za chwilę.",
  PAYLOAD_TOO_LARGE:
    "Lista jest za duża, żeby wysłać ją naraz. Nic nie zostało zapisane. Podziel plik na mniejsze części i dodaj je po kolei.",
  IMPORT_DAILY_LIMIT:
    "Dzisiaj zrobiono już 10 importów — to limit na dobę. Nic nie zostało zapisane. Spróbuj ponownie jutro.",
  INVALID_IMPORT: "Serwer nie przyjął listy. Nic nie zostało zapisane.",
  UNAUTHORIZED: "Sesja wygasła. Zaloguj się ponownie i dodaj listę jeszcze raz.",
  FORBIDDEN: "Klientki może przenieść tylko właścicielka salonu.",
  NETWORK:
    "Nie udało się połączyć z serwerem. Sprawdź internet i spróbuj ponownie — klientki nie zostaną dodane dwa razy.",
  SERVER: "Nie udało się zapisać importu. Nic nie zostało dodane. Spróbuj ponownie.",
} as const;

export type SubmitErrorKind = keyof typeof SUBMIT_ERROR_TEXTS;

/** „Spróbuj ponownie za ok. N s” przy `Retry-After`. */
export function retryAfterText(seconds: number | null): string | null {
  if (seconds === null || seconds <= 0) return null;
  if (seconds < 120) return `Spróbuj ponownie za ok. ${seconds} s.`;
  if (seconds < 7200) return `Spróbuj ponownie za ok. ${Math.ceil(seconds / 60)} min.`;
  return `Spróbuj ponownie za ok. ${Math.ceil(seconds / 3600)} godz.`;
}

/** Kody pozycji 400 `INVALID_IMPORT` (`ImportIssueCode` serwera). */
export const ISSUE_CODE_TEXTS: Record<string, string> = {
  UNKNOWN_FIELD: "nieznane pole",
  TOO_LONG: "za długa wartość",
  TOO_MANY_ROWS: "ponad 2000 wierszy",
  MISSING: "brak wartości",
  INVALID: "niedozwolony znak albo nieprawidłowa wartość",
  ROWS_TOTAL_TOO_SMALL: "niezgodna liczba wierszy",
  NOTES_WITHOUT_STATEMENT: "notatka bez oświadczenia",
};

export const ISSUE_FIELD_LABELS: Record<string, string> = {
  firstName: "imię",
  lastName: "nazwisko",
  phone: "telefon",
  email: "e-mail",
  notes: "notatka",
};

// ── Krok 6: wynik ────────────────────────────────────────────────────────────

export function addedHeading(n: number): string {
  return n === 0 ? "Nie dodaliśmy żadnej klientki" : `Dodaliśmy ${clientsCountAcc(n)}`;
}

export const REPLAYED_TEXT =
  "Ten import był już zapisany wcześniej, więc nic nie dodaliśmy drugi raz. Liczby poniżej dotyczą tamtego zapisu.";

export function replayedRevertedText(revertedAt: string): string {
  return `Ten import był już zapisany i został cofnięty ${formatImportDate(revertedAt)}. Nic nie dodaliśmy. Jeśli chcesz dodać te klientki, wczytaj listę jeszcze raz.`;
}

/** Kody odrzuconych wierszy z odpowiedzi 200 (`rejectedRows`) — te same co w podglądzie. */
export function rejectedRowText(code: string): string {
  return (ROW_ERROR_TEXTS as Record<string, string>)[code] ?? "nieprawidłowe dane";
}

// ── Historia i cofnięcie (sekcja 13) ─────────────────────────────────────────

export const IMPORT_SOURCE_LABELS: Record<string, string> = {
  csv: "Plik CSV",
  xlsx: "Arkusz Excel",
  vcf: "Kontakty z telefonu",
  paste: "Wklejona lista",
};

export function revertConfirmText(added: number): string {
  return `Usuniemy klientki dodane tym importem (${added}). Klientki, które mają już wizyty albo inne dane, zostaną w kartotece. Twoje zmiany w usuwanych kartach też znikną.`;
}

export function revertDoneText(reverted: number, kept: number): string {
  const base = `Cofnęliśmy import: usunęliśmy ${clientsCountAcc(reverted)}.`;
  if (kept === 0) return base;
  return `${base} ${clientsCount(kept)} ${pluralPl(kept, "zostaje", "zostają", "zostaje")} w kartotece, bo ${pluralPl(kept, "ma", "mają", "ma")} wizyty albo inne dane.`;
}

export const REVERT_ERROR_TEXTS = {
  ALREADY_REVERTED: "Ten import został już cofnięty.",
  REVERT_EXPIRED: "Minęło 7 dni od importu, więc nie można go już cofnąć.",
  IMPORT_BUSY: "Trwa import albo inne cofnięcie. Nic nie zostało usunięte. Spróbuj ponownie za chwilę.",
  IMPORT_NOT_FOUND: "Nie znaleźliśmy tego importu. Odśwież stronę.",
  UNAUTHORIZED: "Sesja wygasła. Zaloguj się ponownie.",
  FORBIDDEN: "Import może cofnąć tylko właścicielka salonu.",
  NETWORK: "Nie udało się połączyć z serwerem. Sprawdź internet i spróbuj ponownie.",
  SERVER: "Nie udało się cofnąć importu. Nic nie zostało usunięte. Spróbuj ponownie.",
} as const;

export type RevertErrorKind = keyof typeof REVERT_ERROR_TEXTS;

export const HISTORY_ERROR_TEXT = "Nie udało się wczytać historii importów.";
export const HISTORY_EMPTY_TEXT = "Nie ma jeszcze żadnego importu.";

/** Data dla salonu (czas polski), np. „4 grudnia 2026”. */
export function formatImportDate(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return date.toLocaleDateString("pl-PL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Warsaw",
  });
}
