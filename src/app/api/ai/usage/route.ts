import { eq, and, gte, count } from "drizzle-orm";
import { isProAIError, requireProPlan } from "@/lib/ai/gate";
// Cost-per-use map shared with the hard budget limits (single source of truth)
import { COST_MAP, DEFAULT_COST_PER_USE } from "@/lib/ai/usage-limits";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";
import { aiGeneratedMedia } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

// ────────────────────────────────────────────────────────────
// GET /api/ai/usage — AI usage statistics for the current salon
// ────────────────────────────────────────────────────────────

export async function GET(req: Request) {
  // Tylko plan: strona zużycia ma działać także przy wyczerpanym budżecie
  const proResult = await requireProPlan();
  if (isProAIError(proResult)) return proResult;
  const { salonId } = proResult;

  const { searchParams } = new URL(req.url);
  const period = searchParams.get("period") || "month";

  // Calculate date range based on period
  const now = new Date();
  const startDate = new Date(now);

  if (period === "week") {
    startDate.setDate(startDate.getDate() - 7);
  } else if (period === "month") {
    startDate.setMonth(startDate.getMonth() - 1);
  } else {
    // Default to year for any other value
    startDate.setFullYear(startDate.getFullYear() - 1);
  }

  try {
    // Count generated media grouped by type and provider
    const mediaStats = await forSalon(salonId).raw((tx) =>
      tx
        .select({
          type: aiGeneratedMedia.type,
          provider: aiGeneratedMedia.provider,
          count: count(),
        })
        .from(aiGeneratedMedia)
        .where(
          and(
            eq(aiGeneratedMedia.salonId, salonId),
            gte(aiGeneratedMedia.createdAt, startDate),
          ),
        )
        .groupBy(aiGeneratedMedia.type, aiGeneratedMedia.provider)
    );

    // Build usage summary with estimated costs
    const usage = mediaStats.map((stat) => {
      const key = `${stat.type}:${stat.provider}`;
      const costPerUse = COST_MAP[key] ?? DEFAULT_COST_PER_USE;
      const estimatedCost = stat.count * costPerUse;

      return {
        type: stat.type,
        provider: stat.provider,
        count: stat.count,
        estimatedCost: estimatedCost.toFixed(2),
        costPerUse,
      };
    });

    const totalCost = usage.reduce(
      (sum, u) => sum + parseFloat(u.estimatedCost),
      0,
    );

    const textCostPerUse =
      COST_MAP[`text:${CHAT_PROVIDER_ID}`] ?? DEFAULT_COST_PER_USE;

    return Response.json({
      success: true,
      period,
      startDate: startDate.toISOString(),
      usage,
      totalMediaCost: totalCost.toFixed(2),
      note: `Koszty obejmują media (obrazy, banery) oraz tekst AI (asystent, podsumowania wizyt, wyszukiwanie). Szacunek tekstu: ~$${textCostPerUse}/zapytanie.`,
    });
  } catch (error) {
    logger.error("[AI Usage] Error fetching usage stats", { error });
    return Response.json(
      { error: "Blad pobierania statystyk" },
      { status: 500 },
    );
  }
}
