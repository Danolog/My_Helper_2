import { NextResponse } from "next/server";
import { consentLinkError, readConsentLinkRequest, unsubscribeBodySchema } from "@/lib/consents/link-routes";
import { checkUnsubscribeToken, withdrawByUnsubscribeToken } from "@/lib/consents/registry";
import { UNSUBSCRIBE_INVALID_TEXT, UNSUBSCRIBED_HEADING, unsubscribedText } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";

/**
 * POST /api/consents/unsubscribe — strona `/wypisz#<token>` (token we fragmencie
 * adresu, którego serwer nie widzi). Bez logowania. Token wyłącznie w treści.
 * Działa niezależnie od flagi rejestru.
 *
 * Dwie postaci treści:
 * - `{ action: "open", token }` — sam odczyt stanu dla strony, niczego nie zmienia
 *   (otwarcie linku przez skaner poczty nie wypisze): 200 `{ data: { status, salonName } }`
 *   ze stanem `active` albo `withdrawn`;
 * - `{ token }` — wypisanie przyciskiem: jeden krok, bez pytań dodatkowych
 *   (wycofanie ma być tak łatwe jak udzielenie zgody).
 *
 * Odpowiedzi (bez danych klienta):
 * - 200 — stan (`open`) albo wypisano (także ponownie: idempotentne), nagłówek
 *   i zdanie z nazwą salonu;
 * - 400 — treść nie jest JSON-em albo token ma zły kształt;
 * - 404 — nieznany token, jeden tekst bez nazwy salonu;
 * - 429 — limit na IP, z `Retry-After`;
 * - 500 — błąd bazy, bez szczegółów.
 *
 * Tryb tylko do odczytu salonu NIE blokuje wypisania: to prawo klienta
 * (wpis w EXCEPTIONS strażnika salon-write-access-guard).
 */
export async function POST(request: Request) {
  try {
    const read = await readConsentLinkRequest(request, unsubscribeBodySchema);
    if (read instanceof NextResponse) return read;

    if ("action" in read) {
      const check = await checkUnsubscribeToken(read.token);
      if (check.status === "invalid") return consentLinkError(404, UNSUBSCRIBE_INVALID_TEXT);
      return NextResponse.json({ success: true, data: { status: check.status, salonName: check.salonName } });
    }

    const result = await withdrawByUnsubscribeToken(read.token);
    if (result.status === "invalid") return consentLinkError(404, UNSUBSCRIBE_INVALID_TEXT);
    return NextResponse.json({
      success: true,
      heading: UNSUBSCRIBED_HEADING,
      message: unsubscribedText(result.salonName),
    });
  } catch (error) {
    // Bez tokenu w logu.
    logger.error("[Consents] unsubscribe failed", { ...toErrorIdentity(error) });
    return consentLinkError(500, "Nie udało się teraz wypisać. Spróbuj ponownie za chwilę.");
  }
}
