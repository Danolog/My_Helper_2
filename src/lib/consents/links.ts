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

/** Ścieżka wypisania jednym kliknięciem z programu pocztowego (RFC 8058). */
export const ONE_CLICK_UNSUBSCRIBE_PATH = "/api/consents/unsubscribe/one-click";

/**
 * Adres z nagłówka `List-Unsubscribe` (`…/api/consents/unsubscribe/one-click?token=<token>`)
 * albo null. Program pocztowy wysyła na niego POST z treścią `List-Unsubscribe=One-Click`
 * (RFC 8058): treść jest stała, więc token musi być w adresie. W zapytaniu, nie w ścieżce.
 * GET na ten adres tylko przekierowuje na stronę `/wypisz#<token>`.
 */
export function consentOneClickUnsubscribeUrl(token: string): string | null {
  if (!CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)) return null;
  const origin = linkOrigin();
  return origin ? `${origin}${ONE_CLICK_UNSUBSCRIBE_PATH}?token=${token}` : null;
}

/**
 * Nagłówki wypisania dla programów pocztowych (RFC 2369 i RFC 8058): przycisk „Wypisz”
 * w Gmailu i innych skrzynkach wycofuje tę samą zgodę co link w treści. Null, gdy
 * adresu nie da się zbudować (token o złym kształcie albo adres aplikacji poza https).
 */
export function consentListUnsubscribeHeaders(token: string): Record<string, string> | null {
  const url = consentOneClickUnsubscribeUrl(token);
  if (!url) return null;
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** Link potwierdzenia zgody (`/potwierdz/<token>`) albo null, gdy adresu nie da się użyć w SMS-ie. */
export function consentConfirmUrl(token: string): string | null {
  if (!CONSENT_CONFIRM_TOKEN_PATTERN.test(token)) return null;
  const origin = linkOrigin();
  return origin ? `${origin}/potwierdz/${token}` : null;
}
