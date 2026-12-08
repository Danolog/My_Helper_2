/**
 * Pełne adresy publicznych linków rejestru zgód z naszej domeny
 * (`NEXT_PUBLIC_APP_URL`). Ta sama reguła adresu co link „Twoja wizyta”
 * w SMS-ie (`isSmsLinkOrigin`): poza localhost tylko https, bez skracaczy.
 */
import { isSmsLinkOrigin } from "@/lib/salon-phone-sms";
import { CONSENT_CONFIRM_TOKEN_PATTERN, CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "./constants";

/** Adres aplikacji do linków w wiadomościach albo null (poza localhost tylko https). */
export function linkOrigin(): string | null {
  const origin = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  return isSmsLinkOrigin(origin) ? origin : null;
}

/**
 * Link zdjęcia wizyty (`/zdjecie#<token>`, autopilot A4b) albo null. Token we FRAGMENCIE adresu:
 * przeglądarka go nie wysyła, więc nie trafia do logu żądań (Ethan A4-T1, wariant a). Ten sam
 * kształt dla linku decyzji i trwałego linku wycofania.
 */
export function photoConsentUrl(token: string): string | null {
  if (!CONSENT_CONFIRM_TOKEN_PATTERN.test(token)) return null;
  const origin = linkOrigin();
  return origin ? `${origin}/zdjecie#${token}` : null;
}

/**
 * Link wypisania (`/wypisz#<token>`) albo null. Działa bez logowania: strona pyta
 * tylko o potwierdzenie i wycofuje zgodę tego wiersza. Token we FRAGMENCIE adresu,
 * jak przy linku zdjęcia: przeglądarka go nie wysyła, więc nie trafia do logu żądań
 * platformy. Stare linki `/wypisz/<token>` z wiadomości
 * wysłanych wcześniej przekierowują na tę postać (`src/app/wypisz/[token]/route.ts`).
 */
export function consentUnsubscribeUrl(token: string): string | null {
  if (!CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)) return null;
  const origin = linkOrigin();
  return origin ? `${origin}/wypisz#${token}` : null;
}

/** Link potwierdzenia zgody (`/potwierdz/<token>`) albo null, gdy adresu nie da się użyć w SMS-ie. */
export function consentConfirmUrl(token: string): string | null {
  if (!CONSENT_CONFIRM_TOKEN_PATTERN.test(token)) return null;
  const origin = linkOrigin();
  return origin ? `${origin}/potwierdz/${token}` : null;
}
