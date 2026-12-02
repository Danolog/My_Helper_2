import { eq, and, gte, count } from "drizzle-orm";
import { isProAIError, requireAIAccess } from "@/lib/ai/gate";
import { planAILimitsFor } from "@/lib/ai/plan-ai-limits";
// Cost-per-use map shared with the hard budget limits (single source of truth)
import {
  COST_MAP,
  DEFAULT_COST_PER_USE,
  getMonthlyAIUsage,
  getPlanAIBudgetLimits,
  isMonthlyAILimitReached,
  type AIBudgetUsage,
} from "@/lib/ai/usage-limits";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { aiGeneratedMedia } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

// ────────────────────────────────────────────────────────────
// GET /api/ai/usage — AI usage statistics for the current salon
//
// Basic (poziom `cheap`): `{ success, tier, cheapCalls, cheapLimit,
// limitReached }` — sam licznik wywołań tanich funkcji w bieżącym miesiącu;
// bez żadnych kwot USD, bo sufit USD Basic nie jest komunikowany salonowi.
// `cheapCalls` jest przycięte do `cheapLimit` (równoległe wywołania mogą
// przekroczyć limit o kilka), a `limitReached` mówi, czy bramka odmówi
// kolejnego wywołania — także gdy odmowa wynika z sufitu USD przed setnym
// wywołaniem (np. po zmianie z Pro na Basic w trakcie miesiąca).
// Pro (poziom `full`): `{ success, tier, costUSD, budgetUSD, limitReached, … }`
// — koszt i budżet bieżącego miesiąca (te same, które liczy bramka) oraz
// statystyki z okresu `period`.
// `limitReached` liczy `isMonthlyAILimitReached` — ta sama reguła co
// `checkAIBudget`.
// ────────────────────────────────────────────────────────────

const STATS_ERROR_MESSAGE = "Błąd pobierania statystyk";

function statsError(error: unknown): Response {
  // Sama nazwa i kod błędu: komunikat błędu zapytania niesie jego parametry.
  const { errorName, errorCode } = toErrorIdentity(error);
  logger.error("[AI Usage] Error fetching usage stats", { errorName, code: errorCode });
  return Response.json({ error: STATS_ERROR_MESSAGE }, { status: 500 });
}

export async function GET(req: Request) {
  // Basic i Pro, bez limitów: strona zużycia ma działać także po wyczerpaniu
  // limitu wywołań albo budżetu.
  const access = await requireAIAccess();
  if (isProAIError(access)) return access;
  const { salonId, planSlug } = access;

  // Bramka daje poziom tylko planom z rejestru, więc brak limitów to błąd
  // spójności — odmowa jak przy niepoliczalnym zużyciu, bez danych.
  const planLimits = planAILimitsFor(planSlug);
  if (!planLimits) {
    logger.warn("[AI Usage] Plan without AI limits", { salonId });
    return Response.json({ error: STATS_ERROR_MESSAGE }, { status: 500 });
  }

  let month: AIBudgetUsage;
  try {
    month = await getMonthlyAIUsage(salonId);
  } catch (error) {
    return statsError(error);
  }

  const planBudget = getPlanAIBudgetLimits(planLimits);
  const limitReached = isMonthlyAILimitReached(month, planBudget);

  if (planLimits.tier === "cheap") {
    return Response.json({
      success: true,
      tier: planLimits.tier,
      cheapCalls: Math.min(month.cheapCallCount, planLimits.monthlyCalls),
      cheapLimit: planLimits.monthlyCalls,
      limitReached,
    });
  }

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
      tier: planLimits.tier,
      costUSD: month.totalCostUSD,
      budgetUSD: planBudget.monthlyBudgetUSD,
      limitReached,
      period,
      startDate: startDate.toISOString(),
      usage,
      totalMediaCost: totalCost.toFixed(2),
      note: `Koszty obejmują media (obrazy, banery) oraz tekst AI (asystent, podsumowania wizyt, wyszukiwanie). Szacunek tekstu: ~$${textCostPerUse}/zapytanie.`,
    });
  } catch (error) {
    return statsError(error);
  }
}
