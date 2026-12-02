"use client";

import Link from "next/link";
import { Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useSubscription } from "@/hooks/use-subscription";
import { AI_ACCESS_REQUIRED_MESSAGE } from "@/lib/ai/access-message";
import {
  AI_PRO_ONLY_MESSAGE,
  aiTierMeets,
  type RequiredAITier,
} from "@/lib/ai/plan-ai-limits";
import { isPlanOnSale } from "@/lib/plan-catalog";

/** Oznaczenie funkcji spoza planu Basic. Informacja, nie oferta zakupu. */
export const PRO_FEATURE_BADGE = "Dostępne w planie Pro";

type ProPlanGateProps = {
  /** The name of the blocked feature (e.g., "Asystent AI") */
  featureName: string;
  /** Description of what the feature does */
  featureDescription: string;
  /** List of feature benefits; accepted from callers but not rendered */
  proBenefits?: string[];
  /**
   * Poziom AI potrzebny stronie. Domyślnie `full` (pełne AI, plan Pro) — jak
   * bramka tras: strona bez wpisu jest tylko dla Pro (deny by default).
   * `cheap` tylko dla stron, które Basic też ma (np. zużycie AI).
   */
  requiredTier?: RequiredAITier;
  /** Content to show when the salon has the required AI tier */
  children: React.ReactNode;
};

function GateCard({
  featureName,
  featureDescription,
  children,
}: {
  featureName: string;
  featureDescription: string;
  children: React.ReactNode;
}) {
  return (
    <div className="container mx-auto p-6">
      <div className="max-w-2xl mx-auto">
        <Card className="border-2 border-dashed border-muted-foreground/30">
          <CardHeader className="text-center pb-4">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
              <Lock className="h-8 w-8 text-muted-foreground" />
            </div>
            <CardTitle className="text-2xl">{featureName}</CardTitle>
            <CardDescription className="text-base">
              {featureDescription}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">{children}</CardContent>
        </Card>
      </div>
    </div>
  );
}

/**
 * Bramka stron AI według poziomu AI z serwera (`aiTier` z
 * `/api/subscriptions/current`, ta sama reguła co bramka tras AI), nie według
 * planu. Podczas ładowania pokazuje szkielet, a treść AI dopiero po
 * potwierdzeniu poziomu — bez migotania.
 *
 * - poziom wystarcza → treść strony;
 * - Basic (`cheap`) na stronie Pro → oznaczenie „Dostępne w planie Pro” i tekst
 *   odmowy serwera (`AI_PRO_ONLY_MESSAGE`); przycisk do planu tylko wtedy,
 *   gdy Pro jest w sprzedaży (`isPlanOnSale("pro")`) — bez obietnicy zakupu,
 *   którego nie ma;
 * - brak AI (`none`, także brak pola albo błąd odczytu) → tekst o subskrypcji,
 *   bez cen i bez przycisków.
 *
 * Nazwa komponentu jest historyczna (AI było kiedyś tylko w planie Pro).
 */
export function ProPlanGate({
  featureName,
  featureDescription,
  requiredTier = "full",
  children,
}: ProPlanGateProps) {
  const { aiTier, loading } = useSubscription();

  if (loading) {
    return (
      <div className="container mx-auto p-6">
        <Skeleton className="h-8 w-64 mb-4" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (aiTierMeets(aiTier, requiredTier)) {
    return <>{children}</>;
  }

  if (aiTier === "cheap") {
    return (
      <GateCard featureName={featureName} featureDescription={featureDescription}>
        <div className="text-center space-y-3">
          <Badge variant="secondary">{PRO_FEATURE_BADGE}</Badge>
          <p className="text-sm text-muted-foreground">{AI_PRO_ONLY_MESSAGE}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="outline" size="sm" asChild>
            <Link href="/dashboard/ai-usage">Zobacz zużycie AI</Link>
          </Button>
          {isPlanOnSale("pro") && (
            <Button size="sm" asChild>
              <Link href="/dashboard/subscription">Zobacz plan Pro</Link>
            </Button>
          )}
        </div>
      </GateCard>
    );
  }

  // Brak dostępu do AI (także brak pola albo błąd odczytu)
  return (
    <GateCard featureName={featureName} featureDescription={featureDescription}>
      <div className="text-center space-y-3">
        <p className="text-sm text-muted-foreground">
          {AI_ACCESS_REQUIRED_MESSAGE}
        </p>
      </div>
    </GateCard>
  );
}
