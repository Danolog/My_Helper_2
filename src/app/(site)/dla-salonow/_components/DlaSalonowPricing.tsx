"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Crown, Scissors } from "lucide-react";
import { RegisterLink } from "@/components/auth/register-link";
import {
  PlanNetPriceFootnote,
  PlanNetPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AI_DISABLED_MESSAGE } from "@/lib/ai/plan-ai-limits";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT, isPlanPurchaseOpen } from "@/lib/features";
import { PLANS_ON_SALE, SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { PLAN_AI_FEATURE_ROWS, PRO_INCLUDES_BASIC, featuresFor } from "@/lib/plan-features";
import { PLAN_AFTER_TRIAL_TEXT, trialOfferText } from "@/lib/trial-offer";

// Pełne listy funkcji pochodzą z src/lib/plan-features.ts (featuresFor) — tu
// nie wpisujemy własnych pozycji i nie bierzemy list z API (pilnują
// PlanFeaturesSingleSource.test.tsx i marketing-truth.test.ts). Nazwa i cena
// planów w sprzedaży pochodzą z /api/subscription-plans, jak na cenniku.
type Plan = {
  id: string;
  name: string;
  slug: string;
  priceMonthly: string;
  features: string[];
  isActive: boolean;
};

const LOAD_ERROR = "Nie udało się załadować planów cenowych. Spróbuj ponownie później.";

interface DlaSalonowPricingProps {
  /**
   * Czy wyłącznik `AI_IN_PLAN` jest otwarty (`isAIInPlanOpen()` ze strony
   * serwerowej, odczyt przy każdym żądaniu). Przy zamkniętym każda karta, której
   * lista ma wiersz z `PLAN_AI_FEATURE_ROWS`, mówi, że funkcje AI są obecnie
   * wyłączone. Bez wartości: zastrzeżenie widoczne (fail-closed).
   */
  aiInPlanOpen?: boolean | undefined;
}

export function DlaSalonowPricing({ aiInPlanOpen = false }: DlaSalonowPricingProps) {
  const footnoteId = useId();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function fetchPlans() {
      try {
        const res = await fetch("/api/subscription-plans");
        if (!res.ok) throw new Error("Failed to fetch plans");
        const data = await res.json();
        if (data.success) {
          if (!cancelled) setPlans(data.data);
        } else {
          throw new Error(data.error || "Unknown error");
        }
      } catch {
        if (!cancelled) setError(LOAD_ERROR);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchPlans();
    return () => {
      cancelled = true;
    };
  }, []);

  // Karty tylko wtedy, gdy API zwróciło każdy plan w sprzedaży (jak na cenniku).
  const cards = PLANS_ON_SALE.map((slug) => plans.find((p) => p.slug === slug));
  const allPlansLoaded = cards.every((plan): plan is Plan => plan !== undefined);

  return (
    <section id="pricing" className="border-t border-border bg-background py-20 md:py-28" aria-labelledby="pricing-heading">
      <div className="container mx-auto px-4">
        <div className="mx-auto mb-14 max-w-2xl text-center">
          <h2 id="pricing-heading" className="text-3xl font-bold tracking-tight text-foreground md:text-5xl">
            Dwa plany. Wszystko z listy na karcie w cenie planu, bez ukrytych kosztów.
          </h2>
          <p className="mt-4 text-lg text-muted-foreground">
            Przejrzyste zasady. {trialOfferText()}
          </p>
        </div>

        <div className="mx-auto max-w-4xl">
          {loading ? (
            <div className="grid gap-6 md:grid-cols-2">
              <div className="h-96 animate-pulse rounded-2xl bg-muted" />
              <div className="h-96 animate-pulse rounded-2xl bg-muted" />
            </div>
          ) : error || !allPlansLoaded ? (
            <p className="text-center font-medium text-destructive">{error ?? LOAD_ERROR}</p>
          ) : (
            <>
              <div className="grid gap-6 md:grid-cols-2">
                {cards.map((plan) => {
                  // Pełna lista z wierszami AI, jak na cenniku.
                  const features = featuresFor(plan.slug, null);
                  // Plan rozszerzający Basic: jego dodatki to funkcje AI.
                  const extendsBasic = features.includes(PRO_INCLUDES_BASIC);
                  const PlanIcon = extendsBasic ? Crown : Scissors;
                  // Karta z wierszem AI: przy zamkniętym AI_IN_PLAN ma zastrzeżenie.
                  const hasAIRows = features.some((row) => PLAN_AI_FEATURE_ROWS.includes(row));
                  return (
                    <Card
                      key={plan.slug}
                      className="flex h-full flex-col rounded-2xl border-border bg-card shadow-[var(--shadow-warm-lg)]"
                      data-testid={`plan-card-${plan.slug}`}
                    >
                      <CardHeader className="px-8 pt-8 pb-4">
                        <div className="flex items-center gap-3">
                          <span className="flex size-11 items-center justify-center rounded-xl bg-secondary text-primary" aria-hidden="true">
                            <PlanIcon className="size-5" />
                          </span>
                          <CardTitle className="text-2xl font-bold tracking-tight">
                            {plan.name}
                          </CardTitle>
                        </div>
                        {hasAIRows && !aiInPlanOpen && (
                          <p
                            className="text-sm font-medium text-muted-foreground"
                            data-testid="plan-extras-disabled-note"
                          >
                            {AI_DISABLED_MESSAGE}
                          </p>
                        )}
                      </CardHeader>
                      <CardContent className="flex flex-1 flex-col px-8 pb-8">
                        <div className="mb-6 border-b border-border pb-6">
                          <PlanNetPriceHeadline
                            price={plan.priceMonthly}
                            className="text-4xl font-bold tracking-tight"
                            footnoteId={footnoteId}
                          />
                        </div>
                        <ul className="flex-1 space-y-3">
                          {features.map((feature) => (
                            <li key={feature} className="flex items-start gap-3">
                              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-primary" aria-hidden="true">
                                <Check className="size-3.5" />
                              </span>
                              <span className="text-base" data-testid="plan-feature">{feature}</span>
                            </li>
                          ))}
                        </ul>
                        {/* Rejestracja tylko z karty planu okresu próbnego: okres próbny
                            zakłada serwer na SOLD_PLAN_SLUG, bez wyboru planu. */}
                        {plan.slug === SOLD_PLAN_SLUG ? (
                          <Button asChild className="mt-8 h-12 w-full rounded-xl text-base" size="lg">
                            <RegisterLink href="/register">
                              Zacznij za darmo
                              <ArrowRight className="ml-2 size-5" aria-hidden="true" />
                            </RegisterLink>
                          </Button>
                        ) : (
                          <p
                            className="mt-8 text-center text-base text-muted-foreground"
                            data-testid="plan-after-trial-note"
                          >
                            {PLAN_AFTER_TRIAL_TEXT}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
              {/* Jeden przypis pod kartami: ceny z gwiazdką są netto, doliczamy VAT.
                  Przy zamkniętym zakupie to samo zdanie co na /pricing i w rejestracji. */}
              <div className="mt-6 space-y-1 text-center">
                <PlanNetPriceFootnote id={footnoteId} />
                {!isPlanPurchaseOpen() && (
                  <p className="text-xs text-muted-foreground" data-testid="plan-purchase-closed-note">
                    {PURCHASE_CLOSED_NO_CHARGE_TEXT}
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        <div className="mt-10 text-center">
          <Button asChild variant="link" className="text-base text-muted-foreground hover:text-foreground">
            <Link href="/pricing">
              Zobacz pełną listę funkcji
              <ArrowRight className="ml-2 size-4" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
