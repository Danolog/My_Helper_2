/**
 * Nadpis nadawcy SMS salonu (nazwa widoczna u klientki zamiast numeru):
 * generator propozycji z nazwy salonu i walidator wpisu właściciela. Czyste
 * funkcje, bez zależności serwerowych — ta sama reguła w formularzu i na
 * serwerze.
 *
 * Reguły (specyfikacja SMS przez JustSend, sekcja c):
 * - maks. 11 znaków (JustSend, s. 12, 16, 127), tylko litery A–Z, a–z, cyfry
 *   i pojedyncze spacje w środku; kropki i myślnika nie dopuszczamy, dopóki
 *   próba u dostawcy nie pokaże, że przechodzą;
 * - bez polskich liter — walidator odrzuca, nie poprawia po cichu;
 * - co najmniej jedna litera (nadpis nie może wyglądać na numer telefonu;
 *   JustSend odrzuca taki nadpis kodem `SENDER_MOBILE`);
 * - bez nazw instytucji, banków, operatorów, kurierów, nazwy MyHelper i słów
 *   typowych dla wiadomości systemowych — podszywanie się pod instytucję to
 *   ryzyko dla całego wspólnego konta MyHelper u dostawcy.
 */
import { toGsm7Basic } from "@/lib/sms-text";

/** Maksymalna długość nadpisu (11 znaków GSM-7). */
export const SMS_SENDER_MAX = 11;

/** Słowa ogólne usuwane z propozycji, gdy nazwa salonu jest za długa. */
export const SMS_SENDER_GENERIC_WORDS: readonly string[] = ["salon", "studio", "gabinet", "beauty"];

/** Słowo listy zakazanej w postaci porównywanej: bez ogonków, małe litery. */
function asciiLower(word: string): string {
  return toGsm7Basic(word).toLowerCase();
}

/**
 * Nazwy zakazane jako całe słowo nadpisu (albo cały nadpis bez spacji).
 * Krótkie skróty, które jako fragment innego słowa występują w zwykłych
 * nazwach (np. „zus” w „Zusia”), są tylko tutaj. Zapis z ogonkami,
 * porównanie bez nich.
 */
const FORBIDDEN_WORDS: readonly string[] = [
  // urzędy i instytucje
  "us", "kas", "zus", "krus", "nfz", "sąd", "epuap", "cepik", "straż", "abw", "cba", "uke", "nask", "cert",
  // banki
  "pko", "ing", "bnp", "bos", "citi", "nest", "velo", "getin", "credit", "agricole",
  // operatorzy
  "play", "plus", "orange", "heyah", "nju", "virgin",
  // kurierzy i platformy
  "dpd", "dhl", "gls", "ups", "fedex", "orlen", "paczka", "paczki", "paczkomat",
  // słowa wiadomości systemowych i nadpisy gotowe u dostawcy
  "info", "alert", "kod", "informacja", "komunikat", "promocja", "konkurs", "powiadom", "system", "admin",
].map(asciiLower);

/** Fragmenty zakazane w dowolnym miejscu nadpisu (po usunięciu spacji); zapis z ogonkami, porównanie bez nich. */
const FORBIDDEN_FRAGMENTS: readonly string[] = [
  "myhelper", "justsend", "booksy",
  "bank", "policj", "gov", "mobywatel", "skarbow", "urząd", "komornik", "prokurat", "sms",
  "pkobp", "pekao", "santander", "millennium", "alior", "revolut", "paypal", "przelewy24", "blik",
  "tmobile", "inpost", "poczta", "pocztex", "kurier", "przesyłk", "allegro", "olx",
  "dopłat", "płatnoś", "weryfik",
].map(asciiLower);

/** Cyfry zapisywane zamiast liter (np. „P0LICJA”, „B4NK”) — dwa warianty jedynki. */
const DIGIT_AS_LETTER: ReadonlyArray<Record<string, string>> = [
  { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b" },
  { "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b" },
];

const POLISH_LETTERS = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
const SAFE_CHARS = /^[A-Za-z0-9 ]+$/;
const HAS_LETTER = /[A-Za-z]/;

/** Powód odrzucenia nadpisu. */
export type SmsSenderRejection =
  | "empty"
  | "spacing"
  | "polish_letters"
  | "invalid_chars"
  | "too_long"
  | "no_letter"
  | "forbidden";

export type SmsSenderValidation = { ok: true } | { ok: false; reason: SmsSenderRejection };

/** Warianty słowa do porównania z listami: małe litery i cyfry czytane jak litery. */
function variants(word: string): string[] {
  const lower = word.toLowerCase();
  const mapped = DIGIT_AS_LETTER.map((map) => [...lower].map((c) => map[c] ?? c).join(""));
  return [...new Set([lower, ...mapped])];
}

/** Czy nadpis zawiera nazwę z listy zakazanej (słowo, cały nadpis albo fragment). */
export function isForbiddenSmsSender(sender: string): boolean {
  const words = sender.split(" ").filter(Boolean);
  const joined = words.join("");
  const wholeCandidates = [...words, joined].flatMap(variants);
  if (wholeCandidates.some((w) => FORBIDDEN_WORDS.includes(w))) return true;
  return variants(joined).some((v) => FORBIDDEN_FRAGMENTS.some((f) => v.includes(f)));
}

/**
 * Walidacja nadpisu bez poprawiania: długość 1–11, tylko litery A–Z, a–z,
 * cyfry i pojedyncze spacje w środku, co najmniej jedna litera, bez polskich
 * liter, spoza listy zakazanej.
 */
export function validateSmsSender(sender: string): SmsSenderValidation {
  if (sender.length === 0) return { ok: false, reason: "empty" };
  if (sender !== sender.trim() || sender.includes("  ")) return { ok: false, reason: "spacing" };
  if (POLISH_LETTERS.test(sender)) return { ok: false, reason: "polish_letters" };
  if (!SAFE_CHARS.test(sender)) return { ok: false, reason: "invalid_chars" };
  if (sender.length > SMS_SENDER_MAX) return { ok: false, reason: "too_long" };
  if (!HAS_LETTER.test(sender)) return { ok: false, reason: "no_letter" };
  if (isForbiddenSmsSender(sender)) return { ok: false, reason: "forbidden" };
  return { ok: true };
}

/** Zwinięte spacje i trim. */
function collapseSpaces(text: string): string {
  return text.replace(/ +/g, " ").trim();
}

/**
 * Propozycja nadpisu z nazwy salonu albo null (właściciel wpisuje sam).
 * Kolejno: `toGsm7Basic` (ą→a, ł→l), apostrofy usunięte, pozostałe znaki
 * spoza A–Z, a–z, cyfr i spacji → spacja, zwinięte spacje; gdy ponad 11
 * znaków: usunięcie słów ogólnych (jeśli coś zostaje), potem usunięcie
 * spacji, potem obcięcie do 11. Wynik musi przejść `validateSmsSender`.
 */
export function suggestSmsSender(salonName: string | null | undefined): string | null {
  if (!salonName) return null;
  const safe = collapseSpaces(
    toGsm7Basic(salonName)
      .replace(/'/g, "")
      .replace(/[^A-Za-z0-9 ]/g, " ")
  );

  let candidate = safe;
  if (candidate.length > SMS_SENDER_MAX) {
    const withoutGeneric = candidate
      .split(" ")
      .filter((word) => !SMS_SENDER_GENERIC_WORDS.includes(word.toLowerCase()))
      .join(" ");
    if (withoutGeneric) candidate = withoutGeneric;
    if (candidate.length > SMS_SENDER_MAX) candidate = candidate.replace(/ /g, "");
    candidate = candidate.slice(0, SMS_SENDER_MAX).trim();
  }

  return validateSmsSender(candidate).ok ? candidate : null;
}
