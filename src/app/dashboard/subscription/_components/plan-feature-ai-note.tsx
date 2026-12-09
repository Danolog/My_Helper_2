import { AI_DISABLED_MESSAGE, type AITier } from "@/lib/ai/plan-ai-limits";
import { PLAN_AI_FEATURE_ROWS } from "@/lib/plan-features";

interface PlanFeatureAiNoteProps {
  /** Wiersz listy funkcji planu. */
  feature: string;
  /** Poziom AI z serwera (aiTier); `none` = AI nie działa (np. zamknięte AI_IN_PLAN). */
  aiTier: AITier;
}

/**
 * Dopisek `AI_DISABLED_MESSAGE` przy wierszu AI listy funkcji planu
 * (`PLAN_AI_FEATURE_ROWS`), gdy poziom AI to `none`: lista nie może sugerować,
 * że AI działa. Jedna reguła dla karty obecnego planu i wyboru planu przy
 * zakupie; dla innych wierszy i poziomów nic nie renderuje.
 */
export function PlanFeatureAiNote({ feature, aiTier }: PlanFeatureAiNoteProps) {
  if (aiTier !== "none" || !PLAN_AI_FEATURE_ROWS.includes(feature)) return null;
  return (
    <span className="block text-xs text-muted-foreground" data-testid="plan-ai-disabled-note">
      {AI_DISABLED_MESSAGE}
    </span>
  );
}
