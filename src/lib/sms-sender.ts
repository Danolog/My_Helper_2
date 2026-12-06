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
 * Nazwy zakazane tylko jako cały nadpis (po usunięciu spacji): marki
 * i instytucje, których nazwa jest zwykłym słowem albo częstą sylabą
 * w nazwach salonów — „Plus” sam jest podszyciem pod operatora, „Beauty Plus”
 * już nie. Zapis z ogonkami, porównanie bez nich.
 */
const FORBIDDEN_WHOLE: readonly string[] = [
  // urzędy i instytucje
  "us", "kas",
  // banki
  "bos", "nest", "velo", "credit",
  // operatorzy
  "play", "plus", "orange", "virgin",
].map(asciiLower);

/**
 * Nazwy zakazane jako całe słowo nadpisu (albo cały nadpis bez spacji).
 * Krótkie skróty, które jako fragment innego słowa występują w zwykłych
 * nazwach (np. „zus” w „Zusia”, „ipko” w „Lipko”), są tylko tutaj. Zapis
 * z ogonkami, porównanie bez nich.
 */
const FORBIDDEN_WORDS: readonly string[] = [
  // urzędy i instytucje
  "zus", "krus", "nfz", "sąd", "epuap", "cepik", "straż", "abw", "cba", "uke", "nask", "cert",
  // banki
  "pko", "ipko", "ing", "bnp", "bps", "citi", "getin", "agricole",
  // operatorzy
  "heyah", "nju",
  // energia
  "pge", "enea",
  // kurierzy i platformy
  "dpd", "dhl", "gls", "ups", "fedex", "orlen", "paczka", "paczki", "paczkomat",
  // słowa wiadomości systemowych i nadpisy gotowe u dostawcy
  "info", "alert", "kod", "informacja", "komunikat", "promocja", "konkurs", "powiadom", "system", "admin",
].map(asciiLower);

/**
 * Fragmenty zakazane w dowolnym miejscu słowa nadpisu. Fragment obejmujący
 * kilka słów łapie się tylko, gdy zaczyna się na początku słowa i kończy na
 * końcu słowa („T Mobile”, „My Helper”), a nie przez granicę słów
 * („Ali Ora” nie zawiera „alior”, „Nails Ms” nie zawiera „sms”). Zapis
 * z ogonkami, porównanie bez nich.
 */
const FORBIDDEN_FRAGMENTS: readonly string[] = [
  "myhelper", "justsend", "booksy",
  "bank", "policj", "gov", "mobywatel", "skarbow", "urząd", "komornik", "prokurat", "sms",
  "pkobp", "pekao", "santander", "millennium", "alior", "revolut", "paypal", "przelewy24", "blik",
  "tmobile", "inpost", "poczta", "pocztex", "kurier", "przesyłk", "allegro", "olx", "vinted", "netflix",
  "tauron", "energa",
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

/**
 * Warianty słowa do porównania z listami: małe litery i cyfry czytane jak
 * litery. Stała kolejność i liczba wariantów (bez usuwania powtórzeń), żeby
 * warianty kolejnych słów dało się skleić pozycja po pozycji.
 */
function variants(word: string): string[] {
  const lower = word.toLowerCase();
  const mapped = DIGIT_AS_LETTER.map((map) => [...lower].map((c) => map[c] ?? c).join(""));
  return [lower, ...mapped];
}

/**
 * Czy fragment występuje w sklejonym nadpisie w dozwolonym ułożeniu: w obrębie
 * jednego słowa albo dokładnie od początku jednego słowa do końca innego.
 * Granice to pozycje początków i końców słów w sklejonym tekście.
 */
function containsFragment(joined: string, bounds: ReadonlySet<number>, fragment: string): boolean {
  for (let start = joined.indexOf(fragment); start !== -1; start = joined.indexOf(fragment, start + 1)) {
    const end = start + fragment.length;
    const crossesWord = [...bounds].some((b) => b > start && b < end);
    if (!crossesWord || (bounds.has(start) && bounds.has(end))) return true;
  }
  return false;
}

/** Czy nadpis zawiera nazwę z listy zakazanej (cały nadpis, słowo albo fragment). */
export function isForbiddenSmsSender(sender: string): boolean {
  const words = sender.split(" ").filter(Boolean);
  const wordVariants = words.map(variants);
  const joinedVariants = (wordVariants[0] ?? []).map((_, i) => wordVariants.map((v) => v[i]!).join(""));

  if (joinedVariants.some((j) => FORBIDDEN_WHOLE.includes(j) || FORBIDDEN_WORDS.includes(j))) return true;
  if (wordVariants.flat().some((w) => FORBIDDEN_WORDS.includes(w))) return true;

  // Wariant ma długość słowa (cyfra zastępuje jedną literę), więc granice są wspólne dla wariantów.
  const bounds = new Set<number>([0]);
  let offset = 0;
  for (const variantsOfWord of wordVariants) {
    offset += variantsOfWord[0]!.length;
    bounds.add(offset);
  }
  return joinedVariants.some((j) => FORBIDDEN_FRAGMENTS.some((f) => containsFragment(j, bounds, f)));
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
