import { NextResponse } from "next/server";
import { consentLinkError, consentLinkRateLimited } from "@/lib/consents/link-routes";
import { ONE_CLICK_TOKEN_PATTERN } from "@/lib/consents/one-click-token";
import { withdrawByOneClickToken } from "@/lib/consents/registry";
import { UNSUBSCRIBE_INVALID_TEXT, UNSUBSCRIBED_HEADING, unsubscribedText } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";

/**
 * `POST /api/consents/unsubscribe/one-click?token=<token jednego kliknięcia>` — adres
 * z nagłówka `List-Unsubscribe` w e-mailach o wolnych terminach (RFC 8058). Bez
 * logowania, bez CSRF (wyjątek w `src/proxy.ts`): żądanie wysyła serwer poczty.
 *
 * Token to OSOBNY podpisany token jednego kliknięcia (`src/lib/consents/one-click-token.ts`),
 * nigdy stały token wypisania: RFC 8058 ustala treść POST, więc token musi być w adresie,
 * a adres z zapytaniem trafia do logu żądań platformy. Token jednego kliknięcia umie
 * tylko wypisać: trasa nie zwraca stanu zgody, a strona `/wypisz` go nie przyjmuje.
 * Stały token w zapytaniu → 400.
 *
 * Treść: `List-Unsubscribe=One-Click` (formularz urlencoded albo multipart).
 *
 * Odpowiedzi (bez danych klienta i bez nazwy salonu):
 * - 200 — wypisano (także ponownie: idempotentne);
 * - 400 — brak tokenu, zły kształt (także stały token wypisania), token podany więcej
 *   niż raz, treść inna niż `List-Unsubscribe=One-Click`;
 * - 404 — podpis się nie zgadza albo zgody nie ma, jeden tekst;
 * - 429 — limit na IP wspólny z innymi trasami linków zgody, z `Retry-After`;
 * - 500 — błąd bazy, bez szczegółów.
 *
 * GET i inne metody: 405 (Next) — GET niczego nie wypisuje i nie otwiera strony
 * wypisania; klientka ma link `/wypisz#<token>` w treści wiadomości.
 *
 * Trasa nie loguje adresu ani tokenu. Tryb tylko do odczytu salonu NIE blokuje
 * wypisania: to prawo klienta (wpis w EXCEPTIONS strażnika salon-write-access-guard).
 */
export const dynamic = "force-dynamic";

const ONE_CLICK_FIELD = "List-Unsubscribe";
const ONE_CLICK_VALUE = "One-Click";
const INVALID_REQUEST_TEXT = "Nieprawidłowe dane żądania";
const NO_STORE = { "Cache-Control": "no-store" };

/** Token z zapytania, gdy jest dokładnie jeden i ma kształt tokenu jednego kliknięcia; inaczej null. */
function tokenFromQuery(request: Request): string | null {
  const tokens = new URL(request.url).searchParams.getAll("token");
  if (tokens.length !== 1) return null;
  const [token] = tokens;
  return token !== undefined && ONE_CLICK_TOKEN_PATTERN.test(token) ? token : null;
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
    if (!token || !(await isOneClickBody(request))) return consentLinkError(400, INVALID_REQUEST_TEXT, NO_STORE);

    const result = await withdrawByOneClickToken(token);
    if (result.status === "invalid") return consentLinkError(404, UNSUBSCRIBE_INVALID_TEXT, NO_STORE);
    return NextResponse.json(
      { success: true, heading: UNSUBSCRIBED_HEADING, message: unsubscribedText(result.salonName) },
      { headers: NO_STORE }
    );
  } catch (error) {
    // Bez adresu i tokenu w logu.
    logger.error("[Consents] one-click unsubscribe failed", { ...toErrorIdentity(error) });
    return consentLinkError(500, "Nie udało się teraz wypisać. Spróbuj ponownie za chwilę.", NO_STORE);
  }
}
