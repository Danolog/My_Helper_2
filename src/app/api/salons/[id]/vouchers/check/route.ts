import { NextResponse } from "next/server";
import { isValidUuid, parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { apiRateLimit, getClientIp } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { previewVoucherBalance, voucherBalanceCheckUnavailable } from "@/lib/server/voucher-balance-preview";
import {
  consumePublicVoucherCheckIpAttempt,
  consumePublicVoucherCheckSalonAttempt,
  type VoucherAttemptDecision,
} from "@/lib/server/voucher-code-attempts";
import { normalizeVoucherCode } from "@/lib/vouchers/code";
import { voucherBalanceCheckSchema } from "@/lib/vouchers/redeem-schema";

/**
 * Publiczny podgląd salda bonu na stronie rezerwacji salonu („mam bon”), bez logowania.
 *
 * GET — czy pokazać pole „Mam bon”: `{ available }` (moduł „Bony podarunkowe” włączony).
 * POST `{ code }` — tylko podgląd: tytuł, saldo brutto, ważność, stan i czy bon da się teraz
 * wykorzystać w tym salonie. Nic nie odejmuje (realizacja w salonie, panel `/api/vouchers/redeem`).
 *
 * Warunki (Ethan i Ryan, #744; Ryan, #745): kod tylko w ciele POST, nigdy w adresie ani w logach;
 * wyszukiwanie po skrócie kodu w `forSalon` salonu z adresu; ta sama odpowiedź 404 dla
 * nieznanego kodu i bonu innego salonu; odpowiedź bez imienia obdarowanej i danych kupującej;
 * limit liczony atomowo PRZED wyszukiwaniem: na adres IP (każda próba) i na salon.
 *
 * Kolejność POST: limit IP (429) → id salonu (400) → ciało (400) → format kodu (400) → limit
 * salonu (429) → salon (404) → moduł (403) → bon (404) → 200.
 */

const RATE_LIMITED_MESSAGE = "Za dużo prób sprawdzenia bonu. Spróbuj ponownie za kilka minut.";
const NOT_FOUND_MESSAGE = "Nie znaleziono bonu o tym kodzie w tym salonie. Sprawdź, czy kod jest przepisany bez błędów.";
const SALON_NOT_FOUND_MESSAGE = "Nie znaleziono salonu.";
const UNAVAILABLE_MESSAGE = "Ten salon nie przyjmuje bonów podarunkowych w aplikacji.";
const INVALID_CODE_MESSAGE = "To nie jest kod bonu. Kod ma 16 znaków, np. ABCD-EFGH-JKLM-NPQR.";
export const VOUCHER_CHECK_UNAVAILABLE_CODE = "VOUCHER_CHECK_UNAVAILABLE";

/** Odpowiedzi z kodem bonu w treści nie mogą trafić do pamięci podręcznej przeglądarki ani pośredników. */
const NO_STORE = { "Cache-Control": "no-store" };

type RouteContext = { params: Promise<{ id: string }> };

function rateLimited(retryAfterMs: number) {
  return NextResponse.json(
    { success: false, code: "RATE_LIMITED", error: RATE_LIMITED_MESSAGE },
    { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) } }
  );
}

function invalidSalonId() {
  return NextResponse.json({ success: false, error: "Nieprawidłowy identyfikator salonu" }, { status: 400 });
}

function salonNotFound() {
  return NextResponse.json({ success: false, error: SALON_NOT_FOUND_MESSAGE }, { status: 404, headers: NO_STORE });
}

function blocked(decision: VoucherAttemptDecision): number | null {
  return decision.allowed ? null : decision.retryAfterMs;
}

export async function GET(request: Request, { params }: RouteContext) {
  const limit = await apiRateLimit.checkAsync(getClientIp(request));
  if (!limit.success) return rateLimited(limit.reset);

  const { id: salonId } = await params;
  // Format przed forSalon: kontekst RLS rzutuje się na ::uuid (zły format = 500 z bazy).
  if (!isValidUuid(salonId)) return invalidSalonId();

  try {
    const unavailable = await voucherBalanceCheckUnavailable(salonId);
    if (unavailable === "salon_not_found") return salonNotFound();
    return NextResponse.json({ success: true, data: { available: unavailable === null } });
  } catch (error) {
    logger.error("[Vouchers API] Balance check availability failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się sprawdzić bonów salonu" }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  // Limit IP przed czymkolwiek: każda próba się liczy, także udana i z błędnym formatem.
  const ipRetry = blocked(await consumePublicVoucherCheckIpAttempt(getClientIp(request)));
  if (ipRetry !== null) {
    logger.warn("[Vouchers API] Public balance check limit reached", { scope: "ip" });
    return rateLimited(ipRetry);
  }

  const { id: salonId } = await params;
  if (!isValidUuid(salonId)) return invalidSalonId();

  const body: unknown = await request.json().catch(() => undefined);
  const parsed = parseBody(voucherBalanceCheckSchema, body);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400, headers: NO_STORE });

  const code = normalizeVoucherCode(parsed.data.code);
  if (code === null) {
    return NextResponse.json(
      { success: false, error: "Validation failed", details: { code: INVALID_CODE_MESSAGE } },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    // Limit salonu tuż przed bazą, atomowo (warunek Ethana nr 1 do 2b).
    const salonRetry = blocked(await consumePublicVoucherCheckSalonAttempt(salonId));
    if (salonRetry !== null) {
      logger.warn("[Vouchers API] Public balance check limit reached", { salonId, scope: "salon" });
      return rateLimited(salonRetry);
    }

    const result = await previewVoucherBalance(salonId, code);
    if (!result.ok) {
      if (result.reason === "salon_not_found") return salonNotFound();
      if (result.reason === "module_disabled") {
        return NextResponse.json(
          { success: false, code: VOUCHER_CHECK_UNAVAILABLE_CODE, error: UNAVAILABLE_MESSAGE },
          { status: 403, headers: NO_STORE }
        );
      }
      return NextResponse.json({ success: false, error: NOT_FOUND_MESSAGE }, { status: 404, headers: NO_STORE });
    }

    const { voucher } = result;
    return NextResponse.json(
      { success: true, data: { voucher, usable: voucher.status === "active" && voucher.balanceGr > 0 } },
      { headers: NO_STORE }
    );
  } catch (error) {
    logger.error("[Vouchers API] Public balance check failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się sprawdzić bonu" }, { status: 500, headers: NO_STORE });
  }
}
