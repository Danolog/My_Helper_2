/**
 * Liczba części SMS na tekście w ostatecznej postaci — dokładnie tym, który
 * pójdzie do dostawcy (po `toGsm7Basic` albo `toPolishSmsText`). Czysta
 * funkcja, bez zależności serwerowych.
 *
 * Zasady (dokumentacja JustSend REST API 3.0, s. 12):
 * - GSM-7: do 160 jednostek = 1 część, dłuższa wiadomość po 153 jednostki na
 *   część (maks. 7 części). Znak z tabeli rozszerzenia GSM (`^ { } \ [ ~ ] | €`
 *   i znak nowej strony) zajmuje 2 jednostki (znak ESC + znak).
 * - Jeden znak spoza GSM-7 (np. „ą”, emoji) przełącza całą wiadomość na UCS-2:
 *   do 70 jednostek = 1 część, dłuższa po 67 (maks. 16 części). Jednostką jest
 *   jednostka kodu UTF-16, więc emoji spoza podstawowej płaszczyzny Unicode
 *   liczy się jako 2.
 *
 * W wiadomości wieloczęściowej znak dwujednostkowy (rozszerzenie GSM, para
 * zastępcza UTF-16) nie jest dzielony między części — przechodzi w całości do
 * następnej części (GSM 03.38 / 3GPP TS 23.038). Przy takim znaku na granicy
 * części wynik jest o 1 większy niż `ceil(jednostki / 153)`.
 */

/** Kodowanie wiadomości wybrane z treści. */
export type SmsEncoding = "gsm7" | "ucs2";

/** Limity części według kodowania (JustSend, s. 12). */
export const SMS_PART_LIMITS = {
  gsm7: { single: 160, multi: 153, maxParts: 7 },
  ucs2: { single: 70, multi: 67, maxParts: 16 },
} as const satisfies Record<SmsEncoding, { single: number; multi: number; maxParts: number }>;

/** Maksymalna długość wiadomości u dostawcy w jednostkach (7 × 153). */
export const SMS_MAX_UNITS = 1071;

/** Wynik liczenia części jednej wiadomości. */
export interface SmsPartCount {
  encoding: SmsEncoding;
  /** Długość w jednostkach kodowania (GSM-7: rozszerzenie = 2; UCS-2: jednostki UTF-16). */
  units: number;
  /** Liczba części; pusta treść = 0. */
  parts: number;
  /** Ponad limit dostawcy (części albo jednostki) — dostawca odrzuci (`MESSAGE_TOO_LONG`). */
  tooLong: boolean;
}

/** Podstawowa tabela GSM 03.38 (z LF i CR, bez ESC). */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
);

/** Tabela rozszerzenia GSM 03.38: każdy znak to ESC + znak, czyli 2 jednostki. */
const GSM7_EXTENSION = new Set("\f^{}\\[~]|€");

/** Jednostki GSM-7 znaku albo null, gdy znak jest spoza GSM-7. */
function gsm7Units(char: string): 1 | 2 | null {
  if (GSM7_BASIC.has(char)) return 1;
  if (GSM7_EXTENSION.has(char)) return 2;
  return null;
}

/**
 * Liczba części przy danym rozmiarze części wieloczęściowej: znaki układane po
 * kolei, znak, który się nie mieści, zaczyna następną część.
 */
function multipartCount(charUnits: readonly number[], size: number): number {
  let parts = 1;
  let used = 0;
  for (const units of charUnits) {
    if (used + units > size) {
      parts += 1;
      used = 0;
    }
    used += units;
  }
  return parts;
}

/** Kodowanie, długość i liczba części SMS dla tekstu w ostatecznej postaci. */
export function countSmsParts(text: string): SmsPartCount {
  const chars = [...text];
  const gsm = chars.map(gsm7Units);
  const encoding: SmsEncoding = gsm.every((u) => u !== null) ? "gsm7" : "ucs2";
  const charUnits = encoding === "gsm7" ? (gsm as Array<1 | 2>) : chars.map((c) => c.length);
  const units = charUnits.reduce((sum, u) => sum + u, 0);
  const limits = SMS_PART_LIMITS[encoding];

  const parts = units === 0 ? 0 : units <= limits.single ? 1 : multipartCount(charUnits, limits.multi);

  return { encoding, units, parts, tooLong: parts > limits.maxParts || units > SMS_MAX_UNITS };
}
