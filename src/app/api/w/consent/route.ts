import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { VISIT_CONFIRMED_TEXT } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { getClientIp, strictRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { isVisitLinkEnabled } from "@/lib/visit-link";
import {
  VISIT_LINK_INVALID_CODE,
  VISIT_LINK_INVALID_MESSAGE,
  VISIT_LINK_RATE_LIMIT_MESSAGE,
  confirmVisitConsentByToken,
  isVisitLinkIpBlocked,
  logVisitLinkEvent,
  recordVisitLinkFailure,
} from "@/lib/visit-link-view";

/**
 * POST /api/w/consent — potwierdzenie zgody na wiadomości o wolnych terminach
 * przyciskiem na stronie „Twoja wizyta”, bez logowania. Potwierdza
 * niepotwierdzone zgody SMS zapisane przy rezerwacji tej wizyty, wyłącznie
 * z linku wysłanego przez salon (link z ekranu po rezerwacji widzi osoba
 * rezerwująca, która nie musi być właścicielem numeru).
 *
 * Token wyłącznie w treści (`{ token }`), jak `POST /api/w/cancel`; strona
 * `/w/<token>` (GET) niczego nie zmienia.
 *
 * Odpowiedzi:
 * - 200 — zgoda aktywna;
 * - 400 — treść nie jest JSON-em albo nie ma pola `token` typu string;
 * - 404 `VISIT_LINK_INVALID` — nieaktywny link, wyłączona flaga linku albo rejestru;
 * - 409 — nic do potwierdzenia (link z rezerwacji online, brak zgody, już aktywna albo wygasła);
 * - 429 — `strictRateLimit` albo limit nieudanych tokenów, z `Retry-After`;
 * - 500 — błąd bazy, bez szczegółów.
 */
const consentBodySchema = z.object({ token: z.string().max(200) });

function rateLimited(retryAfterS: number) {
  logVisitLinkEvent("rate_limited");
  return NextResponse.json(
    { success: false, error: VISIT_LINK_RATE_LIMIT_MESSAGE },
    { status: 429, headers: { "Retry-After": String(retryAfterS) } }
  );
}

function invalidResponse() {
  return NextResponse.json(
    { success: false, code: VISIT_LINK_INVALID_CODE, error: VISIT_LINK_INVALID_MESSAGE },
    { status: 404 }
  );
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  try {
    const limit = await strictRateLimit.checkAsync(ip);
    if (!limit.success) return rateLimited(Math.max(1, Math.ceil(limit.reset / 1000)));

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowe dane żądania", code: "VALIDATION_FAILED" },
        { status: 400 }
      );
    }
    const parsed = parseBody(consentBodySchema, body);
    if (!parsed.ok) {
      return NextResponse.json({ ...parsed.error, code: "VALIDATION_FAILED" }, { status: 400 });
    }

    if (!isVisitLinkEnabled()) return invalidResponse();

    const blocked = await isVisitLinkIpBlocked(ip);
    if (blocked.blocked) return rateLimited(blocked.retryAfterS);

    const result = await confirmVisitConsentByToken(parsed.data.token);
    if (result.kind === "invalid") {
      const failure = await recordVisitLinkFailure(ip);
      if (failure.blocked) return rateLimited(failure.retryAfterS);
      return invalidResponse();
    }
    if (result.kind === "none") {
      return NextResponse.json(
        { success: false, code: "NOTHING_TO_CONFIRM", error: "Nie ma zgody do potwierdzenia." },
        { status: 409 }
      );
    }
    return NextResponse.json({ success: true, message: VISIT_CONFIRMED_TEXT });
  } catch (error) {
    logger.error("[VisitLink] Consent confirm failed", { ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się teraz potwierdzić. Spróbuj ponownie za chwilę." },
      { status: 500 }
    );
  }
}
