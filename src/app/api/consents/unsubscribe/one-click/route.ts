import { NextResponse } from "next/server";
import { CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "@/lib/consents/constants";
import { consentLinkError, consentLinkRateLimited } from "@/lib/consents/link-routes";
import { withdrawByUnsubscribeToken } from "@/lib/consents/registry";
import { UNSUBSCRIBE_INVALID_TEXT, UNSUBSCRIBED_HEADING, unsubscribedText } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";

/**
 * `/api/consents/unsubscribe/one-click?token=<token>` — adres z nagłówka `List-Unsubscribe`
 * w e-mailach o wolnych terminach (`consentListUnsubscribeHeaders`). Bez logowania,
 * bez CSRF (wyjątek w `src/proxy.ts`): żądanie wysyła serwer programu pocztowego.
 *
 * POST (RFC 8058): treść `List-Unsubscribe=One-Click` (formularz urlencoded albo
 * multipart) — wycofuje zgodę wskazaną tokenem, jak przycisk na stronie `/wypisz`.
 * Treść jest stała z definicji standardu, więc token jest w zapytaniu adresu (nie
 * w ścieżce). Tego adresu nie ma w treści wiadomości, tylko w nagłówku.
 *
 * Odpowiedzi POST (bez danych klienta):
 * - 200 — wypisano (także ponownie: idempotentne);
 * - 400 — brak tokenu albo zły kształt, token podany więcej niż raz, treść inna
 *   niż `List-Unsubscribe=One-Click`;
 * - 404 — nieznany token, jeden tekst bez nazwy salonu;
 * - 429 — limit na IP wspólny z innymi trasami linków zgody, z `Retry-After`;
 * - 500 — błąd bazy, bez szczegółów.
 *
 * GET niczego nie zmienia (RFC 8058: skaner poczty ani podgląd nie mogą wypisać):
 * przekierowuje na stronę `/wypisz#<token>`, która pyta o potwierdzenie. Bez bazy.
 *
 * Token nie trafia do logów aplikacji. Tryb tylko do odczytu salonu NIE blokuje
 * wypisania: to prawo klienta (wpis w EXCEPTIONS strażnika salon-write-access-guard).
 */
export const dynamic = "force-dynamic";

const PAGE_PATH = "/wypisz";
const ONE_CLICK_FIELD = "List-Unsubscribe";
const ONE_CLICK_VALUE = "One-Click";
const INVALID_REQUEST_TEXT = "Nieprawidłowe dane żądania";

/** Token z zapytania, gdy jest dokładnie jeden i ma kształt tokenu wypisania; inaczej null. */
function tokenFromQuery(request: Request): string | null {
  const tokens = new URL(request.url).searchParams.getAll("token");
  if (tokens.length !== 1) return null;
  const [token] = tokens;
  return token !== undefined && CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token) ? token : null;
}

/** Czy treść to formularz RFC 8058 z polem `List-Unsubscribe=One-Click`. */
async function isOneClickBody(request: Request): Promise<boolean> {
  try {
    const form = await request.formData();
    return form.get(ONE_CLICK_FIELD) === ONE_CLICK_VALUE;
  } catch {
    // Brak treści, JSON albo inny typ treści: to nie jest żądanie jednym kliknięciem.
    return false;
  }
}

export async function POST(request: Request) {
  try {
    const limited = await consentLinkRateLimited(request);
    if (limited) return limited;

    const token = tokenFromQuery(request);
    if (!token || !(await isOneClickBody(request))) return consentLinkError(400, INVALID_REQUEST_TEXT);

    const result = await withdrawByUnsubscribeToken(token);
    if (result.status === "invalid") return consentLinkError(404, UNSUBSCRIBE_INVALID_TEXT);
    return NextResponse.json(
      { success: true, heading: UNSUBSCRIBED_HEADING, message: unsubscribedText(result.salonName) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    // Bez tokenu w logu.
    logger.error("[Consents] one-click unsubscribe failed", { ...toErrorIdentity(error) });
    return consentLinkError(500, "Nie udało się teraz wypisać. Spróbuj ponownie za chwilę.");
  }
}

/**
 * Przekierowanie na stronę wypisania z tokenem we fragmencie (wzór `/wypisz/[token]`).
 * Token o złym kształcie: `/wypisz` bez fragmentu (strona pokazuje „link nie działa”).
 * Adres względny w `Location` (RFC 9110).
 */
export async function GET(request: Request) {
  const token = tokenFromQuery(request);
  return new Response(null, {
    status: 307,
    headers: {
      Location: token ? `${PAGE_PATH}#${token}` : PAGE_PATH,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
