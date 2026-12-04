import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { isDepositEnabled } from "@/lib/features";
import { logger } from "@/lib/logger";
import { getClientIp, strictRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { isVisitLinkEnabled } from "@/lib/visit-link";
import {
  VISIT_LINK_INVALID_CODE,
  VISIT_LINK_INVALID_MESSAGE,
  VISIT_LINK_RATE_LIMIT_MESSAGE,
  cancelVisitByToken,
  isVisitLinkIpBlocked,
  logVisitLinkEvent,
  recordVisitLinkFailure,
} from "@/lib/visit-link-view";

/**
 * POST /api/w/cancel — odwołanie wizyty z linku „Twoja wizyta”, bez logowania.
 *
 * Token wyłącznie w treści żądania (`{ token }`), nigdy w adresie ani
 * w parametrach zapytania: adres POST nie niesie tokenu, więc nie trafia
 * do logów dostępu. Zmienia stan tylko POST; strona `/w/<token>` (GET)
 * niczego nie zmienia.
 *
 * Odpowiedzi:
 * - 400 — treść nie jest JSON-em albo nie ma pola `token` typu string;
 * - 404 `VISIT_LINK_INVALID` — jedna odpowiedź dla tokenu w złym kształcie,
 *   nieznanego, wygasłego, unieważnionego, wizyty w stanie końcowym i dla
 *   wyłączonej flagi (`VISIT_LINK_ENABLED`);
 * - 409 — wizyta już się zaczęła (link działa, ale odwołać można tylko przed
 *   rozpoczęciem);
 * - 429 — `strictRateLimit` (5/min na IP) albo limit nieudanych tokenów
 *   (10/h na IP), z `Retry-After`;
 * - 500 — błąd bazy, bez szczegółów.
 *
 * Tryb tylko do odczytu salonu NIE blokuje odwołania: to prawo klientki, nie
 * praca salonu (wpis w EXCEPTIONS strażnika salon-write-access-guard).
 */
const cancelBodySchema = z.object({ token: z.string().max(200) });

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
    const parsed = parseBody(cancelBodySchema, body);
    if (!parsed.ok) {
      return NextResponse.json({ ...parsed.error, code: "VALIDATION_FAILED" }, { status: 400 });
    }

    // Wyłączona flaga: ta sama odpowiedź co nieaktywny link, bez liczenia prób.
    if (!isVisitLinkEnabled()) return invalidResponse();

    const blocked = await isVisitLinkIpBlocked(ip);
    if (blocked.blocked) return rateLimited(blocked.retryAfterS);

    const result = await cancelVisitByToken(parsed.data.token);
    if (result.kind === "invalid") {
      const failure = await recordVisitLinkFailure(ip);
      if (failure.blocked) return rateLimited(failure.retryAfterS);
      return invalidResponse();
    }
    if (result.kind === "started") {
      return NextResponse.json(
        {
          success: false,
          code: "VISIT_ALREADY_STARTED",
          error: "Wizyta już się rozpoczęła. Skontaktuj się z salonem.",
        },
        { status: 409 }
      );
    }

    // Komunikat o zadatku tylko przy włączonych zadatkach (przy wyłączonych
    // odpowiedź nie zawiera słowa „zadatek”).
    const depositNote =
      isDepositEnabled() && result.depositPaid ? "O zwrocie zadatku decyduje salon." : null;
    return NextResponse.json({
      success: true,
      message: "Wizyta została odwołana. Salon dostał powiadomienie.",
      ...(depositNote ? { depositNote } : {}),
    });
  } catch (error) {
    logger.error("[VisitLink] Cancel failed", { ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się odwołać wizyty. Spróbuj ponownie albo zadzwoń do salonu." },
      { status: 500 }
    );
  }
}
