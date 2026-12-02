/**
 * Reguły tekstu SMS — czyste funkcje bez zależności serwerowych (bez bazy,
 * schematu i loggera), więc korzysta z nich i wysyłka przez dostawcę
 * (`src/lib/sms.ts`), i treść SMS składana w przeglądarce do wysłania
 * z telefonu salonu (`src/lib/salon-phone-sms.ts`). Jedno źródło zasad:
 * podstawowa tabela GSM-7 bez ogonków, imię klienta bez adresów i cyfr,
 * tekst właściciela salonu bez adresów i z limitem długości.
 */

/** Podstawowa tabela GSM 03.38 bez znaków sterujących (LF, CR, ESC). */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
);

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
 * Tekst właściciela salonu przygotowany do treści SMS: `toGsm7Basic`; tekst
 * wyglądający na adres przed albo po oczyszczeniu jest pomijany w całości;
 * ponad `max` znaków → `max - 3` znaki (bez spacji na końcu) + "...".
 */
export function ownerTextForSms(text: string, max: number): string {
  const cleaned = toGsm7Basic(text);

  if (looksLikeAddress(text) || looksLikeAddress(cleaned)) return "";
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
 * `toGsm7Basic`; pomijane w całości (pusty wynik), gdy przed albo po
 * oczyszczeniu wygląda na adres albo zawiera jakikolwiek znak liczbowy, oraz
 * gdy po oczyszczeniu ma ponad SMS_CLIENT_NAME_MAX znaków — obcięcie mogłoby
 * zostawić czytelny fragment wstrzykniętej treści. Pusty wynik = szablon bez
 * powitania.
 */
export function clientNameForSms(name: string): string {
  const cleaned = toGsm7Basic(name);

  if (looksLikeAddress(name) || looksLikeAddress(cleaned)) return "";
  if (ANY_NUMBER_CHAR.test(name) || ANY_NUMBER_CHAR.test(cleaned)) return "";
  if (cleaned.length > SMS_CLIENT_NAME_MAX) return "";
  return cleaned;
}

/**
 * Nazwa salonu (tekst właściciela) przygotowana do treści SMS: `toGsm7Basic`,
 * potem ponad 40 znaków → 37 znaków (bez spacji na końcu) + "...". Nazwa
 * wyglądająca na adres jest pomijana w całości. Pusty wynik = szablon bez
 * fragmentu „w <salon>”.
 */
export function salonNameForSms(name: string | null | undefined): string {
  if (!name) return "";
  return ownerTextForSms(name, SMS_SALON_NAME_MAX);
}
