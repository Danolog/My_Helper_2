import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import type { LoyaltySettings, RewardTier } from "@/app/api/salons/[id]/loyalty-settings/route";
import { validateBody, loyaltyRedeemSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { loyaltyPoints, loyaltyTransactions, salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/**
 * Ustawienia programu lojalnościowego salonu z sesji. Polityka RLS `salons`
 * to `tenant_self` (`id = app.current_salon_id`), więc odczyt idzie przez
 * `forSalon(salonId)` z jawnym `eq(salons.id, salonId)` (dwie tamy).
 */
async function findSalonLoyaltySettings(salonId: string) {
  const [salon] = await forSalon(salonId).raw((tx) =>
    tx
      .select({ id: salons.id, settingsJson: salons.settingsJson })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1)
  );
  return salon ?? null;
}
/**
 * POST /api/clients/[id]/loyalty/redeem
 *
 * Redeem loyalty points for a reward.
 * Body:
 *   - rewardTierId: string (the ID of the reward tier to redeem)
 *
 * Steps:
 *   1. Validate the salon's loyalty settings and find the reward tier
 *   2. Check the client has enough points
 *   3. Deduct points from their balance
 *   4. Create a transaction record with negative points
 *   5. Return the updated balance and redemption details
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const { id: clientId } = await params;
    const body = await request.json();
    const validationError = validateBody(loyaltyRedeemSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }
    const { rewardTierId } = body;

    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }
    const salonReadOnly = await requireWritableSalon(salonId);
    if (salonReadOnly) return salonReadOnly;

    // 1. Fetch salon loyalty settings and find the reward tier
    const salon = await findSalonLoyaltySettings(salonId);

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Salon nie znaleziony" },
        { status: 404 }
      );
    }

    const settings = salon.settingsJson as Record<string, unknown> | null;
    const loyaltySettings = settings?.loyalty as LoyaltySettings | undefined;

    if (!loyaltySettings?.enabled) {
      return NextResponse.json(
        { success: false, error: "Program lojalnosciowy nie jest aktywny" },
        { status: 400 }
      );
    }

    // Find the reward tier
    const rewardTier: RewardTier | undefined = loyaltySettings.rewardTiers?.find(
      (tier) => tier.id === rewardTierId
    );

    if (!rewardTier) {
      return NextResponse.json(
        { success: false, error: "Nie znaleziono nagrody o podanym ID" },
        { status: 404 }
      );
    }

    // 2. Check client has enough points
    const [loyaltyRecord] = await forSalon(salonId).raw((tx) =>
      tx
      .select()
      .from(loyaltyPoints)
      .where(
        and(
          eq(loyaltyPoints.clientId, clientId),
          eq(loyaltyPoints.salonId, salonId)
        )
      )
      .limit(1)
    );

    if (!loyaltyRecord) {
      return NextResponse.json(
        {
          success: false,
          error: `Niewystarczająca liczba punktów. Wymagane: ${rewardTier.pointsRequired}, dostępne: 0`,
        },
        { status: 400 }
      );
    }

    if (loyaltyRecord.points < rewardTier.pointsRequired) {
      return NextResponse.json(
        {
          success: false,
          error: `Niewystarczająca liczba punktów. Wymagane: ${rewardTier.pointsRequired}, dostępne: ${loyaltyRecord.points}`,
        },
        { status: 400 }
      );
    }

    // 3. Deduct points from balance
    const newBalance = loyaltyRecord.points - rewardTier.pointsRequired;

    await forSalon(salonId).updateOwned(loyaltyPoints, loyaltyRecord.id, {
      points: newBalance,
      lastUpdated: new Date(),
    });

    // 4. Create transaction record
    const rewardTypeLabel =
      rewardTier.rewardType === "discount"
        ? `Rabat ${rewardTier.rewardValue}%`
        : rewardTier.rewardType === "free_service"
          ? `Darmowa usługa do ${rewardTier.rewardValue} zł`
          : `Produkt gratis do ${rewardTier.rewardValue} zł`;

    const transactionResult = await forSalon(salonId).raw((tx) =>
      tx
      .insert(loyaltyTransactions)
      .values({
        loyaltyId: loyaltyRecord.id,
        pointsChange: -rewardTier.pointsRequired,
        reason: `Wymiana punktów: ${rewardTier.name} (${rewardTypeLabel})`,
        appointmentId: null,
      })
      .returning()
    );

    const transaction = transactionResult[0];
    if (!transaction) {
      throw new Error("Failed to create redemption transaction");
    }

    logger.info(`[Loyalty Redeem] Client ${clientId} redeemed "${rewardTier.name}" for ${rewardTier.pointsRequired} points. Balance: ${loyaltyRecord.points} -> ${newBalance}`);

    // 5. Return success with details
    return NextResponse.json({
      success: true,
      data: {
        redemption: {
          rewardTierId: rewardTier.id,
          rewardName: rewardTier.name,
          rewardType: rewardTier.rewardType,
          rewardValue: rewardTier.rewardValue,
          pointsSpent: rewardTier.pointsRequired,
          transactionId: transaction.id,
        },
        balance: {
          previousPoints: loyaltyRecord.points,
          currentPoints: newBalance,
        },
      },
      message: `Nagroda "${rewardTier.name}" została zrealizowana! Wykorzystano ${rewardTier.pointsRequired} punktów.`,
    });
  } catch (error) {
    logger.error("[Loyalty Redeem API] Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Błąd podczas realizacji nagrody" },
      { status: 500 }
    );
  }
}

/**
 * GET /api/clients/[id]/loyalty/redeem
 *
 * Returns available rewards for redemption based on client's current points.
 * Uses the authenticated user's salon.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const { id: clientId } = await params;

    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 }
      );
    }

    // 1. Fetch salon loyalty settings
    const salon = await findSalonLoyaltySettings(salonId);

    if (!salon) {
      return NextResponse.json(
        { success: false, error: "Salon nie znaleziony" },
        { status: 404 }
      );
    }

    const settings = salon.settingsJson as Record<string, unknown> | null;
    const loyaltySettings = settings?.loyalty as LoyaltySettings | undefined;

    if (!loyaltySettings?.enabled) {
      return NextResponse.json({
        success: true,
        data: {
          enabled: false,
          points: 0,
          availableRewards: [],
          allRewards: [],
        },
      });
    }

    // 2. Get client's current points
    const [loyaltyRecord] = await forSalon(salonId).raw((tx) =>
      tx
      .select()
      .from(loyaltyPoints)
      .where(
        and(
          eq(loyaltyPoints.clientId, clientId),
          eq(loyaltyPoints.salonId, salonId)
        )
      )
      .limit(1)
    );

    const currentPoints = loyaltyRecord?.points ?? 0;

    // 3. Build rewards lists
    const allRewards = (loyaltySettings.rewardTiers || [])
      .map((tier) => ({
        ...tier,
        canRedeem: currentPoints >= tier.pointsRequired,
        pointsNeeded: Math.max(0, tier.pointsRequired - currentPoints),
      }))
      .sort((a, b) => a.pointsRequired - b.pointsRequired);

    const availableRewards = allRewards.filter((r) => r.canRedeem);

    return NextResponse.json({
      success: true,
      data: {
        enabled: true,
        points: currentPoints,
        availableRewards,
        allRewards,
      },
    });
  } catch (error) {
    logger.error("[Loyalty Redeem API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Błąd podczas pobierania nagród" },
      { status: 500 }
    );
  }
}
