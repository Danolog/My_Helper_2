import { NextResponse } from "next/server";
import {
  BETA_SIGNUP_MAX_BODY_BYTES,
  betaSignupRequestSchema,
  buildBetaSignupEmail,
  isBetaHoneypotFilled,
} from "@/lib/beta-signup";
import { sendEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import { createRateLimit, getClientIp } from "@/lib/rate-limit";
import { readBodyBytesWithLimit } from "@/lib/request-body";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

/**
 * POST /api/beta-signup — zapis salonu do bezpłatnych testów ze strony `/beta`
 * (cel kodu QR), bez konta i bez zapisu do bazy.
 *
 * Kolejność: limit na IP → rozmiar ciała i JSON → schemat (wymagana zgoda
 * `consent: true`) → pułapka → jedna wiadomość na adres obsługi
 * (`SUPPORT_CONTACT`) z danymi i zapisem zgody.
 *
 * Odpowiedzi bez szczegółów: 200, 400 (złe dane albo brak zgody), 429
 * (z `Retry-After`), 500 (wysyłka się nie udała). Wypełniona pułapka dostaje
 * 200 bez wysyłki, żeby bot nie dostał sygnału, że został rozpoznany.
 *
 * W logu tylko wynik; adres e-mail i treść zgłoszenia nie trafiają do logów.
 */

/**
 * Własny licznik (nie wspólny `strictRateLimit`): 5 zgłoszeń na godzinę z
 * jednego adresu wystarcza salonowi, który poprawia literówkę, a ogranicza
 * zalewanie skrzynki obsługi.
 */
const betaSignupRateLimit = createRateLimit({
  interval: 60 * 60_000,
  limit: 5,
  prefix: "beta-signup",
});

const NO_STORE = { "Cache-Control": "no-store" } as const;

type Outcome = "sent" | "honeypot" | "invalid" | "rate_limited" | "send_failed" | "error";

function logOutcome(outcome: Outcome): void {
  if (outcome === "send_failed" || outcome === "error") {
    logger.error("[BetaSignup] request", { outcome });
    return;
  }
  logger.info("[BetaSignup] request", { outcome });
}

function jsonError(status: number, error: string, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json({ success: false, error }, { status, headers: { ...NO_STORE, ...headers } });
}

const INVALID_MESSAGE = "Sprawdź pola formularza i zaznacz zgodę.";
const RATE_LIMIT_MESSAGE = "Zbyt wiele zgłoszeń. Spróbuj ponownie później.";
const SERVER_ERROR_MESSAGE = "Nie udało się wysłać zgłoszenia. Spróbuj ponownie za chwilę.";

export async function POST(request: Request) {
  try {
    const limit = await betaSignupRateLimit.checkAsync(getClientIp(request));
    if (!limit.success) {
      logOutcome("rate_limited");
      const retryAfterS = Math.max(1, Math.ceil(limit.reset / 1000));
      return jsonError(429, RATE_LIMIT_MESSAGE, { "Retry-After": String(retryAfterS) });
    }

    const bytes = await readBodyBytesWithLimit(request, BETA_SIGNUP_MAX_BODY_BYTES);
    if (bytes === null) {
      logOutcome("invalid");
      return jsonError(400, INVALID_MESSAGE);
    }
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      logOutcome("invalid");
      return jsonError(400, INVALID_MESSAGE);
    }

    const parsed = betaSignupRequestSchema.safeParse(body);
    if (!parsed.success) {
      logOutcome("invalid");
      return jsonError(400, INVALID_MESSAGE);
    }
    if (isBetaHoneypotFilled(parsed.data)) {
      logOutcome("honeypot");
      return NextResponse.json({ success: true }, { headers: NO_STORE });
    }

    const email = buildBetaSignupEmail(parsed.data, new Date());
    // salonId: null — wiadomość do obsługi MyHelper, nie do klienta salonu,
    // więc bez wpisu w `notifications` (ta tabela należy do salonu).
    const result = await sendEmail({ to: SUPPORT_CONTACT, ...email, salonId: null });
    if (!result.success) {
      logOutcome("send_failed");
      return jsonError(500, SERVER_ERROR_MESSAGE);
    }

    logOutcome("sent");
    return NextResponse.json({ success: true }, { headers: NO_STORE });
  } catch {
    // Bez szczegółów błędu w logu: mógłby nieść fragment danych zgłoszenia.
    logOutcome("error");
    return jsonError(500, SERVER_ERROR_MESSAGE);
  }
}
