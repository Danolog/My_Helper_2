"use client";

import { useId, useState } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { CheckoutDpaConsentField } from "@/components/subscription/checkout-dpa-consent";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import { PlanPriceHeadline } from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { isPlanPurchaseOpen } from "@/lib/features";
import {
  DPA_ACCEPTANCE_REQUIRED_CODE,
  TERMS_VERSION_MISMATCH_CODE,
  checkoutDpaConsent,
  checkoutTermsConsent,
} from "@/lib/legal/checkout-consent";
import { planOnSaleOr, type PlanOnSale } from "@/lib/plan-catalog";
import { hasRealStripeSubscription } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { cn } from "@/lib/utils";
import { PlanChoice, hasPlanChoice, validPriceOrNull } from "./plan-choice";
import type { AllPlansMap, ChangePlanHandler, SubscriptionData } from "../_types";

/** Zdanie w miejscu przycisku zakupu, gdy zakup planu jest zamknięty (`isPlanPurchaseOpen()`). */
export const PURCHASE_CLOSED_CONTACT_TEXT =
  `Zakup planu nie jest jeszcze dostępny. W sprawie dalszego dostępu napisz na ${SUPPORT_CONTACT}.`;

/** Zdanie w miejscu kwoty, gdy brak prawidłowej ceny planu: zakup jest wtedy zablokowany. */
export const PRICE_MISSING_CONTACT_TEXT =
  `Nie udało się wczytać ceny planu, więc zakup jest chwilowo niedostępny. Napisz na ${SUPPORT_CONTACT}.`;

/**
 * Miejsce zakupu planu w okresie próbnym. W każdym stanie karta planu ma
 * dokładnie jedno miejsce zakupu albo adres do zmiany planu, nigdy zero:
 * - `"trial-notice"`: blok zakupu w komunikacie okresu próbnego (TrialNotice
 *   renderuje się tylko z `trialEndsAt`);
 * - `"plan-actions"`: okres próbny bez daty końca (np. wiersz wstawiony ręcznie),
 *   TrialNotice nic nie pokazuje, więc blok zakupu stoi w PlanActions;
 * - `"contact"`: zakup zamknięty flagą albo okres próbny prowadzony przez Stripe
 *   (trasa zakupu odpowie mu 409) — adres do zgłoszenia zmiany planu;
 * `trialPurchaseSpot` zwraca `null`, gdy to nie okres próbny.
 */
export type TrialPurchaseSpot = "trial-notice" | "plan-actions" | "contact";

/** Okres próbny prowadzony przez Stripe: wiersz z prawdziwą subskrypcją Stripe, nowego zakupu trasa odmówi. */
export function isStripeTrial(subscription: Pick<SubscriptionData, "status" | "stripeSubscriptionId">): boolean {
  return subscription.status === "trialing" && hasRealStripeSubscription(subscription.stripeSubscriptionId);
}

export function trialPurchaseSpot(
  subscription: Pick<SubscriptionData, "status" | "trialEndsAt" | "stripeSubscriptionId">,
): TrialPurchaseSpot | null {
  if (subscription.status !== "trialing") return null;
  if (!isPlanPurchaseOpen() || isStripeTrial(subscription)) return "contact";
  return subscription.trialEndsAt ? "trial-notice" : "plan-actions";
}

/** Pole zgody na regulamin przy zakupie (wersja z rejestru dokumentów). */
const TERMS_CONSENT = checkoutTermsConsent();

/** Pole akceptacji umowy powierzenia (po 409 DPA_ACCEPTANCE_REQUIRED; wersja z rejestru dokumentów). */
const DPA_CONSENT = checkoutDpaConsent();

interface PanelPurchaseProps {
  /** Identyfikator pola zgody (każde miejsce w panelu ma własny). */
  id: string;
  /** Lista planów (`allPlans`): nazwy i ceny netto planów do wyboru; brak wiersza lub zła cena = plan bez kwoty. */
  allPlans: AllPlansMap;
  /** Poziom AI z serwera (aiTier): przy `none` lista funkcji w wyborze planu ma dopisek przy wierszach AI. */
  aiTier: AITier;
  changePlanLoading: boolean;
  onChangePlan: ChangePlanHandler;
  /** Trwający okres próbny (`trialForfeitApplies`): zdanie o przepadających dniach w polu zgody. */
  trialActive: boolean;
  /**
   * Plan zaznaczony na starcie: bieżący plan salonu (slug spoza PLANS_ON_SALE
   * albo brak = SOLD_PLAN_SLUG, `planOnSaleOr`).
   */
  defaultPlanSlug?: string;
  /** Id przypisu o cenach netto w otoczeniu (karta planu); bez niego wybór planu ma własny przypis. */
  footnoteId?: string | undefined;
  /** data-testid zdania kontaktowego przy zamkniętym zakupie. */
  closedTestId: string;
  className?: string;
  /** Klasy tekstu kwoty i zdania kontaktowego (ton otoczenia). */
  textClassName?: string;
  buttonClassName?: string | undefined;
}

/**
 * Zakup planu w panelu (regulamin pkt 12.2): wybór planu (PlanChoice, gdy
 * w sprzedaży jest więcej niż jeden plan; domyślnie bieżący plan salonu),
 * kwota brutto wybranego planu, pole zgody na regulamin i przycisk
 * „Wykup subskrypcję”. Zmiana planu po zaznaczeniu zgody czyści zgodę: zgoda
 * obejmuje cenę planu, a ta się zmieniła. Jedna implementacja dla okresu
 * próbnego (TrialNotice), salonu bez subskrypcji (NoSubscription) i subskrypcji
 * anulowanej (PlanActions). Bez zaznaczenia zgody przycisk jest nieaktywny;
 * odmowa 409 z powodu zmiany regulaminu odznacza zgodę (dotyczyła poprzedniej
 * wersji). Odmowa 409 DPA_ACCEPTANCE_REQUIRED (salon bez umowy powierzenia w bieżącej
 * wersji) pokazuje drugie pole „Akceptuję umowę powierzenia w wersji X”; od tej chwili
 * przycisk działa tylko przy obu zaznaczonych polach, a żądanie wysyła obie wersje.
 * Przy zamkniętym zakupie zamiast tego zdanie z adresem kontaktowym.
 */
export function PanelPurchase({
  id,
  allPlans,
  aiTier,
  changePlanLoading,
  onChangePlan,
  trialActive,
  defaultPlanSlug,
  footnoteId,
  closedTestId,
  className,
  textClassName = "text-muted-foreground",
  buttonClassName,
}: PanelPurchaseProps) {
  const choiceName = useId();
  const [planSlug, setPlanSlug] = useState<PlanOnSale>(() => planOnSaleOr(defaultPlanSlug));
  const [termsAccepted, setTermsAccepted] = useState(false);
  // Pole DPA tylko po odmowie trasy: salon z DPA w bieżącej wersji go nie widzi.
  const [dpaRequired, setDpaRequired] = useState(false);
  const [dpaAccepted, setDpaAccepted] = useState(false);

  if (!isPlanPurchaseOpen()) {
    return (
      <p className={cn("text-sm", textClassName, className)} data-testid={closedTestId}>
        {PURCHASE_CLOSED_CONTACT_TEXT}
      </p>
    );
  }

  const validPrice = validPriceOrNull(allPlans[planSlug]?.priceMonthly);
  function choosePlan(slug: PlanOnSale) {
    if (slug === planSlug) return;
    setPlanSlug(slug);
    // Zgoda obejmuje cenę planu: po zmianie planu salon zaznacza ją od nowa.
    setTermsAccepted(false);
  }
  const dpaReady = !dpaRequired || (DPA_CONSENT !== null && dpaAccepted);
  async function buyPlan(version: string) {
    const refusalCode =
      dpaRequired && DPA_CONSENT !== null
        ? await onChangePlan(planSlug, version, DPA_CONSENT.version)
        : await onChangePlan(planSlug, version);
    // Regulamin zmienił się w trakcie: zgoda dotyczyła poprzedniej wersji.
    if (refusalCode === TERMS_VERSION_MISMATCH_CODE) setTermsAccepted(false);
    // Brak umowy powierzenia w bieżącej wersji: pokaż jej pole (niezaznaczone).
    if (refusalCode === DPA_ACCEPTANCE_REQUIRED_CODE) {
      setDpaRequired(true);
      setDpaAccepted(false);
    }
  }

  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid="panel-purchase">
      {hasPlanChoice() && (
        <PlanChoice
          name={choiceName}
          allPlans={allPlans}
          aiTier={aiTier}
          value={planSlug}
          onValueChange={choosePlan}
          disabled={changePlanLoading}
          footnoteId={footnoteId}
        />
      )}
      {/* Kwota nad polem zgody: brutto, tyle pobierze płatność; dopisek mówi „brutto (… netto + 23% VAT)”.
          Bez prawidłowej ceny zgoda nie obejmowałaby kwoty, więc zamiast niej zdanie z kontaktem, a przycisk jest nieaktywny. */}
      {validPrice ? (
        <span className={cn("text-sm", textClassName)}>
          <PlanPriceHeadline price={validPrice} />
        </span>
      ) : (
        <span className={cn("text-sm", textClassName)} data-testid="panel-purchase-price-missing">
          {PRICE_MISSING_CONTACT_TEXT}
        </span>
      )}
      <CheckoutTermsConsentField
        id={id}
        consent={TERMS_CONSENT}
        checked={termsAccepted}
        onCheckedChange={setTermsAccepted}
        disabled={changePlanLoading}
        trialActive={trialActive}
      />
      {dpaRequired && (
        <CheckoutDpaConsentField
          id={`${id}-dpa`}
          consent={DPA_CONSENT}
          checked={dpaAccepted}
          onCheckedChange={setDpaAccepted}
          disabled={changePlanLoading}
        />
      )}
      <div>
        <Button
          size="sm"
          onClick={() => {
            if (TERMS_CONSENT && termsAccepted && dpaReady && validPrice !== null) void buyPlan(TERMS_CONSENT.version);
          }}
          disabled={changePlanLoading || TERMS_CONSENT === null || !termsAccepted || !dpaReady || validPrice === null}
          className={buttonClassName}
        >
          {changePlanLoading ? (
            <Loader2 className="h-3 w-3 mr-2 animate-spin" />
          ) : (
            <CreditCard className="h-3 w-3 mr-2" />
          )}
          Wykup subskrypcję
        </Button>
      </div>
    </div>
  );
}
