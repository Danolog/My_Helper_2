"use client";

import Link from "next/link";
import {
  Crown,
  Zap,
  Loader2,
  ArrowUpRight,
  XCircle,
  ArrowDownRight,
  ArrowUp,
  Sparkles,
  CalendarDays,
  RefreshCw,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useState } from "react";
import { CheckoutTermsConsentField } from "@/components/subscription/checkout-terms-consent";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { PLANS } from "@/lib/constants";
import { isPlanPurchaseOpen } from "@/lib/features";
import { TERMS_VERSION_MISMATCH_CODE, checkoutTermsConsent } from "@/lib/legal/checkout-consent";
import { logger } from "@/lib/logger";
import { isPlanOnSale } from "@/lib/plan-catalog";
import { netGrosze, planPriceDifference } from "@/lib/plan-price";
import { PRO_INCLUDES_BASIC, proOnlyFeatures } from "@/lib/plan-features";
import { hasRealStripeSubscription } from "@/lib/subscription-predicates";
import { PLAN_CHANGE_CONTACT_TEXT, PLAN_DOWNGRADE_CONTACT_TEXT } from "@/lib/support-contact";
import {
  cancelDialogAccessText,
  cancelDialogRepurchaseText,
  formatDate,
  purchaseBlockedText,
  upgradeDialogIntroText,
} from "../_types";
import type {
  SubscriptionData,
  PlanData,
  AllPlansMap,
  ChangePlanHandler,
} from "../_types";

/**
 * Cena do okna zmiany planu albo null, gdy ma zły format. PlanPriceHeadline
 * i planPriceDifference rzucają przy złej cenie, a wyjątek w trakcie renderu
 * wywróciłby cały panel subskrypcji. Okno pokazuje wtedy wiersz planu bez
 * kwoty i bez wiersza różnicy, a zła wartość trafia do logu.
 */
function dialogPriceOrNull(
  price: string | number,
  context: { dialog: "upgrade" | "downgrade"; plan: string }
): string | number | null {
  try {
    netGrosze(price);
    return price;
  } catch {
    logger.warn("Nieprawidłowa cena planu w oknie zmiany planu", {
      ...context,
      price: String(price),
    });
    return null;
  }
}

/** Różnica cen albo null, gdy którejś ceny brak (zły format) lub różnica jest ujemna. */
function priceDifferenceOrNull(
  higher: string | number | null,
  lower: string | number | null
): string | null {
  if (higher === null || lower === null) {
    return null;
  }
  return planPriceDifference(higher, lower);
}

interface PlanActionsProps {
  subscription: SubscriptionData;
  plan: PlanData;
  allPlans: AllPlansMap;
  /** End of the period in which the purchase route refuses a new purchase (from the server), or null. */
  purchaseBlockedUntil: string | null;
  /** Poziom AI z serwera (aiTier), nie z planu — steruje opisem AI w dialogu zmiany planu. */
  aiTier: AITier;
  changePlanLoading: boolean;
  downgradeLoading: boolean;
  cancelLoading: boolean;
  /** Zakup planu: slug i wersja regulaminu z zaznaczonego pola zgody. */
  onChangePlan: ChangePlanHandler;
  onDowngrade: (slug: string) => Promise<void>;
  onCancel: () => Promise<void>;
  onRefresh: () => void;
}

export function PlanActions({
  subscription,
  plan,
  allPlans,
  purchaseBlockedUntil,
  aiTier,
  changePlanLoading,
  downgradeLoading,
  cancelLoading,
  onChangePlan,
  onDowngrade,
  onCancel,
  onRefresh,
}: PlanActionsProps) {
  const isActiveOrTrialing =
    subscription.status === "active" || subscription.status === "trialing";
  // „W sprzedaży” to nie to samo co „można kupić”: przy zamkniętym zakupie
  // przycisk prowadziłby do trasy, która odmówi, więc zamiast niego jest adres.
  const offerPro = isActiveOrTrialing && plan.slug === "basic" && isPlanOnSale("pro");
  // Przycisk zakupu tylko w okresie próbnym: zmianę planu opłaconej
  // subskrypcji trasa zakupu odrzuca (409 PLAN_CHANGE_UNSUPPORTED), więc
  // opłacony Basic dostaje adres do zgłoszenia zmiany (zmiana ręczna).
  const canBuyPro = offerPro && subscription.status === "trialing" && isPlanPurchaseOpen();
  // Obniżenie planu obsługuje trasa tylko dla subskrypcji `active` bez
  // subskrypcji w Stripe (na koniec okresu rozliczeniowego). Pro w okresie
  // próbnym dostałby 404, a opłacona subskrypcja Stripe 409
  // PLAN_CHANGE_UNSUPPORTED (Stripe pobierałby dalej cenę Pro), więc w obu
  // przypadkach zamiast przycisku jest adres: zmianę robi obsługa ręcznie.
  const paidInStripe = hasRealStripeSubscription(subscription.stripeSubscriptionId);
  const canDowngrade =
    subscription.status === "active" &&
    plan.slug === "pro" &&
    !subscription.scheduledPlanId &&
    !paidInStripe;
  const downgradeByContact =
    plan.slug === "pro" &&
    isPlanOnSale("basic") &&
    (subscription.status === "trialing" ||
      (subscription.status === "active" && paidInStripe && !subscription.scheduledPlanId));

  return (
    <div className="flex flex-wrap gap-3 pt-4 border-t">
      {/* Upgrade: Basic -> Pro (Pro w PLANS_ON_SALE i otwarty zakup planu) */}
      {canBuyPro && (
        <UpgradeDialog
          plan={plan}
          allPlans={allPlans}
          aiTier={aiTier}
          changePlanLoading={changePlanLoading}
          onChangePlan={onChangePlan}
        />
      )}

      {/* Pro w sprzedaży, zakup zamknięty albo opłacona subskrypcja: zmiana planu przez kontakt e-mail */}
      {offerPro && !canBuyPro && (
        <p className="self-center text-sm text-muted-foreground" data-testid="plan-change-contact">
          {PLAN_CHANGE_CONTACT_TEXT}
        </p>
      )}

      {/* Downgrade: Pro -> Basic (active, no Stripe subscription, no pending downgrade) */}
      {canDowngrade && (
        <DowngradeDialog
          subscription={subscription}
          plan={plan}
          allPlans={allPlans}
          downgradeLoading={downgradeLoading}
          onDowngrade={onDowngrade}
        />
      )}

      {/* Pro w okresie próbnym albo opłacony w Stripe: zmiana na Basic przez kontakt e-mail */}
      {downgradeByContact && (
        <p className="self-center text-sm text-muted-foreground" data-testid="plan-downgrade-contact">
          {PLAN_DOWNGRADE_CONTACT_TEXT}
        </p>
      )}

      {/* Cancel subscription: available for an active subscription */}
      {subscription.status === "active" && (
        <CancelDialog
          subscription={subscription}
          plan={plan}
          cancelLoading={cancelLoading}
          onCancel={onCancel}
        />
      )}

      {/* New purchase refused until the end of access: date instead of a button */}
      {purchaseBlockedUntil && (
        <p className="self-center text-sm text-muted-foreground">
          {purchaseBlockedText(purchaseBlockedUntil)}
        </p>
      )}

      {/* Reactivate subscription if canceled and a new purchase is possible */}
      {subscription.status === "canceled" && !purchaseBlockedUntil && isPlanPurchaseOpen() && (
        <Button asChild>
          <Link href="/pricing">
            <ArrowUpRight className="h-4 w-4 mr-2" />
            Aktywuj ponownie
          </Link>
        </Button>
      )}

      <Button variant="ghost" size="sm" onClick={onRefresh}>
        <RefreshCw className="h-4 w-4 mr-2" />
        Odśwież
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Upgrade dialog                                                      */
/* ------------------------------------------------------------------ */

interface UpgradeDialogProps {
  plan: PlanData;
  allPlans: AllPlansMap;
  aiTier: AITier;
  changePlanLoading: boolean;
  onChangePlan: ChangePlanHandler;
}

/** Pole zgody na regulamin przy zakupie (wersja z rejestru dokumentów). */
const TERMS_CONSENT = checkoutTermsConsent();

function UpgradeDialog({
  plan,
  allPlans,
  aiTier,
  changePlanLoading,
  onChangePlan,
}: UpgradeDialogProps) {
  const currentPrice = dialogPriceOrNull(plan.priceMonthly, { dialog: "upgrade", plan: plan.slug });
  const proPrice = dialogPriceOrNull(allPlans["pro"]?.priceMonthly ?? PLANS.pro.priceMonthly, {
    dialog: "upgrade",
    plan: "pro",
  });
  const priceIncrease = priceDifferenceOrNull(proPrice, currentPrice);
  // Zgoda na regulamin: bez zaznaczenia przycisk potwierdzenia jest nieaktywny.
  // Zamknięcie okna czyści zaznaczenie (każdy zakup to osobna zgoda).
  const [termsAccepted, setTermsAccepted] = useState(false);
  const canConfirm = TERMS_CONSENT !== null && termsAccepted && !changePlanLoading;
  async function confirmUpgrade(version: string) {
    const refusalCode = await onChangePlan("pro", version);
    // Regulamin zmienił się w trakcie: zgoda dotyczyła poprzedniej wersji.
    if (refusalCode === TERMS_VERSION_MISMATCH_CODE) setTermsAccepted(false);
  }
  return (
    <AlertDialog onOpenChange={(open) => !open && setTermsAccepted(false)}>
      <AlertDialogTrigger asChild>
        <Button disabled={changePlanLoading}>
          {changePlanLoading ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Crown className="h-4 w-4 mr-2" />
          )}
          Zmień na Pro
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <ArrowUp className="h-5 w-5 text-primary" />
            Upgrade do planu Pro
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-4">
              <p data-testid="upgrade-intro">
                {upgradeDialogIntroText(aiTier)}
              </p>

              {/* Price comparison */}
              <div className="rounded-lg border bg-muted/30 p-4 space-y-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2">
                    <Zap className="h-4 w-4 text-blue-600" />
                    <span className="font-medium">Obecny plan: Basic</span>
                  </span>
                  {currentPrice !== null && (
                    <PlanPriceHeadline
                      price={currentPrice}
                      className="font-semibold"
                      data-testid="plan-price-current"
                    />
                  )}
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2">
                    <Crown className="h-4 w-4 text-primary" />
                    <span className="font-medium">Nowy plan: Pro</span>
                  </span>
                  {proPrice !== null && (
                    <PlanPriceHeadline
                      price={proPrice}
                      className="font-semibold"
                      data-testid="plan-price-new"
                    />
                  )}
                </div>
                {priceIncrease !== null && (
                  <div className="border-t pt-2 flex items-center justify-between text-sm">
                    <span className="font-medium text-primary">
                      Różnica w cenie
                    </span>
                    <span className="font-bold text-primary">
                      +
                      <PlanPriceHeadline
                        price={priceIncrease}
                        data-testid="plan-price-difference"
                      />
                    </span>
                  </div>
                )}
                <PlanPriceFootnote />
              </div>

              {/* Extra features gained */}
              {allPlans["pro"] && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Dodatkowe funkcje w planie Pro
                  </p>
                  <div className="grid gap-1.5">
                    {allPlans["pro"].features
                      .filter(
                        (f) =>
                          !plan.features.includes(f) &&
                          f !== PRO_INCLUDES_BASIC,
                      )
                      .map((feature, idx) => (
                        <div
                          key={idx}
                          className="flex items-start gap-2 text-sm"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                          <span>{feature}</span>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <CheckoutTermsConsentField
          id="upgrade-accept-terms"
          consent={TERMS_CONSENT}
          checked={termsAccepted}
          onCheckedChange={setTermsAccepted}
          disabled={changePlanLoading}
        />
        <AlertDialogFooter>
          <AlertDialogCancel>Anuluj</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (TERMS_CONSENT && termsAccepted) void confirmUpgrade(TERMS_CONSENT.version);
            }}
            disabled={!canConfirm}
          >
            {changePlanLoading ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Crown className="h-4 w-4 mr-2" />
            )}
            Potwierdź upgrade do Pro
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/* ------------------------------------------------------------------ */
/* Downgrade dialog                                                    */
/* ------------------------------------------------------------------ */

interface DowngradeDialogProps {
  subscription: SubscriptionData;
  plan: PlanData;
  allPlans: AllPlansMap;
  downgradeLoading: boolean;
  onDowngrade: (slug: string) => Promise<void>;
}

function DowngradeDialog({
  subscription,
  plan,
  allPlans,
  downgradeLoading,
  onDowngrade,
}: DowngradeDialogProps) {
  const currentPrice = dialogPriceOrNull(plan.priceMonthly, { dialog: "downgrade", plan: plan.slug });
  const basicPrice = dialogPriceOrNull(allPlans["basic"]?.priceMonthly ?? PLANS.basic.priceMonthly, {
    dialog: "downgrade",
    plan: "basic",
  });
  const savings = priceDifferenceOrNull(currentPrice, basicPrice);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" disabled={downgradeLoading}>
          {downgradeLoading ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <ArrowDownRight className="h-4 w-4 mr-2" />
          )}
          Zmień na Basic
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <ArrowDownRight className="h-5 w-5 text-amber-600" />
            Obniżenie do planu Basic
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-4">
              <p>
                Czy na pewno chcesz obniżyć plan do Basic? Po zakończeniu
                bieżącego okresu rozliczeniowego stracisz dostęp do:
              </p>

              {/* Pro-only features that will be lost — lista z src/lib/plan-features.ts */}
              <div className="rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 p-4 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  Funkcje planu Pro, które stracisz
                </p>
                <ul className="grid gap-1.5" data-testid="downgrade-lost-features">
                  {proOnlyFeatures().map((feature) => (
                    <li key={feature} className="flex items-start gap-2 text-sm">
                      <XCircle className="h-3.5 w-3.5 text-red-500 shrink-0 mt-0.5" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Price comparison */}
              <div className="rounded-lg border bg-muted/30 p-4 space-y-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2">
                    <Crown className="h-4 w-4 text-primary" />
                    <span className="font-medium">Obecny plan: Pro</span>
                  </span>
                  {currentPrice !== null && (
                    <PlanPriceHeadline
                      price={currentPrice}
                      className="font-semibold"
                      data-testid="plan-price-current"
                    />
                  )}
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2">
                    <Zap className="h-4 w-4 text-blue-600" />
                    <span className="font-medium">Nowy plan: Basic</span>
                  </span>
                  {basicPrice !== null && (
                    <PlanPriceHeadline
                      price={basicPrice}
                      className="font-semibold"
                      data-testid="plan-price-new"
                    />
                  )}
                </div>
                {savings !== null && (
                  <div className="border-t pt-2 flex items-center justify-between text-sm">
                    <span className="font-medium text-green-600">
                      Oszczędzasz
                    </span>
                    <PlanPriceHeadline
                      price={savings}
                      className="font-bold text-green-600"
                      data-testid="plan-price-difference"
                    />
                  </div>
                )}
                <PlanPriceFootnote />
              </div>

              {/* When it takes effect */}
              <div className="flex items-start gap-2 text-sm text-muted-foreground">
                <CalendarDays className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Zmiana wejdzie w życie po zakończeniu bieżącego okresu
                  rozliczeniowego
                  {subscription.currentPeriodEnd
                    ? ` (${formatDate(subscription.currentPeriodEnd)})`
                    : ""}
                  . Do tego czasu zachowasz pełny dostęp do funkcji Pro.
                </span>
              </div>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Anuluj</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => onDowngrade("basic")}
            disabled={downgradeLoading}
            className="bg-warning text-warning-foreground hover:bg-warning/90"
          >
            {downgradeLoading ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <ArrowDownRight className="h-4 w-4 mr-2" />
            )}
            Potwierdź obniżenie planu
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/* ------------------------------------------------------------------ */
/* Cancel dialog                                                       */
/* ------------------------------------------------------------------ */

interface CancelDialogProps {
  subscription: SubscriptionData;
  plan: PlanData;
  cancelLoading: boolean;
  onCancel: () => Promise<void>;
}

function CancelDialog({
  subscription,
  plan,
  cancelLoading,
  onCancel,
}: CancelDialogProps) {
  const now = new Date();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="destructive" disabled={cancelLoading}>
          {cancelLoading ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <XCircle className="h-4 w-4 mr-2" />
          )}
          Anuluj subskrypcję
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Anulować subskrypcję?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3">
              <p>
                Czy na pewno chcesz anulować subskrypcję planu{" "}
                <span className="font-semibold">{plan.name}</span>?
              </p>
              <div className="flex items-start gap-2 p-3 rounded-lg bg-blue-50 border border-blue-200 dark:bg-blue-950/20 dark:border-blue-800">
                <CalendarDays className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
                <p className="text-sm text-blue-700 dark:text-blue-300">
                  {cancelDialogAccessText(
                    plan.name,
                    subscription.currentPeriodEnd,
                    now,
                  )}
                </p>
              </div>
              <p className="text-sm text-muted-foreground">
                {cancelDialogRepurchaseText(
                  subscription.stripeSubscriptionId,
                  subscription.currentPeriodEnd,
                  now,
                )}
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Nie, zachowaj</AlertDialogCancel>
          <AlertDialogAction
            onClick={onCancel}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            Tak, anuluj subskrypcję
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
