import { NextResponse } from "next/server";
import { consentLinkError, readConsentLinkRequest, unsubscribeBodySchema } from "@/lib/consents/link-routes";
import { withdrawByUnsubscribeToken } from "@/lib/consents/registry";
import { UNSUBSCRIBE_INVALID_TEXT, UNSUBSCRIBED_HEADING, unsubscribedText } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";

/**
 * POST /api/consents/unsubscribe — wypisanie z wiadomości o wolnych terminach
 * przyciskiem na stronie `/wypisz/<token>`. Bez logowania, jeden krok, bez
 * pytań dodatkowych: wycofanie ma być tak łatwe jak udzielenie zgody.
 * Token wyłącznie w treści (`{ token }`). Działa niezależnie od flagi rejestru.
 *
 * Odpowiedzi (bez danych klienta):
 * - 200 — wypisano (także ponownie: idempotentne), nagłówek i zdanie z nazwą salonu;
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
