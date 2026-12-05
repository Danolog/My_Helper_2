/**
 * Pełne adresy publicznych linków rejestru zgód z naszej domeny
 * (`NEXT_PUBLIC_APP_URL`). Ta sama reguła adresu co link „Twoja wizyta”
 * w SMS-ie (`isSmsLinkOrigin`): poza localhost tylko https, bez skracaczy.
 */
import { isSmsLinkOrigin } from "@/lib/salon-phone-sms";
import { CONSENT_CONFIRM_TOKEN_PATTERN } from "./constants";

/** Link potwierdzenia zgody (`/potwierdz/<token>`) albo null, gdy adresu nie da się użyć w SMS-ie. */
export function consentConfirmUrl(token: string): string | null {
  if (!CONSENT_CONFIRM_TOKEN_PATTERN.test(token)) return null;
  const origin = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  if (!isSmsLinkOrigin(origin)) return null;
  return `${origin}/potwierdz/${token}`;
}
