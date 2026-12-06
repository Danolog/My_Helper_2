/**
 * Reguły tekstu SMS — czyste funkcje bez zależności serwerowych (bez bazy,
 * schematu i loggera), więc korzysta z nich i wysyłka przez dostawcę
 * (`src/lib/sms.ts`), i treść SMS składana w przeglądarce do wysłania
 * z telefonu salonu (`src/lib/salon-phone-sms.ts`). Jedno źródło zasad:
 * zamknięty alfabet (podstawowa tabela GSM-7 bez ogonków albo ta sama tabela
 * z polskimi literami), imię klienta bez adresów i cyfr, tekst właściciela
 * salonu bez adresów i z limitem długości.
 *
 * Dwa alfabety, bo koszt jest różny:
 * - "gsm7" — wysyłka przez dostawcę (płatna za segment). Jeden znak spoza
 *   GSM-7 (np. „ą”) przełącza całą wiadomość na UCS-2: segment ma wtedy 70
 *   znaków zamiast 160 (67 zamiast 153 w wiadomości wieloczęściowej), więc
 *   ta sama treść kosztuje zwykle 2–3 razy więcej segmentów.
 * - "polish" — SMS z telefonu salonu: wysyła go telefon salonu w ramach
 *   jego abonamentu, więc polskie litery nic nas nie kosztują, a treść
 *   czyta się naturalnie.
 */

/**
 * Alfabet treści SMS: "gsm7" (dostawca, bez ogonków) albo "polish"
 * (telefon salonu, GSM-7 + polskie litery i typograficzne „”–).
 */
export type SmsAlphabet = "gsm7" | "polish";

/** Podstawowa tabela GSM 03.38 bez znaków sterujących (LF, CR, ESC). */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
);

/**
 * Znaki dopuszczone ponad GSM-7 w alfabecie "polish": polskie litery oraz
 * cudzysłowy „” i półpauza używane w szablonach SMS z telefonu salonu.
 * Zamknięta lista — bez emoji, znaków sterujących kierunkiem tekstu i znaków
 * niewidocznych, które mogłyby ukryć albo odwrócić fragment treści.
 */
const POLISH_EXTRA = new Set("ąćęłńóśźżĄĆĘŁŃÓŚŹŻ„”–");

/** Maksymalna długość nazwy salonu w treści SMS. */
export const SMS_SALON_NAME_MAX = 40;

/**
 * Maksymalna długość imienia klienta w treści SMS. Imię i nazwisko zwykle
 * mieszczą się w tym limicie; dłuższy tekst nie jest skracany, tylko pomijany
 * (patrz `clientNameForSms`).
 */
export const SMS_CLIENT_NAME_MAX = 30;

/** Dowolny znak liczbowy Unicode (cyfry ASCII, pełnoszerokie, indeksy itd.). */
const ANY_NUMBER_CHAR = /\p{N}/u;

/** Cyfra dziesiętna w dowolnym systemie zapisu (ASCII, pełnej szerokości, arabsko-indyjskie itd.). */
const DECIMAL_DIGIT = /\p{Nd}/gu;

/** Najmniejsza liczba cyfr w tekście, przy której tekst może nieść numer telefonu (krajowy ma 9). */
const PHONE_DIGIT_COUNT = 9;

/**
 * Czy tekst może zawierać numer telefonu: po normalizacji NFKD (np. cyfra
 * w kółku albo indeks górny → zwykła cyfra) ma łącznie co najmniej 9 cyfr
 * dziesiętnych w dowolnym systemie zapisu. Liczymy wszystkie cyfry, a nie
 * ciąg, więc numer nie przejdzie rozdzielony dowolnym znakiem („600/700/800”,
 * „600_700_800”, „600a700b800”). Krótkie liczby („Studio 24”) nie są numerem;
 * tekst z kilkoma liczbami, np. z datą i numerem lokalu, jest pomijany.
 */
function containsPhoneLikeNumber(text: string): boolean {
  return (text.normalize("NFKD").match(DECIMAL_DIGIT) ?? []).length >= PHONE_DIGIT_COUNT;
}

/**
 * Nazwa wyglądająca na adres: „://”, „www.”, kropka + domena (np. uroda.pl)
 * albo czteroczęściowy adres numeryczny (np. 192.168.10.20).
 */
const ADDRESS_LIKE = /:\/\/|www\.|[a-z0-9]\.[a-z]{2,}(?![a-z])|\d{1,3}(?:\.\d{1,3}){3}/i;

/**
 * Czy tekst wygląda na adres („://”, „www.”, kropka + domena, czteroczęściowy
 * adres numeryczny). Jedna reguła dla treści SMS i push.
 */
export function looksLikeAddress(text: string): boolean {
  return ADDRESS_LIKE.test(text);
}

/**
 * Tekst sprowadzony do podstawowej tabeli GSM-7. Kolejno: znaki sterujące
 * i nowe linie → spacja; NFKD bez znaków łączących, ł→l, Ł→L; tylko
 * podstawowa tabela GSM-7; zwinięte spacje i trim.
 */
export function toGsm7Basic(text: string): string {
  return [
    ...text
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/ł/g, "l")
      .replace(/Ł/g, "L"),
  ]
    .filter((c) => GSM7_BASIC.has(c))
    .join("")
    .replace(/ +/g, " ")
    .trim();
}

/**
 * Tekst sprowadzony do podstawowej tabeli GSM-7 z polskimi literami
 * (POLISH_EXTRA). Kolejno: znaki sterujące, nowe linie i odstępy (także
 * twarda spacja) → spacja; NFC (litera
 * z ogonkiem zapisana jako dwa znaki staje się jednym); znak z POLISH_EXTRA
 * zostaje, każdy inny przechodzi przez `toGsm7Basic` (np. „ô” → „o”, emoji
 * znika); zwinięte spacje i trim.
 */
export function toPolishSmsText(text: string): string {
  return [...text.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Zs}]/gu, " ").normalize("NFC")]
    .map((c) => (POLISH_EXTRA.has(c) || c === " " ? c : toGsm7Basic(c)))
    .join("")
    .replace(/ +/g, " ")
    .trim();
}

/** Tekst w wybranym alfabecie SMS (`toGsm7Basic` albo `toPolishSmsText`). */
export function toSmsAlphabet(text: string, alphabet: SmsAlphabet): string {
  return alphabet === "polish" ? toPolishSmsText(text) : toGsm7Basic(text);
}

/**
 * Tekst właściciela salonu przygotowany do treści SMS: `toSmsAlphabet`
 * (domyślnie GSM-7); tekst wyglądający na adres albo zawierający numer
 * telefonu (łącznie co najmniej 9 cyfr, patrz `containsPhoneLikeNumber`)
 * przed albo po oczyszczeniu jest pomijany w całości — regulamin
 * dostawcy SMS dopuszcza w treści tylko numer posiadacza konta; ponad `max` znaków → `max - 3` znaki (bez spacji
 * na końcu) + "...".
 */
export function ownerTextForSms(text: string, max: number, alphabet: SmsAlphabet = "gsm7"): string {
  const cleaned = toSmsAlphabet(text, alphabet);

  if (looksLikeAddress(text) || looksLikeAddress(cleaned)) return "";
  if (containsPhoneLikeNumber(text) || containsPhoneLikeNumber(cleaned)) return "";
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 3).trimEnd()}...`;
}

/**
 * Imię klienta przygotowane do treści szablonów SMS (przypomnienie,
 * potwierdzenie rezerwacji, potwierdzenie płatności, rezerwacja z zadatkiem
 * BLIK, SMS z telefonu salonu). Imię może pochodzić z publicznego formularza (także bez sesji) albo
 * z kartoteki założonej z nazwy konta, a SMS może trafić na dowolny numer —
 * nie może więc przemycić adresu strony ani numeru (telefonu, konta, kodu),
 * który odbiorca wziąłby za wiadomość albo instrukcję od salonu.
 * `toSmsAlphabet` (domyślnie GSM-7); pomijane w całości (pusty wynik), gdy przed albo po
 * oczyszczeniu wygląda na adres albo zawiera jakikolwiek znak liczbowy, oraz
 * gdy po oczyszczeniu ma ponad SMS_CLIENT_NAME_MAX znaków — obcięcie mogłoby
 * zostawić czytelny fragment wstrzykniętej treści. Pusty wynik = szablon bez
 * powitania.
 */
export function clientNameForSms(name: string, alphabet: SmsAlphabet = "gsm7"): string {
  const cleaned = toSmsAlphabet(name, alphabet);

  if (looksLikeAddress(name) || looksLikeAddress(cleaned)) return "";
  if (ANY_NUMBER_CHAR.test(name) || ANY_NUMBER_CHAR.test(cleaned)) return "";
  if (cleaned.length > SMS_CLIENT_NAME_MAX) return "";
  return cleaned;
}

/**
 * Nazwa salonu (tekst właściciela) przygotowana do treści SMS: `toSmsAlphabet`
 * (domyślnie GSM-7), potem ponad 40 znaków → 37 znaków (bez spacji na końcu)
 * + "...". Nazwa wyglądająca na adres albo zawierająca numer telefonu (łącznie
 * co najmniej 9 cyfr, patrz `ownerTextForSms`) jest pomijana w całości; krótka liczba
 * („Studio 24”) zostaje. Pusty wynik =
 * szablon bez fragmentu „w salonie …”.
 */
export function salonNameForSms(name: string | null | undefined, alphabet: SmsAlphabet = "gsm7"): string {
  if (!name) return "";
  return ownerTextForSms(name, SMS_SALON_NAME_MAX, alphabet);
}
