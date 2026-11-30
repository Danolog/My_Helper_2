"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TRIAL_DAYS } from "@/lib/constants";
import { SOLD_PLAN_SLUG } from "@/lib/plan-catalog";
import { planHighlights } from "@/lib/plan-features";
import { planPriceText } from "@/lib/plan-price";

// Lista funkcji pochodzi z src/lib/plan-features.ts — tu nie wpisujemy
// własnych pozycji (pilnuje PlanFeaturesSingleSource.test.tsx). Nazwa i cena
// planu w sprzedaży pochodzą z /api/subscription-plans, jak na cenniku.
type Plan = {
  id: string;
  name: string;
  slug: string;
  priceMonthly: string;
  features: string[];
  isActive: boolean;
};

const LOAD_ERROR = "Nie udało się załadować planów cenowych. Spróbuj ponownie później.";

export function DlaSalonowPricing() {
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

  const soldPlan = plans.find((p) => p.slug === SOLD_PLAN_SLUG);

  return (
    <section id="pricing" className="border-t border-border bg-background py-20 md:py-28" aria-labelledby="pricing-heading">
      <div className="container mx-auto px-4">
        <div className="mx-auto mb-14 max-w-2xl text-center">
          <h2 id="pricing-heading" className="text-3xl font-bold tracking-tight text-foreground md:text-5xl">
            Jeden plan. Wszystko z listy poniżej w cenie, bez ukrytych kosztów.
          </h2>
          <p className="mt-4 text-lg text-muted-foreground">
            Przejrzyste zasady. {TRIAL_DAYS}-dniowy okres próbny.
          </p>
        </div>

        <div className="mx-auto max-w-md">
          {loading ? (
            <div className="h-96 animate-pulse rounded-2xl bg-muted" />
          ) : error || !soldPlan ? (
            <p className="font-medium text-destructive">{error ?? LOAD_ERROR}</p>
          ) : (
            <Card className="flex h-full flex-col rounded-2xl border-border bg-card shadow-[var(--shadow-warm-lg)]">
              <CardHeader className="px-8 pt-8 pb-4">
                <div className="flex items-center gap-3">
                  <span className="flex size-11 items-center justify-center rounded-xl bg-secondary text-primary" aria-hidden="true">
                    <Scissors className="size-5" />
                  </span>
                  <CardTitle className="text-2xl font-bold tracking-tight">
                    {soldPlan.name}
                  </CardTitle>
                </div>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col px-8 pb-8">
                <div className="mb-6 border-b border-border pb-6">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="text-4xl font-bold tracking-tight" data-testid="plan-price">
                      {planPriceText(soldPlan.priceMonthly)}
                    </span>
                    <span className="text-base text-muted-foreground"> / mies.</span>
                  </div>
                </div>
                <ul className="flex-1 space-y-3">
                  {planHighlights(SOLD_PLAN_SLUG, 5).map((feature) => (
                    <li key={feature} className="flex items-start gap-3">
                      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-primary" aria-hidden="true">
                        <Check className="size-3.5" />
                      </span>
                      <span className="text-base" data-testid="plan-feature">{feature}</span>
                    </li>
                  ))}
                </ul>
                <Button asChild className="mt-8 h-12 w-full rounded-xl text-base" size="lg">
                  <Link href={`/register?plan=${SOLD_PLAN_SLUG}`}>
                    Zacznij za darmo
                    <ArrowRight className="ml-2 size-5" aria-hidden="true" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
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
