/**
 * Wspólna część tras linku zdjęcia wizyty (`POST /api/visit-photos/link` i
 * `POST /api/visit-photos/link/photo`, autopilot A4b) — publicznych, bez logowania.
 *
 * Kolejność bramek (każda przed bazą):
 * 1. flaga `VISIT_PHOTOS_ENABLED` wyłączona → 404; wyjątek: trasa może wskazać żądania
 *    dostępne bez flagi (`availableWhenDisabled`, wycofanie zgody — art. 7 ust. 3 RODO), które
 *    przechodzą bramki 2–4, a dopiero po odczycie treści wszystkie pozostałe dostają 404;
 * 2. kontrola Origin (A4-T2): nagłówek `Origin` musi być adresem aplikacji
 *    (`NEXT_PUBLIC_APP_URL`) albo adresem żądania; brak albo obcy → 403. Uzupełnia
 *    CSRF z proxy (podwójne ciasteczko) — formularz z obcej strony nie przejdzie żadnej;
 * 3. limit 30 żądań na minutę na IP (A4-T3), wspólny dla obu tras;
 * 4. treść JSON i schemat Zod `.strict()`; token wyłącznie w treści.
 *
 * Odpowiedzi: `Cache-Control: no-store` i `Referrer-Policy: no-referrer` (A4-T2), bez danych
 * klientki. GET nie istnieje — podgląd linku w komunikatorze niczego nie zmienia.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { CONSENT_CONFIRM_TOKEN_PATTERN, PHOTO_CONSENT_PURPOSES } from "@/lib/consents/constants";
import { isVisitPhotosEnabled } from "@/lib/features";
import { createRateLimit, getClientIp } from "@/lib/rate-limit";

export const photoLinkRateLimit = createRateLimit({ interval: 60_000, limit: 30, prefix: "photo-links" });

/** Nagłówki każdej odpowiedzi tras linku zdjęcia. */
export const PHOTO_LINK_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

const tokenSchema = z.string().regex(CONSENT_CONFIRM_TOKEN_PATTERN, { message: "Nieprawidłowy link" });

/** Treść trasy zdjęcia: sam token. */
export const photoLinkImageBodySchema = z.object({ token: tokenSchema }).strict();

/** Treść trasy linku: podgląd stanu, decyzja (zaznaczone zakresy) albo wycofanie. */
export const photoLinkActionBodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), token: tokenSchema }).strict(),
  z
    .object({
      action: z.literal("decide"),
      token: tokenSchema,
      granted: z.array(z.enum(PHOTO_CONSENT_PURPOSES)).max(PHOTO_CONSENT_PURPOSES.length),
    })
    .strict(),
  z.object({ action: z.literal("withdraw"), token: tokenSchema }).strict(),
]);

export const PHOTO_LINK_RATE_LIMIT_TEXT = "Za dużo prób w krótkim czasie. Spróbuj ponownie za minutę.";

/** Odpowiedź JSON z nagłówkami linku zdjęcia. */
export function photoLinkJson(body: unknown, status = 200, extra?: Record<string, string>): NextResponse {
  return NextResponse.json(body, { status, headers: { ...PHOTO_LINK_HEADERS, ...extra } });
}

export function photoLinkError(status: number, error: string, extra?: Record<string, string>): NextResponse {
  return photoLinkJson({ success: false, error }, status, extra);
}

/** Dozwolone źródła żądań: adres aplikacji i adres samego żądania. */
function allowedOrigins(request: Request): Set<string> {
  const origins = new Set<string>([new URL(request.url).origin]);
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured) {
    try {
      origins.add(new URL(configured).origin);
    } catch {
      // Zły adres w konfiguracji nie poszerza listy.
    }
  }
  return origins;
}

/** Czy żądanie przyszło ze strony aplikacji (nagłówek Origin wymagany). */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  return origin !== null && allowedOrigins(request).has(origin);
}

export type PhotoLinkRequestOptions<T> = {
  /**
   * Żądania obsługiwane także przy wyłączonej fladze. Wycofanie zgody musi działać zawsze, jak
   * usunięcie zdjęcia przez salon (art. 7 ust. 3 RODO: wycofanie tak łatwe jak udzielenie).
   */
  availableWhenDisabled?: (data: T) => boolean;
};

const NOT_FOUND_TEXT = "Nie znaleziono";

/** Bramki 1–4: odpowiedź odmowy albo sparsowana treść. */
export async function readPhotoLinkRequest<S extends z.ZodType>(
  request: Request,
  schema: S,
  options: PhotoLinkRequestOptions<z.output<S>> = {}
): Promise<{ data: z.output<S> } | NextResponse> {
  const enabled = isVisitPhotosEnabled();
  // Bez wyjątków dla wyłączonej flagi trasa znika od razu, przed Origin i limitem.
  if (!enabled && !options.availableWhenDisabled) return photoLinkError(404, NOT_FOUND_TEXT);
  if (!isSameOriginRequest(request)) return photoLinkError(403, "Niedozwolone źródło żądania");
  const limit = await photoLinkRateLimit.checkAsync(getClientIp(request));
  if (!limit.success) {
    return photoLinkError(429, PHOTO_LINK_RATE_LIMIT_TEXT, {
      "Retry-After": String(Math.max(1, Math.ceil(limit.reset / 1000))),
    });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return photoLinkError(400, "Nieprawidłowe dane żądania");
  }
  const parsed = parseBody(schema, body);
  if (!parsed.ok) return photoLinkJson(parsed.error, 400);
  if (!enabled && !options.availableWhenDisabled?.(parsed.data)) return photoLinkError(404, NOT_FOUND_TEXT);
  return { data: parsed.data };
}
