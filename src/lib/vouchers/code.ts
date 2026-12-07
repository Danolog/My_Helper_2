/**
 * Kod bonu podarunkowego: losowy, nie do zgadnięcia, czytelny do przepisania z wydruku.
 *
 * - 16 znaków z alfabetu 32 znaków bez mylących par 0/O i 1/I: 80 bitów losowości
 *   z `crypto.randomBytes`; bajt & 31 daje równy rozkład, bo 256 dzieli się przez 32;
 * - zapis w grupach po 4 z myślnikami (ABCD-EFGH-JKLM-NPQR) tylko dla ludzi; porównanie
 *   i skrót liczone z postaci bez myślników i spacji, wielkimi literami;
 * - w bazie wyłącznie skrót SHA-256 w base64url (43 znaki, `vouchers.code_hash`). Kod jawnie
 *   istnieje tylko w chwili wydania i oznaczenia wpłaty (nowy kod do PDF), więc wyciek bazy nie
 *   daje kodów.
 *
 * Tylko serwer (node:crypto).
 */
import { createHash, randomBytes } from "node:crypto";

/** 24 litery bez I i O oraz cyfry 2–9: razem 32 znaki. */
export const VOUCHER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const VOUCHER_CODE_LENGTH = 16;
const GROUP = 4;

/** Nowy kod w postaci do wydruku, np. „K7QM-2XRA-9PLD-WE3N”. */
export function generateVoucherCode(): string {
  const bytes = randomBytes(VOUCHER_CODE_LENGTH);
  let raw = "";
  for (const b of bytes) raw += VOUCHER_CODE_ALPHABET[b & 31];
  return formatVoucherCode(raw);
}

function formatVoucherCode(raw: string): string {
  const groups: string[] = [];
  for (let i = 0; i < raw.length; i += GROUP) groups.push(raw.slice(i, i + GROUP));
  return groups.join("-");
}

const CANONICAL = new RegExp(`^[${VOUCHER_CODE_ALPHABET}]{${VOUCHER_CODE_LENGTH}}$`);

/**
 * Kod wpisany przez człowieka w postaci kanonicznej (wielkie litery, bez myślników i spacji)
 * albo null, gdy to nie jest poprawny kod (zła długość albo znak spoza alfabetu).
 */
export function normalizeVoucherCode(input: string): string | null {
  const canonical = input.replace(/[\s-]/g, "").toUpperCase();
  return CANONICAL.test(canonical) ? canonical : null;
}

/**
 * Skrót kodu do zapisu i wyszukiwania (`vouchers.code_hash`): SHA-256 postaci kanonicznej
 * w base64url, 43 znaki. Rzuca dla napisu, który nie jest kodem bonu.
 */
export function hashVoucherCode(code: string): string {
  const canonical = normalizeVoucherCode(code);
  if (canonical === null) throw new Error("Niepoprawny kod bonu");
  return createHash("sha256").update(canonical, "utf8").digest("base64url");
}

/** Nowy kod i jego skrót naraz (kod do PDF, skrót do bazy). */
export function newVoucherCode(): { code: string; codeHash: string } {
  const code = generateVoucherCode();
  return { code, codeHash: hashVoucherCode(code) };
}
