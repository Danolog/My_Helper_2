import { NextResponse } from "next/server";
import { confirmBodySchema, consentLinkError, readConsentLinkRequest } from "@/lib/consents/link-routes";
import { confirmByToken } from "@/lib/consents/registry";
import {
  CONFIRM_EXPIRED_TEXT,
  CONFIRM_INVALID_TEXT,
  CONFIRM_WITHDRAWN_TEXT,
  confirmedText,
} from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";

/**
 * POST /api/consents/confirm — potwierdzenie zgody gościa na wiadomości
 * o wolnych terminach przyciskiem na stronie `/potwierdz/<token>` (link z SMS-a
 * potwierdzającego rezerwację, który dociera wyłącznie na podany numer).
 * Bez logowania. Token wyłącznie w treści (`{ token }`).
 *
 * Odpowiedzi (bez danych klienta):
 * - 200 — zgoda aktywna (także ponownie: idempotentne);
 * - 400 — treść nie jest JSON-em albo token ma zły kształt;
 * - 404 — nieznany token, jeden tekst bez nazwy salonu;
 * - 409 — zgoda wycofana (potwierdzenie jej nie przywraca);
 * - 410 — minęło 30 dni od udzielenia;
 * - 429 — limit na IP, z `Retry-After`;
 * - 500 — błąd bazy, bez szczegółów.
 *
 * Tryb tylko do odczytu salonu NIE blokuje potwierdzenia: to decyzja klienta
 * o jego danych, nie praca salonu (wpis w EXCEPTIONS strażnika salon-write-access-guard).
 */
export async function POST(request: Request) {
  try {
    const read = await readConsentLinkRequest(request, confirmBodySchema);
    if (read instanceof NextResponse) return read;

    const result = await confirmByToken(read.token);
    switch (result.status) {
      case "invalid":
        return consentLinkError(404, CONFIRM_INVALID_TEXT);
      case "withdrawn":
        return consentLinkError(409, CONFIRM_WITHDRAWN_TEXT);
      case "expired":
        return consentLinkError(410, CONFIRM_EXPIRED_TEXT);
      default:
        return NextResponse.json({ success: true, message: confirmedText(result.salonName) });
    }
  } catch (error) {
    logger.error("[Consents] confirm failed", { ...toErrorIdentity(error) });
    return consentLinkError(500, "Nie udało się teraz potwierdzić. Spróbuj ponownie za chwilę.");
  }
}
