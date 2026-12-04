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

/** Limity pól importu (sekcja 6 spec). */
export const IMPORT_LIMITS = {
  maxRows: 2000,
  nameMaxLength: 200,
  notesMaxLength: 1000,
  emailMaxLength: 254,
} as const;

export interface ImportPhone {
  /** Numer w E.164: polski jako +48 i 9 cyfr, zagraniczny jako + i cyfry. */
  e164: string;
  /** true dla numeru spoza Polski (uwaga „numer zagraniczny”). */
  foreign: boolean;
}

// Znaki niewidoczne (miękki dywiz, zero-width, BOM).
const INVISIBLE = /[\u{ad}\u{200b}-\u{200d}\u{2060}\u{feff}]/gu;

// Separatory usuwane z numeru: białe znaki (też twarda spacja), znaki
// niewidoczne, kropki, nawiasy, myślniki ASCII i typograficzne.
const PHONE_SEPARATORS =
  /[\s\u{a0}\u{ad}\u{200b}-\u{200d}\u{2060}\u{feff}.()\u{2010}-\u{2015}\u{2212}-]/gu;

/**
 * Normalizuje numer z pliku importu.
 *
 * - 9 cyfr → +48 i 9 cyfr;
 * - „48”, „0048” albo „+48” + 9 cyfr → +48 i 9 cyfr;
 * - inny numer z „+” albo „00” i 7–15 cyframi (bez zera na początku)
 *   → E.164 („+” i cyfry), `foreign: true`;
 * - wszystko inne (litery, kilka numerów, polski numer złej długości) → null.
 */
export function normalizeImportPhone(raw: string | null | undefined): ImportPhone | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(PHONE_SEPARATORS, "");
  if (cleaned === "") return null;

  if (/^\d{9}$/.test(cleaned)) return { e164: `+48${cleaned}`, foreign: false };

  const pl = /^(?:\+48|0048|48)(\d{9})$/.exec(cleaned);
  if (pl?.[1]) return { e164: `+48${pl[1]}`, foreign: false };

  const intl = /^(?:\+|00)(\d{7,15})$/.exec(cleaned);
  const digits = intl?.[1];
  if (digits) {
    // Kierunkowy nie zaczyna się od 0; „+48” z inną liczbą cyfr niż 9
    // to uszkodzony numer polski, nie zagraniczny.
    if (digits.startsWith("0") || digits.startsWith("48")) return null;
    return { e164: `+${digits}`, foreign: true };
  }
  return null;
}

/** Ten sam test formatu co pole e-mail formularza klientki (api-validation.ts). */
const emailFormat = z.string().email();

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

/** true, gdy tekst zawiera którykolwiek rdzeń z `HEALTH_TERM_STEMS`. */
export function containsHealthTerm(text: string | null | undefined): boolean {
  if (typeof text !== "string" || text === "") return false;
  const folded = foldForMatch(text);
  return HEALTH_TERM_STEMS.some((stem) => folded.includes(stem));
}
