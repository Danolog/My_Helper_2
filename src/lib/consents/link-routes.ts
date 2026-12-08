/**
 * Wspólna część publicznych linków rejestru zgód: strony `/wypisz#<token>`
 * i `/potwierdz/<token>` (GET, sam odczyt) oraz trasy
 * `POST /api/consents/unsubscribe` (odczyt stanu dla strony i zapis),
 * `POST /api/consents/unsubscribe/one-click` (wypisanie jednym kliknięciem
 * z programu pocztowego, RFC 8058) i `POST /api/consents/confirm` (zapis).
 *
 * Zmienia stan wyłącznie POST z tokenem w treści żądania (wzór
 * `POST /api/w/cancel`): podgląd linku w komunikatorze, skaner poczty ani
 * prefetch niczego nie wycofują ani nie potwierdzają, a adres POST nie niesie
 * tokenu do logów dostępu. Trasy chroni CSRF z proxy (podwójne ciasteczko,
 * ustawiane przy otwarciu strony), jak inne publiczne formularze.
 *
 * Limit 30 żądań na minutę na IP, wspólny dla stron i tras: token ma 256
 * losowych bitów, limit chroni bazę, nie token.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { createRateLimit, getClientIp } from "@/lib/rate-limit";
import { CONSENT_CONFIRM_TOKEN_PATTERN, CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "./constants";

export const consentLinkRateLimit = createRateLimit({ interval: 60_000, limit: 30, prefix: "consent-links" });

export const CONSENT_LINK_RATE_LIMIT_TEXT = "Za dużo prób w krótkim czasie. Spróbuj ponownie za minutę.";

const unsubscribeTokenSchema = z.string().regex(CONSENT_UNSUBSCRIBE_TOKEN_PATTERN, { message: "Nieprawidłowy link" });

/**
 * Treść żądania wypisania, token o kształcie tokenu wypisania:
 * - `{ token }` — wypisanie (przycisk na stronie);
 * - `{ action: "open", token }` — sam odczyt stanu dla strony `/wypisz#<token>`,
 *   która tokenu z fragmentu nie dostaje po stronie serwera.
 */
export const unsubscribeBodySchema = z.union([
  z.object({ token: unsubscribeTokenSchema }).strict(),
  z.object({ action: z.literal("open"), token: unsubscribeTokenSchema }).strict(),
]);

/** Treść żądania potwierdzenia: tylko token o kształcie tokenu potwierdzenia. */
export const confirmBodySchema = z
  .object({ token: z.string().regex(CONSENT_CONFIRM_TOKEN_PATTERN, { message: "Nieprawidłowy link" }) })
  .strict();

/** Odpowiedź błędu w kształcie publicznych tras (bez danych klienta). */
export function consentLinkError(status: number, error: string, headers?: HeadersInit): NextResponse {
  return NextResponse.json({ success: false, error }, { status, ...(headers ? { headers } : {}) });
}

/**
 * Limit na IP wspólny dla tras linków zgody: odpowiedź 429 z `Retry-After` albo null.
 */
export async function consentLinkRateLimited(request: Request): Promise<NextResponse | null> {
  const limit = await consentLinkRateLimit.checkAsync(getClientIp(request));
  if (limit.success) return null;
  return consentLinkError(429, CONSENT_LINK_RATE_LIMIT_TEXT, {
    "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))),
  });
}

/**
 * Limit na IP i treść żądania: odpowiedź 429/400 albo sparsowana treść.
 */
export async function readConsentLinkRequest<S extends typeof unsubscribeBodySchema | typeof confirmBodySchema>(
  request: Request,
  schema: S
): Promise<z.output<S> | NextResponse> {
  const limited = await consentLinkRateLimited(request);
  if (limited) return limited;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return consentLinkError(400, "Nieprawidłowe dane żądania");
  }
  const parsed = parseBody(schema, body);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
  // parseBody zawęża typ do schematu, ale TypeScript nie przenosi go przez parametr generyczny unii.
  return parsed.data as z.output<S>;
}
