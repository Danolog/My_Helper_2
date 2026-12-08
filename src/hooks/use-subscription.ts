"use client";

import { useEffect, useState } from "react";
import { parseAITier, type AITier } from "@/lib/ai/plan-ai-limits";
import { PLANS } from "@/lib/constants";
import type { SalonAccessState } from "@/lib/subscription-predicates";

type PlanData = {
  slug: string;
  name: string;
  priceMonthly: string;
  features: string[];
};

type SubscriptionState = {
  plan: PlanData | null;
  loading: boolean;
  error: string | null;
  isProPlan: boolean;
  isBasicPlan: boolean;
  /**
   * Czy salon ma dostęp do funkcji AI — pole `aiAvailable` z serwera, liczone
   * tą samą regułą co bramka tras AI. Klient nie liczy dostępu sam (ani z planu,
   * ani z katalogu planów). Brak pola, inna wartość niż `true` albo błąd
   * odczytu = brak dostępu.
   */
  aiAvailable: boolean;
  /**
   * Poziom AI salonu — pole `aiTier` z serwera (ta sama reguła co bramka tras
   * AI): `cheap` = tanie funkcje Basic, `full` = pełne AI. Brak pola, inna
   * wartość, `aiAvailable` różne od `true` albo błąd odczytu = `none`.
   */
  aiTier: AITier;
  /**
   * Czy salon ma pełny dostęp wg serwera (`access.mode === "full"`: okres
   * próbny, opłacona subskrypcja, okres łaski). Pozwala odróżnić brak AI
   * z powodu subskrypcji od AI wyłączonego dla wszystkich planów. Brak pola,
   * inna wartość albo błąd odczytu = false.
   */
  fullAccess: boolean;
  /**
   * Panel w trybie tylko do odczytu (decyzja D2): serwer jawnie zwrócił
   * `access.mode === "read_only"` (okres próbny po terminie, subskrypcja
   * nieaktywna). Błąd odczytu = false: baner nie straszy przy chwilowej awarii,
   * a zapis i tak blokuje serwer (`requireWritableSalon`).
   */
  readOnly: boolean;
  /** Stan dostępu z serwera (`access.state`) albo null, gdy go nie ma. */
  accessState: SalonAccessState | null;
  /** Koniec pełnego dostępu z serwera (`access.until`, ISO) albo null. */
  accessUntil: string | null;
  isTrialing: boolean;
  trialEndsAt: string | null;
  trialDaysRemaining: number | null;
};

/**
 * Hook to get the current subscription plan for the salon.
 * Uses the existing /api/subscriptions/current endpoint.
 */
export function useSubscription(): SubscriptionState {
  const [plan, setPlan] = useState<PlanData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isTrialing, setIsTrialing] = useState(false);
  const [trialEndsAt, setTrialEndsAt] = useState<string | null>(null);
  // Plan efektywny z serwera (getCurrentPlan); `plan` to zapisany plan.
  const [effectivePlanSlug, setEffectivePlanSlug] = useState<string | null>(null);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [aiTier, setAiTier] = useState<AITier>("none");
  const [fullAccess, setFullAccess] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [accessState, setAccessState] = useState<SalonAccessState | null>(null);
  const [accessUntil, setAccessUntil] = useState<string | null>(null);

  useEffect(() => {
    async function fetchPlan() {
      try {
        const res = await fetch("/api/subscriptions/current", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        setEffectivePlanSlug(typeof data.effectivePlanSlug === "string" ? data.effectivePlanSlug : null);
        setAiAvailable(data.aiAvailable === true);
        // Oba pola muszą się zgadzać; sprzeczność = brak AI (fail-closed).
        setAiTier(data.aiAvailable === true ? parseAITier(data.aiTier) : "none");
        setFullAccess(data.access?.mode === "full");
        setReadOnly(data.access?.mode === "read_only");
        setAccessState(typeof data.access?.state === "string" ? (data.access.state as SalonAccessState) : null);
        setAccessUntil(typeof data.access?.until === "string" ? data.access.until : null);
        if (data.plan) {
          setPlan({
            slug: data.plan.slug,
            name: data.plan.name,
            priceMonthly: data.plan.priceMonthly,
            features: data.plan.features || [],
          });
        } else {
          // No subscription found, default to basic
          setPlan({ slug: PLANS.basic.slug, name: PLANS.basic.name, priceMonthly: String(PLANS.basic.priceMonthly) + ".00", features: [] });
        }
        // Extract trial info from subscription
        if (data.subscription) {
          setIsTrialing(data.subscription.status === "trialing");
          setTrialEndsAt(data.subscription.trialEndsAt || null);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Nie udalo sie pobrac planu");
        setAiAvailable(false);
        setAiTier("none");
        setFullAccess(false);
        setReadOnly(false);
        setAccessState(null);
        setAccessUntil(null);
        setPlan({ slug: PLANS.basic.slug, name: PLANS.basic.name, priceMonthly: String(PLANS.basic.priceMonthly) + ".00", features: [] });
      } finally {
        setLoading(false);
      }
    }
    fetchPlan();
  }, []);

  // Calculate days remaining in trial
  let trialDaysRemaining: number | null = null;
  if (isTrialing && trialEndsAt) {
    const trialEnd = new Date(trialEndsAt);
    const now = new Date();
    trialDaysRemaining = Math.max(0, Math.ceil((trialEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
  }

  return {
    plan,
    loading,
    error,
    // Tylko plan efektywny; brak pola albo inna wartosc = Basic (fail-closed).
    isProPlan: effectivePlanSlug === "pro",
    isBasicPlan: effectivePlanSlug !== "pro",
    aiAvailable,
    aiTier,
    fullAccess,
    readOnly,
    accessState,
    accessUntil,
    isTrialing,
    trialEndsAt,
    trialDaysRemaining,
  };
}
