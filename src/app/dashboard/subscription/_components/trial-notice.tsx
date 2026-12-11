"use client";

import { AlertTriangle, Timer } from "lucide-react";
import { trialTone } from "@/components/subscription/trial-tone";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { isPlanPurchaseOpen } from "@/lib/features";
import { trialForfeitApplies } from "@/lib/legal/checkout-consent";
import { pilotTrialNoticeText } from "@/lib/plan-price";
import { formatSalonDate } from "@/lib/salon-clock";
import { isTrialRunning } from "@/lib/subscription-predicates";
import {
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  TRIAL_ENDED_READ_ONLY_TITLE,
} from "@/lib/salon-read-only";
import { formatDate, trialDayCounts } from "../_types";
import { PanelPurchase, PURCHASE_CLOSED_CONTACT_TEXT, isStripeTrial } from "./panel-purchase";
import { pilotOfferRunning, usePilotDiscount } from "./pilot-discount";
import type { SubscriptionData, PlanData, AllPlansMap, ChangePlanHandler } from "../_types";

// Zdanie kontaktowe przy zamkniętym zakupie mieszka w PanelPurchase; eksport zostaje dla dotychczasowych importów.
export { PURCHASE_CLOSED_CONTACT_TEXT };

interface TrialNoticeProps {
  subscription: SubscriptionData;
  plan: PlanData;
  allPlans: AllPlansMap;
  /** Poziom AI z serwera (aiTier): przy `none` lista funkcji w wyborze planu ma dopisek przy wierszach AI. */
  aiTier: AITier;
  changePlanLoading: boolean;
  onChangePlan: ChangePlanHandler;
  /** Id przypisu o cenach netto karty planu: wskazuje go wybór planu w bloku zakupu. */
  footnoteId?: string | undefined;
}

export function TrialNotice({
  subscription,
  plan,
  allPlans,
  aiTier,
  changePlanLoading,
  onChangePlan,
  footnoteId,
}: TrialNoticeProps) {
  const pilotDiscount = usePilotDiscount();
  if (subscription.status !== "trialing" || !subscription.trialEndsAt) {
    return null;
  }

  const now = new Date();
  const { daysRemaining, totalDays, usedDays } = trialDayCounts(
    subscription.createdAt,
    subscription.trialEndsAt,
    now,
  );
  const progressPercent = Math.min(100, (usedDays / totalDays) * 100);
  // Termin minął: ta sama reguła co serwer (`isTrialRunning` w `resolveSalonAccess`)
  // — panel jest już tylko do odczytu, nie „0 dni”.
  const trialEnded = !isTrialRunning(subscription.trialEndsAt, now);
  const isNearEnd = daysRemaining <= 3;
  const tone = trialTone(isNearEnd);
  const purchaseOpen = isPlanPurchaseOpen();
  // Zakup zawsze pobiera płatność od razu (regulamin 12.3): kwota bez dopisku „po okresie próbnym”.
  const forfeitApplies = trialForfeitApplies(subscription.status, subscription.trialEndsAt, now);
  const readOnlyAfterTrial =
    "Po zakończeniu okresu próbnego panel przejdzie w tryb tylko do odczytu.";
  // Trwający pilotaż z rabatem (z serwera): zdanie o pilotażu i cenach po nim
  // zamiast zdania o okresie próbnym; „z pełnym AI” tylko przy pełnym AI z serwera. Ceny netto z gwiazdką — przypis stoi
  // na dole karty planu. Dzień końca na zegarze salonu (koniec dnia w Warszawie).
  const pilotText =
    pilotDiscount !== null && pilotOfferRunning(pilotDiscount, now)
      ? pilotTrialNoticeText(
          formatSalonDate(new Date(pilotDiscount.pilotEndsAt), { day: "numeric", month: "long", year: "numeric" }),
          aiTier === "full",
        )
      : null;

  return (
    <div
      className={`flex flex-col gap-4 p-4 rounded-lg ${tone.surface}`}
      data-testid="trial-notice"
      data-tone={isNearEnd ? "near-end" : "normal"}
      data-trial-ended={trialEnded ? "true" : undefined}
    >
      <div className="flex items-start gap-3">
        {isNearEnd ? (
          <AlertTriangle className={`h-5 w-5 shrink-0 mt-0.5 ${tone.icon}`} />
        ) : (
          <Timer className={`h-5 w-5 shrink-0 mt-0.5 ${tone.icon}`} />
        )}
        <div className="flex-1">
          <p className={`text-sm font-semibold ${tone.title}`}>
            {trialEnded
              ? TRIAL_ENDED_READ_ONLY_TITLE
              : isNearEnd
                ? `Okres próbny kończy się za ${daysRemaining} ${daysRemaining === 1 ? "dzień" : "dni"}!`
                : `Okres próbny - pozostało ${daysRemaining} ${daysRemaining === 1 ? "dzień" : "dni"}`}
          </p>
          <p className={`text-sm mt-1 ${tone.body}`}>
            {trialEnded
              ? purchaseOpen
                ? `${READ_ONLY_BANNER_TEXT} ${READ_ONLY_PURCHASE_TEXT}`
                : READ_ONLY_BANNER_TEXT
              : pilotText !== null
              ? pilotText
              : isNearEnd
              ? purchaseOpen
                ? `${readOnlyAfterTrial} Aby zachować pełny dostęp, wykup subskrypcję.`
                : readOnlyAfterTrial
              : // Bez liczby dni: salon może mieć indywidualną datę końca okresu próbnego.
                `Korzystasz z planu ${plan.name} w okresie próbnym. Okres próbny kończy się ${formatDate(subscription.trialEndsAt)}.`}
          </p>
        </div>
      </div>

      {/* Trial progress bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className={tone.body}>
            Początek: {formatDate(subscription.createdAt)}
          </span>
          <span className={`font-medium ${tone.body}`}>
            Koniec: {formatDate(subscription.trialEndsAt)}
          </span>
        </div>
        <div className="w-full bg-muted rounded-full h-2.5 overflow-hidden">
          <div
            className={`h-2.5 rounded-full transition-all ${tone.progress}`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>
        <div className="text-xs text-center">
          <span className={tone.body}>
            {usedDays} z {totalDays} dni wykorzystanych
          </span>
        </div>
      </div>

      {/* Zakup planu (wybór planu, kwota, zgoda, przycisk) — przy zamkniętym zakupie zdanie kontaktowe.
          Okres próbny prowadzony przez Stripe: trasa zakupu odpowie 409, zmianę planu zgłasza się
          na adres w akcjach karty (PlanActions), więc tu bez bloku zakupu. */}
      {!isStripeTrial(subscription) && (
        <PanelPurchase
          id="trial-accept-terms"
          className="mt-1"
          allPlans={allPlans}
          aiTier={aiTier}
          defaultPlanSlug={plan.slug}
          footnoteId={footnoteId}
          changePlanLoading={changePlanLoading}
          onChangePlan={onChangePlan}
          trialActive={forfeitApplies}
          closedTestId="trial-purchase-closed"
          textClassName={tone.body}
          buttonClassName={
            isNearEnd ? "bg-warning hover:bg-warning/90 text-warning-foreground" : undefined
          }
        />
      )}
    </div>
  );
}
