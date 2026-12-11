"use client";

import { useId, useState } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { CheckoutDpaConsentField } from "@/components/subscription/checkout-dpa-consent";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import { PilotPlanPriceHeadline, PlanPriceHeadline } from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { isPlanPurchaseOpen } from "@/lib/features";
import {
  DPA_ACCEPTANCE_REQUIRED_CODE,
  TERMS_CHANGED_RECONSENT_MESSAGE,
  TERMS_VERSION_MISMATCH_CODE,
  checkoutDpaConsent,
  checkoutTermsConsent,
  documentVersionFromResponse,
  type CheckoutTermsConsent,
} from "@/lib/legal/checkout-consent";
import { EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE, employeeLimitExceededForPlanMessage } from "@/lib/plan-access";
import { PLANS_ON_SALE, planOnSaleOr, type PlanOnSale } from "@/lib/plan-catalog";
import { pilotDiscountDeadlineText } from "@/lib/plan-price";
import { formatSalonDate } from "@/lib/salon-clock";
import { hasRealStripeSubscription } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { cn } from "@/lib/utils";
import { useStaffOverBasicLimit } from "./basic-plan-staff";
import { pilotOfferRunning, usePilotDiscount } from "./pilot-discount";
import { PlanChoice, hasPlanChoice, validPriceOrNull } from "./plan-choice";
import { purchaseRefusalCode, type AllPlansMap, type ChangePlanHandler, type SubscriptionData } from "../_types";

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

/** Pole zgody na regulamin przy zakupie (wersja z rejestru dokumentów, do pierwszej odmowy 409 z nową wersją). */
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
 * wersji), a gdy odpowiedź podała bieżącą wersję regulaminu, pole zgody pokazuje
 * od razu tę wersję ze zdaniem o zmianie i kolejny zakup ją wysyła — bez
 * przeładowania strony. Odmowa 409 DPA_ACCEPTANCE_REQUIRED (salon bez umowy powierzenia w bieżącej
 * wersji) pokazuje drugie pole „Akceptuję umowę powierzenia w wersji X”; od tej chwili
 * przycisk działa tylko przy obu zaznaczonych polach, a żądanie wysyła obie wersje.
 * Przy zamkniętym zakupie zamiast tego zdanie z adresem kontaktowym.
 *
 * Rabat pilotażowy (`usePilotDiscount`, z serwera): kwota po rabacie z ceną od
 * 7. opłaty (PilotPlanPriceHeadline), dopisek o cenie z rabatem w polu zgody,
 * a w trakcie pilotażu zdanie o przepadających dniach pilotażu zamiast dni
 * okresu próbnego. Bez rabatu z serwera — zwykłe teksty.
 *
 * Limit osób planu Basic: gdy salon ma więcej osób przyjmujących klientów,
 * niż obejmuje Basic (`useStaffOverBasicLimit`, z serwera), albo trasa zakupu
 * odmówiła 409 `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN`, opcja Basic jest
 * nieaktywna z wyjaśnieniem, a wybór stoi na Pro. Zgoda dotyczy planu, przy
 * którym ją zaznaczono: zmiana planu (także wymuszona) wymaga nowej zgody.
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
  // Plan, przy którym zaznaczono zgodę (zgoda obejmuje jego cenę); null = brak zgody.
  const [termsAcceptedFor, setTermsAcceptedFor] = useState<PlanOnSale | null>(null);
  const staffOverBasicLimit = useStaffOverBasicLimit();
  // Rabat pilotażowy z serwera (ta sama reguła co kupon w trasie zakupu); null = zwykła cena.
  const pilotDiscount = usePilotDiscount();
  // Odmowa trasy zakupu z powodu limitu osób, także gdy karta planu jeszcze jej nie zna.
  const [basicRefused, setBasicRefused] = useState(false);
  // Pole DPA tylko po odmowie trasy: salon z DPA w bieżącej wersji go nie widzi.
  const [dpaRequired, setDpaRequired] = useState(false);
  const [dpaAccepted, setDpaAccepted] = useState(false);
  // Pole zgody: wersja z rejestru, po 409 z nową wersją regulaminu — wersja z odpowiedzi trasy.
  const [termsConsent, setTermsConsent] = useState<CheckoutTermsConsent | null>(TERMS_CONSENT);
  const [termsChanged, setTermsChanged] = useState(false);

  if (!isPlanPurchaseOpen()) {
    return (
      <p className={cn("text-sm", textClassName, className)} data-testid={closedTestId}>
        {PURCHASE_CLOSED_CONTACT_TEXT}
      </p>
    );
  }

  const basicBlocked = staffOverBasicLimit !== null || basicRefused;
  const proOnSale = PLANS_ON_SALE.includes("pro");
  // Basic zablokowany limitem osób → wybór na Pro (bez Pro w sprzedaży zakup stoi z wyjaśnieniem).
  const selectedSlug: PlanOnSale = basicBlocked && planSlug === "basic" && proOnSale ? "pro" : planSlug;
  const selectedBlocked = basicBlocked && selectedSlug === "basic";
  const basicBlockText = basicBlocked ? employeeLimitExceededForPlanMessage(staffOverBasicLimit?.staff ?? null) : null;
  const termsAccepted = termsAcceptedFor === selectedSlug;
  const validPrice = validPriceOrNull(allPlans[selectedSlug]?.priceMonthly);
  function choosePlan(slug: PlanOnSale) {
    if (slug === selectedSlug) return;
    if (slug === "basic" && basicBlocked) return;
    // Zgoda obejmuje cenę planu: po zmianie planu salon zaznacza ją od nowa
    // (także po wymuszonej zmianie: `termsAccepted` liczy się tylko dla planu,
    // przy którym ją zaznaczono).
    setPlanSlug(slug);
    setTermsAcceptedFor(null);
  }
  function setTermsAccepted(checked: boolean) {
    setTermsAcceptedFor(checked ? selectedSlug : null);
  }
  const dpaReady = !dpaRequired || (DPA_CONSENT !== null && dpaAccepted);
  async function buyPlan(version: string) {
    const refusal =
      dpaRequired && DPA_CONSENT !== null
        ? await onChangePlan(selectedSlug, version, DPA_CONSENT.version)
        : await onChangePlan(selectedSlug, version);
    const refusalCode = purchaseRefusalCode(refusal);
    // Regulamin zmienił się w trakcie: zgoda dotyczyła poprzedniej wersji.
    if (refusalCode === TERMS_VERSION_MISMATCH_CODE) {
      setTermsAcceptedFor(null);
      // Bieżąca wersja z odpowiedzi trasy: pole zgody z nią, bez przeładowania strony.
      const newVersion = typeof refusal === "object" && refusal !== null ? documentVersionFromResponse(refusal.termsVersion) : null;
      if (newVersion !== null && termsConsent !== null && newVersion !== termsConsent.version) {
        setTermsConsent({ href: termsConsent.href, version: newVersion });
        setTermsChanged(true);
      }
    }
    // Za dużo osób na Basic: blokada Basic i wybór Pro; zgodę salon zaznacza od nowa.
    if (refusalCode === EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN_CODE) {
      setBasicRefused(true);
      setTermsAcceptedFor(null);
    }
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
          value={selectedSlug}
          onValueChange={choosePlan}
          disabled={changePlanLoading}
          blockedPlans={basicBlockText !== null ? { basic: basicBlockText } : undefined}
          footnoteId={footnoteId}
        />
      )}
      {/* Bez wyboru planu (jeden plan w sprzedaży) wyjaśnienie blokady stoi tutaj. */}
      {!hasPlanChoice() && selectedBlocked && basicBlockText !== null && (
        <span className={cn("text-sm", textClassName)} data-testid="panel-purchase-basic-blocked">
          {basicBlockText}
        </span>
      )}
      {/* Kwota nad polem zgody: brutto, tyle pobierze płatność; dopisek mówi „brutto (… netto + 23% VAT)”.
          Bez prawidłowej ceny zgoda nie obejmowałaby kwoty, więc zamiast niej zdanie z kontaktem, a przycisk jest nieaktywny. */}
      {validPrice ? (
        <span className={cn("text-sm", textClassName)}>
          {pilotDiscount !== null ? <PilotPlanPriceHeadline price={validPrice} /> : <PlanPriceHeadline price={validPrice} />}
        </span>
      ) : (
        <span className={cn("text-sm", textClassName)} data-testid="panel-purchase-price-missing">
          {PRICE_MISSING_CONTACT_TEXT}
        </span>
      )}
      {/* Termin rabatu (koniec okna z serwera, zegar salonu): w trakcie pilotażu i po nim salon wie, do kiedy kupi z rabatem. */}
      {pilotDiscount !== null && (
        <span className={cn("text-sm", textClassName)} data-testid="panel-purchase-pilot-deadline">
          {pilotDiscountDeadlineText(
            formatSalonDate(new Date(pilotDiscount.until), { day: "numeric", month: "long", year: "numeric" }),
          )}
        </span>
      )}
      <CheckoutTermsConsentField
        id={id}
        consent={termsConsent}
        checked={termsAccepted}
        onCheckedChange={setTermsAccepted}
        disabled={changePlanLoading}
        trialActive={trialActive}
        pilotDiscount={pilotDiscount !== null}
        pilotRunning={pilotOfferRunning(pilotDiscount)}
      />
      {termsChanged && (
        <p role="status" className={cn("text-sm", textClassName)} data-testid="panel-purchase-terms-changed">
          {TERMS_CHANGED_RECONSENT_MESSAGE}
        </p>
      )}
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
            if (termsConsent && termsAccepted && dpaReady && validPrice !== null && !selectedBlocked) {
              void buyPlan(termsConsent.version);
            }
          }}
          disabled={
            changePlanLoading || termsConsent === null || !termsAccepted || !dpaReady || validPrice === null || selectedBlocked
          }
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
