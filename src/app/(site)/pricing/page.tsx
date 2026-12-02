import { isAIInPlanOpen } from "@/lib/features";
import { PricingPlans } from "./_components/PricingPlans";

/**
 * Cennik `/pricing`. Wyłącznik `AI_IN_PLAN` czytamy na serwerze przy każdym
 * żądaniu (`force-dynamic`): strona statyczna zapamiętałaby stan z chwili
 * buildu, a zamknięcie wyłącznika na usłudze (bez wdrożenia) musi od razu
 * przywrócić zastrzeżenie o wyłączonym AI na karcie planu.
 */
export const dynamic = "force-dynamic";

export default function PricingPage() {
  return <PricingPlans aiInPlanOpen={isAIInPlanOpen()} />;
}
