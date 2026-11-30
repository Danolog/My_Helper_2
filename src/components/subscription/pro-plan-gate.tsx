"use client";

import { Lock } from "lucide-react";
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

type ProPlanGateProps = {
  /** The name of the blocked feature (e.g., "Asystent AI") */
  featureName: string;
  /** Description of what the feature does */
  featureDescription: string;
  /** List of feature benefits; accepted from callers but not rendered */
  proBenefits?: string[];
  /** Content to show when the salon has AI access */
  children: React.ReactNode;
};

/**
 * Bramka stron AI. Dostęp wyłącznie według `aiAvailable` z serwera (ta sama
 * reguła co bramka tras AI), nie według planu. Podczas ładowania pokazuje
 * szkielet, a treść AI dopiero po potwierdzeniu dostępu — bez migotania.
 * Bez dostępu: nazwa i opis funkcji oraz informacja, co daje dostęp.
 * Nazwa komponentu jest historyczna (AI było kiedyś tylko w planie Pro).
 */
export function ProPlanGate({
  featureName,
  featureDescription,
  children,
}: ProPlanGateProps) {
  const { aiAvailable, loading } = useSubscription();

  if (loading) {
    return (
      <div className="container mx-auto p-6">
        <Skeleton className="h-8 w-64 mb-4" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (aiAvailable === true) {
    return <>{children}</>;
  }

  // Brak dostępu do AI (także brak pola albo błąd odczytu)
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
          <CardContent className="space-y-6">
            <div className="text-center space-y-3">
              <p className="text-sm text-muted-foreground">
                {AI_ACCESS_REQUIRED_MESSAGE}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
