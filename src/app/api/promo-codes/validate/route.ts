import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { withApiHandler } from "@/lib/api-handler";
import { validatePromoCodeSchema } from "@/lib/api-validation";
import { isPromotionTypeFrozen } from "@/lib/features";
import { requireSalonStaff } from "@/lib/salon-context";
import { promoCodes, promotions } from "@/lib/schema";
import { requirePlanFeature } from "@/lib/server/plan-gate";
import { forSalon } from "@/lib/server/repository";
import type { z } from "zod";
// POST /api/promo-codes/validate - Validate a promo code and return discount info
export const POST = withApiHandler(
  {
    auth: "user",
    schema: validatePromoCodeSchema as z.ZodType<{
      code: string;
      salonId?: string | null;
      serviceId?: string;
    }>,
    logLabel: "[PromoCodes Validate API] POST",
    errorMessage: "Failed to validate promo code",
  },
  async ({ body }) => {
    // Salon WYŁĄCZNIE z sesji. Wcześniej forSalon(body.salonId) pozwalał
    // każdemu zalogowanemu kontu sprawdzać (i zgadywać) kody dowolnego salonu.
    // body.salonId tylko porównywany (inny => 403). Kod sprawdza się przy
    // rezerwacji z panelu, do której ma dostęp właściciel i recepcja.
    const guard = await requireSalonStaff({
      requestedSalonId: body.salonId ?? null,
      roles: ["receptionist"],
    });
    if (guard.error) return guard.error;
    const salonId = guard.ctx.salonId;

    // Kod rabatowy przy rezerwacji z panelu tylko w planie Pro. Na Basic 403
    // zamiast „kod nieważny”: recepcja widzi powód i umawia bez kodu.
    const planRefusal = await requirePlanFeature(salonId, "promotions");
    if (planRefusal) return planRefusal;

    const { code } = body;

    const normalizedCode = code.toUpperCase().trim();

    // Look up the promo code by code + salonId, with joined promotion data
    const [result] = await forSalon(salonId).raw((tx) =>
      tx
      .select({
        promoCode: promoCodes,
        promotion: promotions,
      })
      .from(promoCodes)
      .leftJoin(promotions, eq(promoCodes.promotionId, promotions.id))
      .where(
        and(
          eq(promoCodes.code, normalizedCode),
          eq(promoCodes.salonId, salonId)
        )
      )
      .limit(1)
    );

    if (!result) {
      return NextResponse.json({
        success: true,
        data: {
          valid: false,
          errorType: "not_found",
          reason: "Kod promocyjny nie istnieje. Sprawdź, czy wpisałeś go poprawnie.",
        },
      });
    }

    const { promoCode, promotion } = result;
    const now = new Date();

    // Check if the code has expired
    if (promoCode.expiresAt && new Date(promoCode.expiresAt) < now) {
      return NextResponse.json({
        success: true,
        data: {
          valid: false,
          errorType: "expired",
          reason: "Ten kod promocyjny stracił ważność i nie może być już używany.",
          code: promoCode.code,
        },
      });
    }

    // Check if usage limit has been reached
    if (
      promoCode.usageLimit != null &&
      promoCode.usedCount != null &&
      promoCode.usedCount >= promoCode.usageLimit
    ) {
      return NextResponse.json({
        success: true,
        data: {
          valid: false,
          errorType: "usage_limit",
          reason: `Limit użycia tego kodu został wyczerpany (${promoCode.usedCount}/${promoCode.usageLimit}).`,
          code: promoCode.code,
        },
      });
    }

    // If linked to a promotion, check that the promotion is active and within date range
    if (promotion) {
      // Promocja typu zamrozonego (FROZEN_PROMOTION_TYPES) nie daje rabatu —
      // tak samo odrzuca ja tworzenie wizyty (checkPromotionApplicable).
      if (isPromotionTypeFrozen(promotion.type)) {
        return NextResponse.json({
          success: true,
          data: {
            valid: false,
            errorType: "promotion_inactive",
            reason: "Powiązana promocja jest obecnie niedostępna.",
            code: promoCode.code,
          },
        });
      }

      if (!promotion.isActive) {
        return NextResponse.json({
          success: true,
          data: {
            valid: false,
            errorType: "promotion_inactive",
            reason: "Powiązana promocja nie jest już aktywna.",
            code: promoCode.code,
          },
        });
      }

      if (promotion.startDate && new Date(promotion.startDate) > now) {
        return NextResponse.json({
          success: true,
          data: {
            valid: false,
            errorType: "promotion_not_started",
            reason: "Powiązana promocja jeszcze się nie rozpoczęła.",
            code: promoCode.code,
          },
        });
      }

      if (promotion.endDate && new Date(promotion.endDate) < now) {
        return NextResponse.json({
          success: true,
          data: {
            valid: false,
            errorType: "promotion_ended",
            reason: "Powiązana promocja już się zakończyła.",
            code: promoCode.code,
          },
        });
      }
    }

    // Code is valid -- build the response with discount info
    const response: Record<string, unknown> = {
      valid: true,
      code: promoCode.code,
      promoCodeId: promoCode.id,
      usedCount: promoCode.usedCount,
      usageLimit: promoCode.usageLimit,
      expiresAt: promoCode.expiresAt,
    };

    // Include discount details from the linked promotion
    if (promotion) {
      response.promotionId = promotion.id;
      response.promotionName = promotion.name;
      response.discountType = promotion.type;
      response.discountValue = parseFloat(promotion.value);
      response.conditionsJson = promotion.conditionsJson;
    }

    return NextResponse.json({
      success: true,
      data: response,
    });
  }
);
