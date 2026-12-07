/**
 * Limit e-maili wysyłanych z formularzy publicznych na jeden adres odbiorcy.
 *
 * Formularz publiczny (bez logowania) wysyła e-mail na adres wpisany przez wołającego, więc
 * ktoś obcy może kierować nasze wiadomości na cudzą skrzynkę. Limit IP tego nie zatrzyma
 * (wiele adresów IP), a limit zamówień w bazie liczy się w jednym salonie. Ten limit liczy
 * wysyłki na adres odbiorcy we wszystkich salonach: 3 na godzinę
 * i 10 na dobę (`RECIPIENT_HOURLY_LIMIT`, `RECIPIENT_DAILY_LIMIT`).
 *
 * Klucz licznika: HMAC-SHA256 znormalizowanego adresu (klucz z HKDF sekretu auth), więc
 * w Redis nie ma adresu jawnym tekstem. Normalizacja zbiera warianty, które trafiają do tej
 * samej skrzynki: wielkość liter, dopisek po „+” i kropki w adresach Gmaila.
 *
 * Licznik dobowy liczy tylko wysyłki, które przeszły limit godzinowy (odmowa nie zjada doby).
 * Backend jak reszta limitów (`createRateLimit`: Upstash, przy awarii pamięć procesu).
 */
import { createHmac, hkdfSync } from "node:crypto";
import { createRateLimit } from "@/lib/rate-limit";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const RECIPIENT_HOURLY_LIMIT = 3;
export const RECIPIENT_DAILY_LIMIT = 10;
const KEY_LABEL = "myhelper/email-recipient-limit/v1";
const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

const hourlyLimit = createRateLimit({ interval: HOUR_MS, limit: RECIPIENT_HOURLY_LIMIT, prefix: "mail-rcpt-h" });
const dailyLimit = createRateLimit({ interval: DAY_MS, limit: RECIPIENT_DAILY_LIMIT, prefix: "mail-rcpt-d" });

/** Adres sprowadzony do skrzynki: małe litery, bez dopisku „+…”, Gmail bez kropek i jako gmail.com. */
export function normalizeRecipientEmail(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at <= 0) return lower;
  let local = lower.slice(0, at).split("+")[0]!;
  let domain = lower.slice(at + 1);
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  // Sam dopisek („+abc@…”) zostawia pustą część lokalną: wtedy liczymy pełny adres.
  return local ? `${local}@${domain}` : lower;
}

let derivedKey: { secret: string; key: Buffer } | null = null;

function recipientKey(email: string): string {
  const secret = process.env.BETTER_AUTH_SECRET ?? "";
  if (!derivedKey || derivedKey.secret !== secret) {
    derivedKey = { secret, key: Buffer.from(hkdfSync("sha256", secret, "", KEY_LABEL, 32)) };
  }
  return createHmac("sha256", derivedKey.key).update(normalizeRecipientEmail(email)).digest("base64url");
}

/**
 * Czy wolno teraz wysłać e-mail na ten adres. `true` liczy wysyłkę w obu oknach;
 * `false` = pominąć wysyłkę (limit godzinowy albo dobowy wyczerpany).
 */
export async function allowEmailToRecipient(email: string): Promise<boolean> {
  const key = recipientKey(email);
  const hour = await hourlyLimit.checkAsync(key);
  if (!hour.success) return false;
  const day = await dailyLimit.checkAsync(key);
  return day.success;
}

/** Tylko testy: wyzerowanie liczników w pamięci. */
export function resetRecipientLimitsForTests(): void {
  hourlyLimit.reset();
  dailyLimit.reset();
}
