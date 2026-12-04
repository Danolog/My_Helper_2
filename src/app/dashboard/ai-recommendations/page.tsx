"use client";

import Link from "next/link";
import { ChevronRight, Lightbulb, TrendingUp } from "lucide-react";
import { BackLink } from "@/components/dashboard/back-link";
import { DailyRecommendations } from "@/components/dashboard/daily-recommendations";
import { WeeklyRecommendations } from "@/components/dashboard/weekly-recommendations";
import { ProPlanGate } from "@/components/subscription/pro-plan-gate";
import { AI_RECOMMENDATIONS_TIER } from "@/lib/ai/plan-ai-limits";

function AiRecommendationsContent() {
  return (
    <div className="container mx-auto min-w-0 p-4 sm:p-6">
      <div className="mb-6 space-y-2">
        <BackLink href="/dashboard/ai-assistant" label="Wróć do asystenta AI" />
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-bold sm:text-2xl">
            <Lightbulb className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
            Rekomendacje AI
          </h1>
          <p className="text-muted-foreground">
            Rekomendacje na jutro i plan na przyszły tydzień, na podstawie danych Twojego salonu
          </p>
        </div>
      </div>

      <div className="min-w-0" data-testid="ai-recommendations-list">
        <DailyRecommendations />
        <WeeklyRecommendations />
      </div>

      <Link
        href="/dashboard/ai-assistant/trends"
        className="flex min-h-11 items-center gap-3 rounded-lg border bg-card p-4 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <TrendingUp className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Analiza trendów</span>
          <span className="block text-sm text-muted-foreground">
            Rosnące i malejące trendy w usługach salonu
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Link>
    </div>
  );
}

export default function AiRecommendationsPage() {
  return (
    <ProPlanGate
      featureName="Rekomendacje AI"
      featureDescription="Sztuczna inteligencja analizuje dane Twojego salonu i podpowiada, co przygotować na jutro i na przyszły tydzień."
      requiredTier={AI_RECOMMENDATIONS_TIER}
      proBenefits={[
        "Rekomendacje na jutro: grafik, klientki, przygotowanie",
        "Plan na przyszły tydzień: obłożenie i przychód",
        "Analiza trendów w usługach",
      ]}
    >
      <AiRecommendationsContent />
    </ProPlanGate>
  );
}
