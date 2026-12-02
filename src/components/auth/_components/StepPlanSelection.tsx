"use client";

import Link from "next/link";
import {
  Check,
  Crown,
  Zap,
  ArrowRight,
  Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { TRIAL_DAYS } from "@/lib/constants";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT, isPlanPurchaseOpen } from "@/lib/features";
import { PLAN_SUMMARY } from "@/lib/plan-features";
import type { Plan } from "../_hooks/use-registration";

interface StepPlanSelectionProps {
  selectedPlan: string | null;
  plansLoading: boolean;
  /**
   * Komunikat błędu pobrania planów (`null`/brak: plany pobrane). Zamiast
   * pustego kroku bez kart i z nieaktywnym „Dalej” pokazujemy komunikat
   * i przycisk ponowienia (`onRetryPlans`).
   */
  plansError?: string | null | undefined;
  onRetryPlans?: (() => void) | undefined;
  basicPlan: Plan | undefined;
  proPlan: Plan | undefined;
  onSelectPlan: (slug: string) => void;
  onContinue: () => void;
  /**
   * Czy wyłącznik `AI_IN_PLAN` jest otwarty (`isAIInPlanOpen()` z serwera).
   * Przy zamkniętym karta Pro mówi, że funkcje AI są obecnie wyłączone — cała
   * różnica planu Pro to AI, a lista funkcji (z `GET /api/subscription-plans`)
   * wymienia wiersze AI. Bez wartości: zastrzeżenie widoczne (nie obiecujemy AI,
   * gdy stan wyłącznika jest nieznany). Plakietka „Z asystentem AI” tylko przy
   * otwartym — przy zamkniętym obiecywałaby funkcję, która nie działa.
   */
  aiInPlanOpen?: boolean | undefined;
}

export function StepPlanSelection({
  selectedPlan,
  plansLoading,
  plansError = null,
  onRetryPlans,
  basicPlan,
  proPlan,
  onSelectPlan,
  onContinue,
  aiInPlanOpen = false,
}: StepPlanSelectionProps) {
  const purchaseOpen = isPlanPurchaseOpen();

  return (
    <div className="w-full max-w-3xl">
      {/* Step indicator */}
      <div className="flex items-center justify-center gap-3 mb-8">
        <div className="flex items-center gap-2">
          <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary text-primary-foreground font-semibold text-sm">
            1
          </div>
          <span className="text-sm font-medium">Wybierz plan</span>
        </div>
        <div className="w-8 h-px bg-border" />
        <div className="flex items-center gap-2">
          <div className="flex items-center justify-center w-8 h-8 rounded-full bg-muted text-muted-foreground font-semibold text-sm">
            2
          </div>
          <span className="text-sm text-muted-foreground">Dane konta</span>
        </div>
      </div>

      <div className="text-center mb-8">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight mb-2">
          Wybierz plan dla siebie
        </h1>
        <p className="text-muted-foreground">
          Zacznij od {TRIAL_DAYS}-dniowego okresu próbnego bez zobowiązań
        </p>
      </div>

      {plansLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : plansError ? (
        <div
          role="alert"
          className="flex flex-col items-center gap-4 rounded-lg border border-destructive/50 bg-destructive/10 p-6 text-center"
          data-testid="plans-load-error"
        >
          <p className="text-sm text-destructive">{plansError}</p>
          {onRetryPlans && (
            <Button variant="outline" onClick={onRetryPlans}>
              Spróbuj ponownie
            </Button>
          )}
        </div>
      ) : (
        <>
          {/* W lewej kolumnie układu (≥lg) dwie karty obok siebie mieszczą się dopiero od xl. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-6 mb-8">
            {/* Basic Plan Card */}
            {basicPlan && (
              <button
                type="button"
                onClick={() => onSelectPlan("basic")}
                className="text-left"
                data-testid="plan-card-basic"
              >
                <Card
                  className={`relative flex flex-col h-full rounded-[20px] shadow-none transition-all cursor-pointer ${
                    selectedPlan === "basic"
                      ? "border-2 border-primary ring-2 ring-primary/20"
                      : "border-2 border-border hover:border-muted-foreground/40"
                  }`}
                >
                  {selectedPlan === "basic" && (
                    <div className="absolute top-3 right-3">
                      <div className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground">
                        <Check className="h-4 w-4" />
                      </div>
                    </div>
                  )}
                  <CardHeader className="pb-3">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-secondary">
                        <Zap className="h-5 w-5 text-secondary-foreground" />
                      </div>
                      <CardTitle className="text-xl">
                        {basicPlan.name}
                      </CardTitle>
                    </div>
                    <CardDescription>
                      {PLAN_SUMMARY.basic}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex-1 flex flex-col">
                    <div className="mb-4">
                      <PlanPriceHeadline
                        price={basicPlan.priceMonthly}
                        className="text-3xl font-bold"
                        data-testid="plan-price-basic"
                      />
                    </div>
                    <div className="space-y-2 flex-1">
                      {basicPlan.features.slice(0, 5).map((feature, idx) => (
                        <div key={idx} className="flex items-start gap-2">
                          <Check className="h-4 w-4 text-success shrink-0 mt-0.5" />
                          <span className="text-sm">{feature}</span>
                        </div>
                      ))}
                      {basicPlan.features.length > 5 && (
                        <p className="text-xs text-muted-foreground pl-6">
                          +{basicPlan.features.length - 5} więcej funkcji
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </button>
            )}

            {/* Pro Plan Card */}
            {proPlan && (
              <button
                type="button"
                onClick={() => onSelectPlan("pro")}
                className="text-left"
                data-testid="plan-card-pro"
              >
                <Card
                  className={`relative flex flex-col h-full rounded-[20px] shadow-none transition-all cursor-pointer ${
                    selectedPlan === "pro"
                      ? "border-2 border-primary ring-2 ring-primary/20"
                      : "border-2 border-border hover:border-muted-foreground/40"
                  }`}
                >
                  {aiInPlanOpen && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                      <Badge className="px-3 py-0.5 text-xs shadow-sm">
                        Z asystentem AI
                      </Badge>
                    </div>
                  )}
                  {selectedPlan === "pro" && (
                    <div className="absolute top-3 right-3">
                      <div className="flex items-center justify-center w-6 h-6 rounded-full bg-primary text-primary-foreground">
                        <Check className="h-4 w-4" />
                      </div>
                    </div>
                  )}
                  <CardHeader className="pb-3 pt-6">
                    <div className="flex items-center gap-2 mb-1">
                      <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-primary/10">
                        <Crown className="h-5 w-5 text-primary" />
                      </div>
                      <CardTitle className="text-xl">
                        {proPlan.name}
                      </CardTitle>
                    </div>
                    <CardDescription>
                      {PLAN_SUMMARY.pro}
                    </CardDescription>
                    {!aiInPlanOpen && (
                      <p
                        className="text-sm font-medium text-muted-foreground"
                        data-testid="plan-ai-disabled-note"
                      >
                        {AI_DISABLED_MESSAGE}
                      </p>
                    )}
                  </CardHeader>
                  <CardContent className="flex-1 flex flex-col">
                    <div className="mb-4">
                      <PlanPriceHeadline
                        price={proPlan.priceMonthly}
                        className="text-3xl font-bold"
                        data-testid="plan-price-pro"
                      />
                    </div>
                    <div className="space-y-2 flex-1">
                      {proPlan.features.slice(0, 5).map((feature, idx) => (
                        <div key={idx} className="flex items-start gap-2">
                          <Check className="h-4 w-4 text-success shrink-0 mt-0.5" />
                          <span className="text-sm font-medium">
                            {feature}
                          </span>
                        </div>
                      ))}
                      {proPlan.features.length > 5 && (
                        <p className="text-xs text-muted-foreground pl-6">
                          +{proPlan.features.length - 5} więcej funkcji
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </button>
            )}
          </div>

          {/* Jeden przypis pod kartami: gwiazdka przy każdej cenie odsyła tutaj.
              Przy zamkniętym zakupie pod nim to samo zdanie co na /pricing. */}
          {(basicPlan || proPlan) && (
            <div className="-mt-4 mb-6 space-y-1 text-center">
              <PlanPriceFootnote />
              {!purchaseOpen && (
                <p
                  className="text-xs text-muted-foreground"
                  data-testid="plan-purchase-closed-note"
                >
                  {PURCHASE_CLOSED_NO_CHARGE_TEXT}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-col items-center gap-4">
            <Button
              size="lg"
              onClick={onContinue}
              disabled={!selectedPlan}
              className="min-w-[200px]"
            >
              Dalej
              <ArrowRight className="h-4 w-4 ml-2" />
            </Button>
            <div className="text-center text-sm text-muted-foreground">
              Masz już konto?{" "}
              <Link href="/login" className="text-primary hover:underline">
                Zaloguj się
              </Link>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
