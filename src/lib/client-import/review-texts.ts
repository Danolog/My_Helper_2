/**
 * Import klientek — teksty kroków 4–6 (podgląd, oświadczenia, wynik)
 * i historii importów. Spec „Przeprowadzka”, sekcje 3, 5, 7, 10 i 13.
 *
 * Brzmienia dosłownie ze spec: oświadczenia z kroku 5 (R-4, Ryan), zdanie
 * o zgodach, zdanie o alergiach (sekcja 7 pkt 4) i uwaga o notatce
 * (sekcja 7 pkt 3). Pozostałe teksty to wersja robocza do przeglądu Mili.
 *
 * Moduł czyta też serwer (`IMPORT_STATEMENT_VERSION`), więc bez importów
 * klienckich i bez czytników. Liczby limitów bierzemy z `IMPORT_LIMITS`
 * (te same stałe sprawdza serwer), nie wpisujemy ich w tekst.
 *
 * Brzmienie oświadczeń jest związane z wersją testem
 * `__tests__/lib/client-import-review-texts.test.ts` (skrót tekstów
 * zapisany przy wersji): zmiana tekstu bez nowej wersji = czerwony test.
 */
import { pluralPl } from "@/lib/dashboard-first-steps";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { IMPORT_LIMITS } from "./normalize";
import type { ImportRowError, ImportRowWarning } from "./rows";
import { DPA_REQUIRED_TEXT } from "./texts";

/**
 * Wersja brzmienia oświadczeń z kroku 5. JEDNA stała dla ekranu i serwera:
 * `POST /api/clients/import` przyjmuje tylko ją (inna → 400), więc wiersz
 * `client_imports.statement_version` wskazuje brzmienie, które właścicielka
 * naprawdę zaznaczyła (recenzja #691, Ryan). Zmiana któregokolwiek tekstu
 * `*_STATEMENT_TEXT` albo `CONSENTS_NOT_TRANSFERRED_TEXT` = nowa wersja
 * i nowy skrót w teście wiążącym (recenzja #693, Ryan N-1).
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

/** „1 import”, „3 importy”, „10 importów”. */
export function importsCount(n: number): string {
  return `${n} ${pluralPl(n, "import", "importy", "importów")}`;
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

// ── Krok 4: klucze kartoteki niedostępne (odświeżenie po zapisie albo cofnięciu) ──

/** Podgląd czeka na świeże klucze kartoteki (`GET …/import/keys`). */
export const KEYS_CHECKING_TEXT = "Sprawdzamy kartotekę…";

/**
 * Klucze kartoteki się nie wczytały: nie pokazujemy podglądu z pustą kartoteką.
 * Bez „spróbuj ponownie” — pod tekstem stoi przycisk o tej nazwie (recenzja #694, Mila).
 */
export const KEYS_ERROR_TEXT =
  "Nie udało się sprawdzić kartoteki, więc nie wiemy, które klientki już w niej są. Wczytana lista czeka — nie musisz jej wczytywać od nowa.";

// ── Krok 6: błędy zapisu (po polu `code` z odpowiedzi serwera) ─────────────

/**
 * Teksty bez zdania „spróbuj ponownie za…”: przy kodach z czekaniem dokleja je
 * `submitErrorText` (z `Retry-After` albo stałe), żeby nie było go dwa razy.
 */
export const SUBMIT_ERROR_TEXTS = {
  DPA_REQUIRED: DPA_REQUIRED_TEXT,
  SALON_READ_ONLY:
    "Panel jest w trybie tylko do odczytu, więc teraz nie dodasz klientek. Nic nie zostało zapisane.",
  CLIENT_LIMIT: `Po tym imporcie salon miałby ponad ${IMPORT_LIMITS.salonMaxClients} klientek, a tyle na razie mieści kartoteka. Nic nie zostało zapisane. Napisz do nas na ${SUPPORT_CONTACT}.`,
  IMPORT_BUSY: "Trwa inny import albo cofnięcie importu. Nic nie zostało zapisane.",
  PAYLOAD_TOO_LARGE:
    "Lista jest za duża, żeby wysłać ją naraz. Nic nie zostało zapisane. Podziel plik na mniejsze części i dodaj je po kolei.",
  /** Serwer liczy okno kroczące 24 h, nie dzień kalendarzowy (recenzja #693, Mila U-2). */
  IMPORT_DAILY_LIMIT: `W ciągu ostatniej doby zrobiono już ${importsCount(IMPORT_LIMITS.dailyImports)} — to limit. Nic nie zostało zapisane.`,
  /** 429 bez `code` (np. z proxy): nie wiemy, że to limit dobowy, więc bez liczby. */
  TOO_MANY_REQUESTS: "Za dużo prób naraz. Nic nie zostało zapisane.",
  INVALID_IMPORT: "Serwer nie przyjął listy. Nic nie zostało zapisane.",
  UNAUTHORIZED: "Sesja wygasła. Zaloguj się ponownie i dodaj listę jeszcze raz.",
  FORBIDDEN: "Klientki może przenieść tylko właścicielka salonu.",
  /**
   * Odpowiedź mogła zginąć już po zapisie, więc nie obiecujemy „nic nie dodano”.
   * „»Dodaj« poniżej”: ten sam `clientRequestId` daje powtórkę, nie drugi zapis;
   * „Wróć do podglądu” tworzy nowy identyfikator (recenzja #693, Leo N-1 i Mila
   * U-10; brzmienie: recenzja #694, Mila).
   */
  NETWORK:
    "Połączenie z serwerem zerwało się, więc nie wiemy, czy zapis się udał. Sprawdź internet. Kliknij jeszcze raz »Dodaj« poniżej — nie dodamy nikogo drugi raz.",
  /** 5xx (także z proxy po zatwierdzeniu zapisu) i 200 o niepoprawnym kształcie. */
  SERVER:
    "Serwer nie potwierdził zapisu, więc nie wiemy, czy się udał. Kliknij jeszcze raz »Dodaj« poniżej — nie dodamy nikogo drugi raz.",
} as const;

export type SubmitErrorKind = keyof typeof SUBMIT_ERROR_TEXTS;

/** Zdanie o czekaniu, gdy odpowiedź nie ma `Retry-After`. Tylko kody, przy których czekanie pomaga. */
const SUBMIT_RETRY_FALLBACK: Partial<Record<SubmitErrorKind, string>> = {
  IMPORT_BUSY: "Spróbuj ponownie za chwilę.",
  IMPORT_DAILY_LIMIT: "Spróbuj ponownie później.",
  TOO_MANY_REQUESTS: "Spróbuj ponownie za chwilę.",
};

/**
 * Komunikat błędu zapisu: stały tekst kodu (przy `SALON_READ_ONLY` stały
 * tekst serwera o stanie subskrypcji) i jedno zdanie o czekaniu.
 */
export function submitErrorText(
  kind: SubmitErrorKind,
  retryAfterSeconds: number | null,
  serverMessage: string | null = null
): string {
  const base = kind === "SALON_READ_ONLY" && serverMessage ? serverMessage : SUBMIT_ERROR_TEXTS[kind];
  const fallback = SUBMIT_RETRY_FALLBACK[kind];
  if (fallback === undefined) return base;
  return `${base} ${retryAfterText(retryAfterSeconds) ?? fallback}`;
}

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
  TOO_MANY_ROWS: `ponad ${IMPORT_LIMITS.maxRows} wierszy`,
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
  IMPORT_BUSY: "Trwa import albo inne cofnięcie. Nic nie zostało usunięte.",
  IMPORT_NOT_FOUND: "Nie znaleźliśmy tego importu. Odśwież stronę.",
  UNAUTHORIZED: "Sesja wygasła. Zaloguj się ponownie.",
  FORBIDDEN: "Import może cofnąć tylko właścicielka salonu.",
  NETWORK: "Nie udało się połączyć z serwerem. Sprawdź internet i spróbuj ponownie.",
  SERVER: "Nie udało się cofnąć importu. Nic nie zostało usunięte. Spróbuj ponownie.",
} as const;

export type RevertErrorKind = keyof typeof REVERT_ERROR_TEXTS;

/** Komunikat błędu cofnięcia; przy `IMPORT_BUSY` jedno zdanie o czekaniu (z `Retry-After` albo stałe). */
export function revertErrorText(kind: RevertErrorKind, retryAfterSeconds: number | null): string {
  const base = REVERT_ERROR_TEXTS[kind];
  if (kind !== "IMPORT_BUSY") return base;
  return `${base} ${retryAfterText(retryAfterSeconds) ?? "Spróbuj ponownie za chwilę."}`;
}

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
