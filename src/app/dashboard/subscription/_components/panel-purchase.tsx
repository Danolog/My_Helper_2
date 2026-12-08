"use client";

import { useState } from "react";
import { CreditCard, Loader2 } from "lucide-react";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import { PlanPriceHeadline } from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import { isPlanPurchaseOpen } from "@/lib/features";
import { TERMS_VERSION_MISMATCH_CODE, checkoutTermsConsent } from "@/lib/legal/checkout-consent";
import { SOLD_PLAN_SLUG, type PlanOnSale } from "@/lib/plan-catalog";
import { netGrosze } from "@/lib/plan-price";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { cn } from "@/lib/utils";
import type { ChangePlanHandler } from "../_types";

/** Zdanie w miejscu przycisku zakupu, gdy zakup planu jest zamknięty (`isPlanPurchaseOpen()`). */
export const PURCHASE_CLOSED_CONTACT_TEXT =
  `Zakup planu nie jest jeszcze dostępny. W sprawie dalszego dostępu napisz na ${SUPPORT_CONTACT}.`;

/** Zdanie w miejscu kwoty, gdy brak prawidłowej ceny planu: zakup jest wtedy zablokowany. */
export const PRICE_MISSING_CONTACT_TEXT =
  `Nie udało się wczytać ceny planu, więc zakup jest chwilowo niedostępny. Napisz na ${SUPPORT_CONTACT}.`;

/** Pole zgody na regulamin przy zakupie (wersja z rejestru dokumentów). */
const TERMS_CONSENT = checkoutTermsConsent();

/**
 * Cena z wiersza planu, albo null, gdy jej brak lub ma zły format — wtedy
 * blok pomija cenę zamiast wysypać cały panel.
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

interface PanelPurchaseProps {
  /** Identyfikator pola zgody (każde miejsce w panelu ma własny). */
  id: string;
  /** Cena netto kupowanego planu z listy planów (`allPlans[slug].priceMonthly`); brak lub zły format = bez kwoty. */
  price: string | undefined;
  changePlanLoading: boolean;
  onChangePlan: ChangePlanHandler;
  /** Trwający okres próbny (`trialForfeitApplies`): zdanie o przepadających dniach w polu zgody. */
  trialActive: boolean;
  /** Kupowany plan; domyślnie SOLD_PLAN_SLUG (Pro dochodzi po zakupie przez okno zmiany planu). */
  planSlug?: PlanOnSale;
  /** data-testid zdania kontaktowego przy zamkniętym zakupie. */
  closedTestId: string;
  className?: string;
  /** Klasy tekstu kwoty i zdania kontaktowego (ton otoczenia). */
  textClassName?: string;
  buttonClassName?: string | undefined;
}

/**
 * Zakup planu w panelu (regulamin pkt 12.2): kwota brutto, pole zgody na
 * regulamin i przycisk „Wykup subskrypcję”. Jedna implementacja dla okresu
 * próbnego (TrialNotice), salonu bez subskrypcji (NoSubscription) i subskrypcji
 * anulowanej (PlanActions). Bez zaznaczenia zgody przycisk jest nieaktywny;
 * odmowa 409 z powodu zmiany regulaminu odznacza zgodę (dotyczyła poprzedniej
 * wersji). Przy zamkniętym zakupie zamiast tego zdanie z adresem kontaktowym.
 */
export function PanelPurchase({
  id,
  price,
  changePlanLoading,
  onChangePlan,
  trialActive,
  planSlug = SOLD_PLAN_SLUG,
  closedTestId,
  className,
  textClassName = "text-muted-foreground",
  buttonClassName,
}: PanelPurchaseProps) {
  const [termsAccepted, setTermsAccepted] = useState(false);

  if (!isPlanPurchaseOpen()) {
    return (
      <p className={cn("text-sm", textClassName, className)} data-testid={closedTestId}>
        {PURCHASE_CLOSED_CONTACT_TEXT}
      </p>
    );
  }

  const validPrice = validPriceOrNull(price);
  async function buyPlan(version: string) {
    const refusalCode = await onChangePlan(planSlug, version);
    // Regulamin zmienił się w trakcie: zgoda dotyczyła poprzedniej wersji.
    if (refusalCode === TERMS_VERSION_MISMATCH_CODE) setTermsAccepted(false);
  }

  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid="panel-purchase">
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
      <div>
        <Button
          size="sm"
          onClick={() => {
            if (TERMS_CONSENT && termsAccepted && validPrice !== null) void buyPlan(TERMS_CONSENT.version);
          }}
          disabled={changePlanLoading || TERMS_CONSENT === null || !termsAccepted || validPrice === null}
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
