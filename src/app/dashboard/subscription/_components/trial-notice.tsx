"use client";

import { useState } from "react";
import { AlertTriangle, Timer, CreditCard, Loader2 } from "lucide-react";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import { PlanPriceHeadline } from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import { trialTone } from "@/components/subscription/trial-tone";
import { isPlanPurchaseOpen } from "@/lib/features";
import { TERMS_VERSION_MISMATCH_CODE, checkoutTermsConsent } from "@/lib/legal/checkout-consent";
import { planOnSaleOr } from "@/lib/plan-catalog";
import {
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  TRIAL_ENDED_READ_ONLY_TITLE,
} from "@/lib/salon-read-only";
import { netGrosze } from "@/lib/plan-price";
import { formatDate, trialDayCounts } from "../_types";
import type { SubscriptionData, PlanData, AllPlansMap, ChangePlanHandler } from "../_types";

/** Zdanie w miejscu przycisku zakupu, gdy zakup planu jest zamknięty (`isPlanPurchaseOpen()`). */
export const PURCHASE_CLOSED_CONTACT_TEXT =
  "Zakup planu nie jest jeszcze dostępny. W sprawie dalszego dostępu napisz na kontakt@nordsignal.cc.";

interface TrialNoticeProps {
  subscription: SubscriptionData;
  plan: PlanData;
  allPlans: AllPlansMap;
  changePlanLoading: boolean;
  onChangePlan: ChangePlanHandler;
}

/** Pole zgody na regulamin przy zakupie (wersja z rejestru dokumentów). */
const TERMS_CONSENT = checkoutTermsConsent();

/**
 * Cena z wiersza planu, albo null, gdy jej brak lub ma zły format — wtedy
 * komunikat pomija cenę zamiast wysypać cały panel.
 */
function validPriceOrNull(price: string | undefined): string | null {
  if (price === undefined) {
    return null;
  }
  try {
    netGrosze(price);
    return price;
  } catch {
    return null;
  }
}

export function TrialNotice({
  subscription,
  plan,
  allPlans,
  changePlanLoading,
  onChangePlan,
}: TrialNoticeProps) {
  // Zgoda na regulamin przy zakupie: bez zaznaczenia przycisk zakupu jest nieaktywny.
  const [termsAccepted, setTermsAccepted] = useState(false);
  if (subscription.status !== "trialing" || !subscription.trialEndsAt) {
    return null;
  }

  const trialEnd = new Date(subscription.trialEndsAt);
  const now = new Date();
  const { daysRemaining, totalDays, usedDays } = trialDayCounts(
    subscription.createdAt,
    subscription.trialEndsAt,
    now,
  );
  const progressPercent = Math.min(100, (usedDays / totalDays) * 100);
  // Termin minął: ta sama reguła co serwer (`resolveSalonAccess`: trial do
  // `trialEndsAt`, wyłącznie) — panel jest już tylko do odczytu, nie „0 dni”.
  const trialEnded = trialEnd.getTime() <= now.getTime();
  const isNearEnd = daysRemaining <= 3;
  const tone = trialTone(isNearEnd);
  const soldSlug = planOnSaleOr(plan.slug);
  const soldPrice = validPriceOrNull(allPlans[soldSlug]?.priceMonthly);
  const purchaseOpen = isPlanPurchaseOpen();
  async function buyPlan(slug: string, version: string) {
    const refusalCode = await onChangePlan(slug, version);
    // Regulamin zmienił się w trakcie: zgoda dotyczyła poprzedniej wersji.
    if (refusalCode === TERMS_VERSION_MISMATCH_CODE) setTermsAccepted(false);
  }
  const readOnlyAfterTrial =
    "Po zakończeniu okresu próbnego panel przejdzie w tryb tylko do odczytu.";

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

      {/* Subscribe CTA button — przy zamkniętym zakupie zamiast niego kontakt */}
      {purchaseOpen ? (
        <div className="flex flex-col gap-2 mt-1">
          <CheckoutTermsConsentField
            id="trial-accept-terms"
            consent={TERMS_CONSENT}
            checked={termsAccepted}
            onCheckedChange={setTermsAccepted}
            disabled={changePlanLoading}
            trialActive={!trialEnded}
          />
          <div className="flex items-center gap-3">
            <Button
              size="sm"
              onClick={() => {
                if (TERMS_CONSENT && termsAccepted) void buyPlan(soldSlug, TERMS_CONSENT.version);
              }}
              disabled={changePlanLoading || TERMS_CONSENT === null || !termsAccepted}
              className={
                isNearEnd ? "bg-warning hover:bg-warning/90 text-warning-foreground" : ""
              }
            >
              {changePlanLoading ? (
                <Loader2 className="h-3 w-3 mr-2 animate-spin" />
              ) : (
                <CreditCard className="h-3 w-3 mr-2" />
              )}
              Wykup subskrypcję
            </Button>
            {/* Kwota przy przycisku zakupu: brutto, tyle pobierze płatność; dopisek mówi „brutto (… netto + 23% VAT)”. */}
            {soldPrice && (
              <span className={`text-xs ${tone.body}`}>
                <PlanPriceHeadline price={soldPrice} /> po okresie próbnym
              </span>
            )}
          </div>
        </div>
      ) : (
        <p
          className={`text-sm mt-1 ${tone.body}`}
          data-testid="trial-purchase-closed"
        >
          {PURCHASE_CLOSED_CONTACT_TEXT}
        </p>
      )}
    </div>
  );
}
