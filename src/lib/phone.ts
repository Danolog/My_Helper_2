/**
 * Telefony PL — czyste funkcje bez zależności serwerowych (importuje je
 * i schemat Zod, i wysyłka SMS). Jedno źródło formatu zapisu: E.164.
 */

/**
 * Normalize a Polish phone number to E.164 format (+48XXXXXXXXX).
 *
 * Accepted inputs (spaces and dashes are ignored):
 * - 9 digits            -> "+48" is prepended
 * - "+48" + 9 digits    -> returned as-is
 *
 * Any other format is rejected and `null` is returned.
 */
export function normalizePolishPhoneNumber(raw: string): string | null {
  const cleaned = raw.replace(/[\s-]/g, "");

  if (/^\d{9}$/.test(cleaned)) {
    return `+48${cleaned}`;
  }
  if (/^\+48\d{9}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Numer do logów i komunikatów błędów: widać tylko 3 ostatnie cyfry
 * ("***789"). Krótsze lub puste wejście -> "***".
 */
export function maskPhoneNumber(raw: string | null | undefined): string {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length >= 6 ? `***${digits.slice(-3)}` : "***";
}

export interface ImportPhone {
  /** Numer w E.164: polski jako +48 i 9 cyfr, zagraniczny jako + i cyfry. */
  e164: string;
  /** true dla numeru spoza Polski (uwaga „numer zagraniczny”). */
  foreign: boolean;
}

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

  // Polskie numery nie zaczynają się od 0.
  if (/^[1-9]\d{8}$/.test(cleaned)) return { e164: `+48${cleaned}`, foreign: false };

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
