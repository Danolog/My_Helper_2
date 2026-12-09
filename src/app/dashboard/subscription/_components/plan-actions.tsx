"use client";

import { Loader2, XCircle, CalendarDays, RefreshCw } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import type { AITier } from "@/lib/ai/plan-ai-limits";
import { trialForfeitApplies } from "@/lib/legal/checkout-consent";
import { isPlanOnSale } from "@/lib/plan-catalog";
import { PLAN_CHANGE_CONTACT_TEXT, PLAN_DOWNGRADE_CONTACT_TEXT } from "@/lib/support-contact";
import {
  cancelDialogAccessText,
  cancelDialogRepurchaseText,
  purchaseBlockedText,
} from "../_types";
import { PanelPurchase, trialPurchaseSpot } from "./panel-purchase";
import type {
  SubscriptionData,
  PlanData,
  AllPlansMap,
  ChangePlanHandler,
} from "../_types";

interface PlanActionsProps {
  subscription: SubscriptionData;
  plan: PlanData;
  allPlans: AllPlansMap;
  /** Koniec okresu, w którym trasa zakupu odmawia nowego zakupu (z serwera), albo null. */
  purchaseBlockedUntil: string | null;
  /** Poziom AI z serwera (aiTier): przy `none` lista funkcji w wyborze planu ma dopisek przy wierszach AI. */
  aiTier: AITier;
  changePlanLoading: boolean;
  cancelLoading: boolean;
  /** Zakup planu: slug i wersja regulaminu z zaznaczonego pola zgody. */
  onChangePlan: ChangePlanHandler;
  onCancel: () => Promise<void>;
  onRefresh: () => void;
  /** Id przypisu o cenach netto karty planu: wskazuje go wybór planu przy ponownym zakupie. */
  footnoteId?: string | undefined;
}

export function PlanActions({
  subscription,
  plan,
  allPlans,
  purchaseBlockedUntil,
  aiTier,
  changePlanLoading,
  cancelLoading,
  onChangePlan,
  onCancel,
  onRefresh,
  footnoteId,
}: PlanActionsProps) {
  const isActiveOrTrialing =
    subscription.status === "active" || subscription.status === "trialing";
  // W okresie próbnym przy otwartym zakupie salon wybiera Basic albo Pro w bloku
  // zakupu: w komunikacie okresu próbnego (TrialNotice), a bez daty końca — gdy
  // TrialNotice nic nie pokazuje — tutaj. Wtedy nie ma adresu do zgłoszenia
  // zmiany planu (jedno miejsce zakupu).
  const trialSpot = trialPurchaseSpot(subscription);
  const trialPurchaseInPanel = trialSpot === "trial-notice" || trialSpot === "plan-actions";
  // Zmianę planu opłaconej subskrypcji trasa zakupu odrzuca (409
  // PLAN_CHANGE_UNSUPPORTED), a trasa obniżenia odpowiada 409 każdej aktywnej
  // subskrypcji: zmianę robi obsługa, więc zamiast przycisku jest adres. Tak
  // samo w okresie próbnym przy zamkniętym zakupie (nie ma czym kupić) i w
  // okresie próbnym prowadzonym przez Stripe (trasa zakupu odpowie 409).
  const offerProByContact =
    isActiveOrTrialing && !trialPurchaseInPanel && plan.slug === "basic" && isPlanOnSale("pro");
  const downgradeByContact =
    isActiveOrTrialing && !trialPurchaseInPanel && plan.slug === "pro" && isPlanOnSale("basic");

  return (
    <div className="flex flex-wrap gap-3 pt-4 border-t">
      {/* Basic -> Pro: zmiana planu przez kontakt e-mail */}
      {offerProByContact && (
        <p className="self-center text-sm text-muted-foreground" data-testid="plan-change-contact">
          {PLAN_CHANGE_CONTACT_TEXT}
        </p>
      )}

      {/* Pro -> Basic: zmiana planu przez kontakt e-mail */}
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

      {/* Okres próbny bez daty końca: TrialNotice nic nie pokazuje, zakup z wyborem planu tutaj */}
      {trialSpot === "plan-actions" && (
        <PanelPurchase
          id="trial-no-end-accept-terms"
          className="basis-full"
          allPlans={allPlans}
          aiTier={aiTier}
          defaultPlanSlug={plan.slug}
          footnoteId={footnoteId}
          changePlanLoading={changePlanLoading}
          onChangePlan={onChangePlan}
          trialActive={trialForfeitApplies(subscription.status, subscription.trialEndsAt, new Date())}
          closedTestId="trial-purchase-closed"
        />
      )}

      {/* Anulowana, ponowny zakup nie odmówiony: zakup w panelu z wyborem planu (zamknięty zakup = zdanie z kontaktem) */}
      {subscription.status === "canceled" && !purchaseBlockedUntil && (
        <PanelPurchase
          id="canceled-accept-terms"
          className="basis-full"
          allPlans={allPlans}
          aiTier={aiTier}
          defaultPlanSlug={plan.slug}
          footnoteId={footnoteId}
          changePlanLoading={changePlanLoading}
          onChangePlan={onChangePlan}
          trialActive={false}
          closedTestId="canceled-purchase-closed"
        />
      )}

      <Button variant="ghost" size="sm" onClick={onRefresh}>
        <RefreshCw className="h-4 w-4 mr-2" />
        Odśwież
      </Button>
    </div>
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
