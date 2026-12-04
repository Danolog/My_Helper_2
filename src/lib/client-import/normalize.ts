/**
 * Import klientek — normalizacja pól i filtr słów o zdrowiu.
 *
 * Czyste funkcje bez I/O: wołają je i podgląd w przeglądarce, i serwer
 * (POST /api/clients/import), żeby obie strony liczyły te same klucze
 * duplikatów i odrzucały te same notatki (spec „Przeprowadzka”, sekcje 5, 7,
 * 10; decyzje Ethana E-2 i E-7).
 *
 * `normalizePolishPhoneNumber` z `@/lib/phone` zostaje bez zmian (SMS i Zod);
 * import ma własną, szerszą funkcję `normalizeImportPhone`.
 */
import { z } from "zod";
import { normalizeImportPhone, type ImportPhone } from "@/lib/phone";

export { normalizeImportPhone, type ImportPhone };

/**
 * Limity importu (sekcja 6 spec). Jedno źródło dla serwera i tekstów ekranu
 * (`review-texts.ts`), żeby komunikat zawsze podawał tę samą liczbę, którą
 * sprawdza serwer (recenzja #693, Leo N-2).
 */
export const IMPORT_LIMITS = {
  maxRows: 2000,
  nameMaxLength: 200,
  notesMaxLength: 1000,
  emailMaxLength: 254,
  /** Najwięcej kart w salonie po imporcie (serwer: `SALON_CLIENT_LIMIT`). */
  salonMaxClients: 2000,
  /** Importy na salon w ostatnich 24 h (serwer: `IMPORT_DAILY_LIMIT`). */
  dailyImports: 10,
} as const;

// Znaki niewidoczne (miękki dywiz, zero-width, BOM).
const INVISIBLE = /[\u{ad}\u{200b}-\u{200d}\u{2060}\u{feff}]/gu;

/** Ten sam test formatu co pole e-mail formularza klientki (api-validation.ts). */
const emailFormat = z.email();

/**
 * E-mail z pliku: przycięty, małymi literami, sprawdzony formatem.
 * Pusty albo błędny → null (wiersz nie jest przez to odrzucany).
 */
export function normalizeImportEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const email = stripInvisible(raw).trim().toLowerCase();
  if (email === "" || email.length > IMPORT_LIMITS.emailMaxLength) return null;
  return emailFormat.safeParse(email).success ? email : null;
}

/**
 * Klucz duplikatu dla e-maila z kartoteki: przycięty, małymi literami, bez
 * sprawdzania formatu (stara karta może mieć adres, którego import by nie
 * przyjął, a i tak trzeba ją rozpoznać jako duplikat).
 */
export function emailDedupKey(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const key = stripInvisible(raw).trim().toLowerCase();
  return key === "" ? null : key;
}

/** Klucz duplikatu dla telefonu: E.164 z `normalizeImportPhone` albo null. */
export function phoneDedupKey(raw: string | null | undefined): string | null {
  return normalizeImportPhone(raw)?.e164 ?? null;
}

/** Klucze duplikatów kartoteki salonu (oba zbiory już znormalizowane). */
export interface ExistingClientKeys {
  phones: ReadonlySet<string>;
  emails: ReadonlySet<string>;
}

/**
 * Buduje klucze duplikatów z telefonów i e-maili kartoteki. Serwer woła to na
 * wierszach salonu; GET .../import/keys zwraca wynik (tylko klucze) do podglądu.
 */
export function buildExistingClientKeys(
  records: ReadonlyArray<{ phone?: string | null; email?: string | null }>
): ExistingClientKeys {
  const phones = new Set<string>();
  const emails = new Set<string>();
  for (const r of records) {
    const p = phoneDedupKey(r.phone);
    if (p) phones.add(p);
    const e = emailDedupKey(r.email);
    if (e) emails.add(e);
  }
  return { phones, emails };
}

function stripInvisible(s: string): string {
  return s.replace(INVISIBLE, "");
}

/**
 * Tekst do porównań: małe litery, bez polskich znaków (także „ł”), bez znaków
 * niewidocznych. „Łuszczyca, CIĄŻA” → „luszczyca, ciaza”.
 */
export function foldForMatch(s: string): string {
  return stripInvisible(s)
    .normalize("NFKD")
    .replace(/[\u{300}-\u{36f}]/gu, "")
    .toLowerCase()
    .replace(/ł/g, "l");
}

/**
 * Rdzenie słów o zdrowiu (sekcja 7 spec, lista poszerzona przez Ryana, R-4).
 * Porównanie po `foldForMatch`, jako podciąg — zachowawczo: „lek” trafia też
 * w „Aleksandra” i „lekko”. Tracimy wtedy notatkę, nie klientkę; zawężenie
 * listy to decyzja Sophii z Ryanem po pierwszych danych z bety.
 */
export const HEALTH_TERM_STEMS = [
  "alerg", "uczul", "astm", "cukrzy", "ciaz", "lek", "chorob", "epilep",
  "przeciwwskaz", "zdrow", "insulin", "karmi", "cisnien", "serc", "tarczyc",
  "nowotw", "onkolog", "chemio", "hormon", "luszczy", "atop", "egzem",
  "tradzik", "rozrusznik", "zakrzep", "zylak", "opryszcz", "grzybic",
  "depres", "operac", "antybiot", "izotek", "retino", "uraz", "zlaman",
] as const;

/**
 * Klucz „ta sama osoba bez kontaktu” (decyzja Ethana „Duplikaty bez kontaktu”):
 * imię i nazwisko po `foldForMatch` (małe litery, bez polskich znaków i znaków
 * niewidocznych), białe znaki zwinięte do jednej spacji, przycięte. Ta sama
 * funkcja liczy klucz wiersza pliku i karty z kartoteki. Bez zamiany kolejności
 * imienia i nazwiska, bez dopasowania przybliżonego. Puste imię i nazwisko → null.
 *
 * Klucz istnieje tylko na serwerze (w transakcji importu) i w podglądzie pliku
 * (uwaga `possibleDuplicate`); nie wychodzi z serwera ani nie trafia do logów.
 */
export function contactlessNameKey(
  firstName: string | null | undefined,
  lastName: string | null | undefined
): string | null {
  const part = (s: string | null | undefined) =>
    typeof s === "string" ? foldForMatch(s).replace(/\s+/g, " ").trim() : "";
  const key = `${part(firstName)} ${part(lastName)}`.trim();
  return key === "" ? null : key;
}

/** true, gdy tekst zawiera którykolwiek rdzeń z `HEALTH_TERM_STEMS`. */
export function containsHealthTerm(text: string | null | undefined): boolean {
  if (typeof text !== "string" || text === "") return false;
  const folded = foldForMatch(text);
  return HEALTH_TERM_STEMS.some((stem) => folded.includes(stem));
}
