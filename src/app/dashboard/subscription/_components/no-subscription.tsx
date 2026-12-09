"use client";

import { CreditCard } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { PanelPurchase } from "./panel-purchase";
import type { AllPlansMap, ChangePlanHandler } from "../_types";

interface NoSubscriptionProps {
  /** Lista planów (nazwy i ceny netto planów do wyboru przy zakupie). */
  allPlans: AllPlansMap;
  /** Poziom AI z serwera (aiTier): przy `none` lista funkcji w wyborze planu ma dopisek przy wierszach AI. */
  aiTier: AITier;
  changePlanLoading: boolean;
  onChangePlan: ChangePlanHandler;
}

/**
 * Salon bez wiersza subskrypcji kupuje plan tutaj, w panelu (PanelPurchase):
 * wybiera plan (domyślnie SOLD_PLAN_SLUG), bez zdania o dniach próbnych — okresu próbnego nie ma. Bez odnośnika do
 * /pricing: cennik odsyła zalogowanego salonu z powrotem do panelu.
 */
export function NoSubscription({ allPlans, aiTier, changePlanLoading, onChangePlan }: NoSubscriptionProps) {
  return (
    <Card>
      <CardHeader className="text-center">
        <div className="flex justify-center mb-4">
          <div className="flex items-center justify-center w-16 h-16 rounded-full bg-muted">
            <CreditCard className="h-8 w-8 text-muted-foreground" />
          </div>
        </div>
        <CardTitle className="text-xl">Brak aktywnej subskrypcji</CardTitle>
        <CardDescription className="text-base">
          Nie masz jeszcze aktywnego planu.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center">
        <PanelPurchase
          id="no-subscription-accept-terms"
          className="w-full max-w-md text-center"
          allPlans={allPlans}
          aiTier={aiTier}
          changePlanLoading={changePlanLoading}
          onChangePlan={onChangePlan}
          trialActive={false}
          closedTestId="no-subscription-purchase-closed"
        />
      </CardContent>
    </Card>
  );
}
