"use client";

import Link from "next/link";
import { Lock } from "lucide-react";
import { usePlanFeatureState } from "@/components/dashboard/plan-scope-provider";
import { PRO_FEATURE_BADGE } from "@/components/subscription/pro-plan-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isPlanPurchaseOpen, type PlanModuleFeature } from "@/lib/features";
import { isPlanOnSale } from "@/lib/plan-catalog";
import { PLAN_CHANGE_CONTACT_TEXT } from "@/lib/support-contact";
import { cn } from "@/lib/utils";

/** Nazwa i krótki opis funkcji planu Pro na karcie „Dostępne w planie Pro”. */
export const PLAN_FEATURE_COPY: Readonly<Record<PlanModuleFeature, { title: string; description: string }>> = {
  inventory: {
    title: "Magazyn",
    description: "Stany produktów, zużycie materiałów przy wizytach i alerty niskiego stanu.",
  },
  promotions: {
    title: "Rabaty i kody rabatowe",
    description: "Rabat procentowy lub kwotowy i kody rabatowe przy rezerwacji w panelu.",
  },
  reportsAdvanced: {
    title: "Raporty zaawansowane",
    description: "Materiały, rentowność usług, wynagrodzenia, obłożenie, anulacje i porównania okresów.",
  },
};

/**
 * Wezwanie do planu Pro: przycisk do subskrypcji, gdy Pro jest w sprzedaży
 * i zakup jest otwarty; przy zamkniętym zakupie adres do zmiany planu (ta sama
 * reguła co `ProPlanGate`). Bez Pro w sprzedaży — nic, bez obietnic.
 */
export function PlanProAction({ className }: { className?: string }) {
  if (!isPlanOnSale("pro")) return null;
  if (!isPlanPurchaseOpen()) {
    return (
      <p className={cn("text-sm text-muted-foreground", className)} data-testid="plan-change-contact">
        {PLAN_CHANGE_CONTACT_TEXT}
      </p>
    );
  }
  return (
    <Button size="sm" asChild className={className}>
      <Link href="/dashboard/subscription">Zobacz plan Pro</Link>
    </Button>
  );
}

/**
 * Karta funkcji spoza planu salonu (Basic): nazwa funkcji, oznaczenie
 * „Dostępne w planie Pro”, jedno zdanie, co daje, i przycisk do planu Pro.
 * `variant="inline"` — mniejsza karta w treści strony (np. hub raportów).
 */
export function PlanProCard({
  feature,
  variant = "page",
}: {
  feature: PlanModuleFeature;
  variant?: "page" | "inline";
}) {
  const copy = PLAN_FEATURE_COPY[feature];
  const card = (
    <div
      className={cn(
        "flex flex-col items-center gap-4 rounded-lg border border-dashed text-center",
        variant === "page" ? "max-w-md p-8" : "p-6"
      )}
      data-testid={`plan-pro-card-${feature}`}
    >
      <Lock className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
      <div className="space-y-2">
        <h2 className="text-lg font-semibold">{copy.title}</h2>
        {isPlanOnSale("pro") && <Badge variant="secondary">{PRO_FEATURE_BADGE}</Badge>}
        <p className="text-sm text-muted-foreground">{copy.description}</p>
      </div>
      <PlanProAction />
    </div>
  );
  if (variant === "inline") return card;
  return <div className="flex flex-1 items-center justify-center p-8">{card}</div>;
}

/** Szkielet strony w czasie ładowania planu (bez zapytań do tras funkcji). */
export function PlanCheckingSkeleton() {
  return (
    <div className="container mx-auto p-6" aria-busy="true" aria-label="Sprawdzanie planu…">
      <Skeleton className="h-8 w-64 mb-4" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/**
 * Bramka treści funkcji planu: Basic widzi `PlanProCard`, w czasie ładowania
 * planu szkielet (treść nie pyta jeszcze tras funkcji), w pozostałych stanach
 * treść. Strony modułów (magazyn, rabaty, raporty zaawansowane) dostają ją
 * przez `ModuleGate`.
 */
export function PlanFeatureGate({ feature, children }: { feature: PlanModuleFeature; children: React.ReactNode }) {
  const state = usePlanFeatureState(feature);
  if (state === "pro-only") return <PlanProCard feature={feature} />;
  if (state === "checking") return <PlanCheckingSkeleton />;
  return <>{children}</>;
}
