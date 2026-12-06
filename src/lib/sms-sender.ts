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
 * Marki i instytucje, których nazwa jest zwykłym słowem. Jako cały nadpis
 * (po usunięciu spacji) zakazane zawsze. Jako słowo nadpisu zakazane, chyba
 * że nadpis zawiera też słowo salonowe z `SMS_SENDER_SALON_WORDS` — „Plus”,
 * „Plus Gsm”, „Orange Pl” to podszycie pod operatora, „Beauty Plus” już nie.
 * Zapis z ogonkami, porównanie bez nich.
 */
const BRAND_WORDS: readonly string[] = [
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
 * Słowa salonowe: ich obecność w nadpisie zdejmuje zakaz słowa-marki
 * z `BRAND_WORDS` („Hair Play”, „Kas Nails”). Porównanie całych słów,
 * małymi literami.
 */
export const SMS_SENDER_SALON_WORDS: readonly string[] = [
  "nails", "nail", "hair", "beauty", "studio", "salon", "spa", "barber", "brow", "lash",
  "makeup", "skin", "gabinet", "kosmetyka", "fryzjer",
];

/**
 * Końcówki doklejane do nazwy operatora albo instytucji („OrangePl”,
 * „PlusGsm”, „VirginMob”). Zakazane tylko w sklejeniu ze słowem z list
 * zakazanych, samodzielnie dozwolone.
 */
const OPERATOR_SUFFIXES: readonly string[] = ["pl", "gsm", "mob", "mobile", "net", "polska", "sms"];

const DIGITS_ONLY = /^[0-9]+$/;

/** Fragment zakazany i miejsca, w których marka sama dzieli się na słowa. */
type ForbiddenFragment = { text: string; splits: ReadonlySet<number> };

/**
 * Fragmenty zakazane w sklejonym nadpisie (spacje usunięte). Spacja w zapisie
 * oznacza granicę słów w samej marce („t mobile”, „m bank”). Wystąpienie
 * fragmentu jest zakazane, gdy:
 * - leży w obrębie jednego słowa („Mbank Hair”, „Superbank”);
 * - zaczyna się na początku słowa i kończy na końcu słowa („M Bank”,
 *   „Tau Ron”);
 * - któraś granica słów w nadpisie wypada tam, gdzie marka dzieli się na
 *   słowa — także gdy początek jest w środku słowa („Xt Mobile”, „Xm Bank”,
 *   „Xmy Helper”).
 * Przez granicę słów niezgodną z marką i bez pełnych słów na obu końcach
 * fragment się nie łapie („Ali Ora” nie zawiera „alior”, „Nails Ms” nie
 * zawiera „sms”). Zapis z ogonkami, porównanie bez nich.
 */
const FORBIDDEN_FRAGMENTS: readonly ForbiddenFragment[] = [
  "my helper", "just send", "booksy",
  "bank", "m bank", "policj", "gov", "m obywatel", "skarbow", "urząd", "komornik", "prokurat", "sms",
  "pko bp", "pekao", "santander", "millennium", "alior", "revolut", "pay pal", "przelewy 24", "blik",
  "t mobile", "in post", "poczta", "pocztex", "kurier", "przesyłk", "allegro", "olx", "vinted", "net flix",
  "tauron", "energa",
  "dopłat", "płatnoś", "weryfik",
].map((entry) => {
  const parts = entry.split(" ").map(asciiLower);
  const splits = new Set<number>();
  let offset = 0;
  for (const part of parts.slice(0, -1)) {
    offset += part.length;
    splits.add(offset);
  }
  return { text: parts.join(""), splits };
});

/**
 * Cyfry i wielkie I zapisywane zamiast liter (np. „P0LICJA”, „B4NK”,
 * „PayPaI”) — dwa warianty jedynki; w drugim także wielkie I czytane jak l
 * (w wielu fontach na telefonach wyglądają tak samo).
 */
const DIGIT_AS_LETTER: ReadonlyArray<Record<string, string>> = [
  { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b" },
  { "0": "o", "1": "l", "I": "l", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b" },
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
 * Warianty słowa do porównania z listami: małe litery i cyfry (oraz wielkie
 * I) czytane jak litery. Mapowanie na oryginalnej wielkości liter, przed
 * zamianą na małe. Stała kolejność i liczba wariantów (bez usuwania
 * powtórzeń), żeby warianty kolejnych słów dało się skleić pozycja po pozycji.
 */
function variants(word: string): string[] {
  const lower = word.toLowerCase();
  const mapped = DIGIT_AS_LETTER.map((map) => [...word].map((c) => map[c] ?? c).join("").toLowerCase());
  return [lower, ...mapped];
}

/**
 * Wynik podziału słowa na dwie części A+B, z których jedna jest z list
 * zakazanych, a druga to cyfry, słowo z list zakazanych albo końcówka
 * operatora („DHL24”, „PKOInfo”, „OrangePl”, „USInfo”):
 * - "forbidden" — jedna część z `FORBIDDEN_WORDS` albo obie ze słów-marek
 *   i `FORBIDDEN_WORDS` (zakaz bezwzględny);
 * - "brand" — część ze słów-marek z cyframi, słowem-marką albo końcówką
 *   (zakaz zdejmuje słowo salonowe, jak dla samego słowa-marki);
 * - null — brak takiego podziału („Zusia”, „Kasia”, „Lipko”).
 */
function gluedMatch(word: string): "forbidden" | "brand" | null {
  let result: "brand" | null = null;
  for (let k = 1; k < word.length; k++) {
    const parts = [word.slice(0, k), word.slice(k)];
    for (const [listed, other] of [parts, [parts[1]!, parts[0]!]]) {
      const isForbidden = FORBIDDEN_WORDS.includes(listed!);
      if (!isForbidden && !BRAND_WORDS.includes(listed!)) continue;
      const otherIsListed = FORBIDDEN_WORDS.includes(other!) || BRAND_WORDS.includes(other!);
      const otherFits = otherIsListed || DIGITS_ONLY.test(other!) || OPERATOR_SUFFIXES.includes(other!);
      if (!otherFits) continue;
      if (isForbidden || FORBIDDEN_WORDS.includes(other!)) return "forbidden";
      result = "brand";
    }
  }
  return result;
}

/**
 * Czy sklejony nadpis zawiera zakazane wystąpienie fragmentu (reguły przy
 * `FORBIDDEN_FRAGMENTS`). Granice to pozycje początków i końców słów
 * w sklejonym tekście.
 */
function containsFragment(joined: string, bounds: ReadonlySet<number>, fragment: ForbiddenFragment): boolean {
  const { text, splits } = fragment;
  for (let start = joined.indexOf(text); start !== -1; start = joined.indexOf(text, start + 1)) {
    const end = start + text.length;
    const inner = [...bounds].filter((b) => b > start && b < end);
    if (inner.length === 0) return true;
    if (bounds.has(start) && bounds.has(end)) return true;
    if (inner.some((b) => splits.has(b - start))) return true;
  }
  return false;
}

/** Czy nadpis zawiera nazwę z listy zakazanej (cały nadpis, słowo albo fragment). */
export function isForbiddenSmsSender(sender: string): boolean {
  const words = sender.split(" ").filter(Boolean);
  const wordVariants = words.map(variants);
  const joinedVariants = (wordVariants[0] ?? []).map((_, i) => wordVariants.map((v) => v[i]!).join(""));

  if (joinedVariants.some((j) => BRAND_WORDS.includes(j) || FORBIDDEN_WORDS.includes(j))) return true;
  if (wordVariants.flat().some((w) => FORBIDDEN_WORDS.includes(w))) return true;

  const hasSalonWord = wordVariants.flat().some((w) => SMS_SENDER_SALON_WORDS.includes(w));
  if (!hasSalonWord && wordVariants.flat().some((w) => BRAND_WORDS.includes(w))) return true;

  const glued = [...wordVariants.flat(), ...joinedVariants].map(gluedMatch);
  if (glued.includes("forbidden")) return true;
  if (!hasSalonWord && glued.includes("brand")) return true;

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
