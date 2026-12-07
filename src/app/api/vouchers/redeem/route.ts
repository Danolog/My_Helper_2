import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { recordFailedVoucherCodeAttempt, voucherCodeAttemptAllowed } from "@/lib/server/voucher-code-attempts";
import { requireVoucherStaff } from "@/lib/server/voucher-definitions";
import { findVoucherByCode, redeemVoucher, voucherRedeemRefusal } from "@/lib/server/voucher-redemption";
import { normalizeVoucherCode } from "@/lib/vouchers/code";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";
import { VOUCHER_REDEEM_REFUSAL_MESSAGES, voucherRedeemSchema } from "@/lib/vouchers/redeem-schema";

/**
 * POST /api/vouchers/redeem — realizacja bonu w salonie (PR bony, część 2). Właściciel i recepcja
 * (`VOUCHER_PANEL_ROLES.redeem`: realizacja to obsługa wizyty; anulowanie i przedłużenie dalej
 * tylko właściciel), salon z sesji, moduł „Bony podarunkowe” włączony.
 * - `{ action: "check", code }` — bon po kodzie: tytuł, saldo, ważność, stan i czy da się go teraz
 *   wykorzystać (`refusal`);
 * - `{ action: "redeem", code, amountGr, appointmentId? }` — odjęcie kwoty od salda (bon na usługę
 *   w całości), opcjonalnie przy wizycie salonu; saldo 0 = bon wykorzystany.
 *
 * Kod tylko w ciele żądania, nigdy w adresie URL ani w logach. Wyszukiwanie wyłącznie w salonie
 * z sesji (bon innego salonu = nieznany kod, 404). Limit nieudanych prób (zły format albo nieznany
 * kod) na konto i na salon → 429 z Retry-After (`voucher-code-attempts.ts`).
 *
 * Kolejność: sesja (401) → salon (404) → rola i moduł (403) → ciało (400) → limit prób (429) →
 * format kodu (400, liczony do limitu) → przy `redeem` tryb tylko do odczytu (403) → bon nieznany
 * (404, liczony do limitu) → odmowa stanu albo salda (409) → wizyta spoza salonu (400) → 200.
 */

const NOT_FOUND_MESSAGE = "Nie znaleziono bonu o tym kodzie w Twoim salonie";
const INVALID_CODE_MESSAGE = "To nie jest kod bonu. Kod ma 16 znaków, np. ABCD-EFGH-JKLM-NPQR.";
const RATE_LIMITED_MESSAGE = "Za dużo nieudanych prób kodu. Spróbuj ponownie za kilka minut.";

function invalidCode() {
  return NextResponse.json(
    { success: false, error: "Validation failed", details: { code: INVALID_CODE_MESSAGE } },
    { status: 400 }
  );
}

export async function POST(request: Request) {
  let salonId: string | null = null;
  try {
    const guard = await requireVoucherStaff(VOUCHER_PANEL_ROLES.redeem);
    if (guard.error) return guard.error;
    const { userId, role } = guard.ctx;
    salonId = guard.ctx.salonId;

    const body: unknown = await request.json().catch(() => undefined);
    const parsed = parseBody(voucherRedeemSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const input = parsed.data;

    const attempt = await voucherCodeAttemptAllowed(salonId, userId);
    if (!attempt.allowed) {
      logger.warn("[Vouchers API] Code attempts limit reached", { salonId, userId });
      return NextResponse.json(
        { success: false, code: "RATE_LIMITED", error: RATE_LIMITED_MESSAGE },
        { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(attempt.retryAfterMs / 1000))) } }
      );
    }

    const code = normalizeVoucherCode(input.code);
    if (code === null) {
      await recordFailedVoucherCodeAttempt(salonId, userId);
      return invalidCode();
    }

    if (input.action === "check") {
      const voucher = await findVoucherByCode(salonId, code);
      if (!voucher) {
        await recordFailedVoucherCodeAttempt(salonId, userId);
        return NextResponse.json({ success: false, error: NOT_FOUND_MESSAGE }, { status: 404 });
      }
      const refusal = voucherRedeemRefusal(voucher, null);
      return NextResponse.json({
        success: true,
        data: { voucher, redeemable: refusal === null, refusal, message: refusal ? VOUCHER_REDEEM_REFUSAL_MESSAGES[refusal] : null },
      });
    }

    const readOnly = await requireWritableSalon(salonId);
    if (readOnly) return readOnly;

    const result = await redeemVoucher(
      salonId,
      { code, amountGr: input.amountGr, appointmentId: input.appointmentId ?? null },
      { kind: "staff", userId }
    );
    if (!result.ok) {
      if (result.error === "not_found") {
        await recordFailedVoucherCodeAttempt(salonId, userId);
        return NextResponse.json({ success: false, error: NOT_FOUND_MESSAGE }, { status: 404 });
      }
      if (result.error === "appointment_not_found") {
        return NextResponse.json(
          { success: false, error: "Validation failed", details: { appointmentId: "Nie znaleziono wizyty w Twoim salonie" } },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { success: false, code: "VOUCHER_NOT_REDEEMABLE", reason: result.error, error: VOUCHER_REDEEM_REFUSAL_MESSAGES[result.error] },
        { status: 409 }
      );
    }

    logger.info("[Vouchers API] Voucher redeemed", {
      salonId,
      voucherId: result.voucher.id,
      redemptionId: result.redemptionId,
      amountGr: result.amountGr,
      userId,
      role,
    });
    return NextResponse.json({
      success: true,
      data: { voucher: result.voucher, redemptionId: result.redemptionId, amountGr: result.amountGr },
    });
  } catch (error) {
    logger.error("[Vouchers API] Redeem failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się obsłużyć bonu" }, { status: 500 });
  }
}
