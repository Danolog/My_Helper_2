"use client";

import { useId } from "react";

import {
  Crown,
  Zap,
  CalendarDays,
  CreditCard,
  Check,
  AlertTriangle,
  Loader2,
  XCircle,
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
import { Badge } from "@/components/ui/badge";
import {
  PlanNetPriceFootnote,
  PlanNetPriceHeadline,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AI_DISABLED_MESSAGE, type AITier } from "@/lib/ai/plan-ai-limits";
import { PLAN_AI_FEATURE_ROWS } from "@/lib/plan-features";
import {
  canceledNoticeText,
  formatDate,
  pastDueNoticeText,
  periodEndLabel,
  planFeaturesHeading,
  statusColor,
  statusLabel,
} from "../_types";
import { PlanActions } from "./plan-actions";
import { TrialNotice } from "./trial-notice";
import type {
  AccessData,
  SubscriptionData,
  PlanData,
  ScheduledPlanData,
  AllPlansMap,
  ChangePlanHandler,
} from "../_types";

interface CurrentPlanCardProps {
  subscription: SubscriptionData;
  plan: PlanData;
  allPlans: AllPlansMap;
  scheduledPlan: ScheduledPlanData;
  access: AccessData | null;
  /** End of the period in which the purchase route refuses a new purchase (from the server), or null. */
  purchaseBlockedUntil: string | null;
  /**
   * Poziom AI z serwera (aiTier); steruje zastrzeżeniem przy wierszach AI
   * listy funkcji (`none` = AI nie działa).
   */
  aiTier: AITier;
  changePlanLoading: boolean;
  cancelLoading: boolean;
  cancelDowngradeLoading: boolean;
  onChangePlan: ChangePlanHandler;
  onCancel: () => Promise<void>;
  onCancelDowngrade: () => Promise<void>;
  onRefresh: () => void;
}

export function CurrentPlanCard({
  subscription,
  plan,
  allPlans,
  scheduledPlan,
  access,
  purchaseBlockedUntil,
  aiTier,
  changePlanLoading,
  cancelLoading,
  cancelDowngradeLoading,
  onChangePlan,
  onCancel,
  onCancelDowngrade,
  onRefresh,
}: CurrentPlanCardProps) {
  const footnoteId = useId();
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-primary/10">
              {plan.slug === "pro" ? (
                <Crown className="h-5 w-5 text-primary" />
              ) : (
                <Zap className="h-5 w-5 text-blue-600" />
              )}
            </div>
            <div>
              <CardTitle className="text-xl">Plan {plan.name}</CardTitle>
              <CardDescription>
                <PlanNetPriceHeadline price={plan.priceMonthly} footnoteId={footnoteId} />
              </CardDescription>
            </div>
          </div>
          <Badge className={statusColor(subscription.status)}>
            {statusLabel(subscription.status)}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Subscription Details */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="flex items-start gap-3 p-3 rounded-lg border">
            <CalendarDays className="h-5 w-5 text-muted-foreground mt-0.5" />
            <div>
              <p className="text-sm font-medium">Początek okresu</p>
              <p className="text-sm text-muted-foreground">
                {formatDate(subscription.currentPeriodStart)}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 p-3 rounded-lg border">
            <CalendarDays className="h-5 w-5 text-muted-foreground mt-0.5" />
            <div>
              <p className="text-sm font-medium">
                {periodEndLabel(subscription.status)}
              </p>
              <p className="text-sm text-muted-foreground">
                {subscription.status === "trialing" &&
                subscription.trialEndsAt
                  ? formatDate(subscription.trialEndsAt)
                  : formatDate(subscription.currentPeriodEnd)}
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 p-3 rounded-lg border">
            <CreditCard className="h-5 w-5 text-muted-foreground mt-0.5" />
            <div>
              <p className="text-sm font-medium">
                {subscription.status === "trialing"
                  ? "Cena po okresie próbnym"
                  : "Kwota"}
              </p>
              <p className="text-sm text-muted-foreground">
                {subscription.status === "trialing" ? (
                  <PlanNetPriceHeadline price={plan.priceMonthly} footnoteId={footnoteId} />
                ) : (
                  <PlanPriceHeadline price={plan.priceMonthly} />
                )}
              </p>
            </div>
          </div>
        </div>

        {/* Trial period notice */}
        <TrialNotice
          subscription={subscription}
          plan={plan}
          allPlans={allPlans}
          changePlanLoading={changePlanLoading}
          onChangePlan={onChangePlan}
          footnoteId={footnoteId}
        />

        {/* Canceled notice */}
        {subscription.status === "canceled" && (
          <div className="flex items-start gap-3 p-4 rounded-lg bg-red-50 border border-red-200 dark:bg-red-950/20 dark:border-red-800">
            <AlertTriangle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-red-800 dark:text-red-200">
                Subskrypcja anulowana
              </p>
              <p className="text-sm text-red-600 dark:text-red-300">
                {canceledNoticeText(subscription.canceledAt, access, purchaseBlockedUntil)}
              </p>
            </div>
          </div>
        )}

        {/* Past due notice */}
        {subscription.status === "past_due" && (
          <div className="flex items-start gap-3 p-4 rounded-lg bg-amber-50 border border-amber-200 dark:bg-amber-950/20 dark:border-amber-800">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
                Zaległa płatność
              </p>
              <p className="text-sm text-amber-600 dark:text-amber-300">
                {pastDueNoticeText(access, purchaseBlockedUntil)}
              </p>
            </div>
          </div>
        )}

        {/* Pending downgrade notice */}
        {subscription.scheduledPlanId && scheduledPlan && (
          <PendingDowngradeNotice
            subscription={subscription}
            scheduledPlan={scheduledPlan}
            footnoteId={footnoteId}
            cancelDowngradeLoading={cancelDowngradeLoading}
            onCancelDowngrade={onCancelDowngrade}
          />
        )}

        {/* Plan Features */}
        <div>
          <h3 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider mb-3">
            {planFeaturesHeading(plan.name, access)}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {plan.features.map((feature, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <Check className="h-4 w-4 text-green-600 shrink-0 mt-0.5" />
                <span className="text-sm">
                  {feature}
                  {/* Wiersz AI przy poziomie none: lista nie może sugerować, że AI działa. */}
                  {aiTier === "none" && PLAN_AI_FEATURE_ROWS.includes(feature) && (
                    <span
                      className="block text-xs text-muted-foreground"
                      data-testid="plan-ai-disabled-note"
                    >
                      {AI_DISABLED_MESSAGE}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Actions */}
        <PlanActions
          subscription={subscription}
          plan={plan}
          allPlans={allPlans}
          purchaseBlockedUntil={purchaseBlockedUntil}
          changePlanLoading={changePlanLoading}
          cancelLoading={cancelLoading}
          onChangePlan={onChangePlan}
          onCancel={onCancel}
          onRefresh={onRefresh}
          footnoteId={footnoteId}
        />

        {/* Przypis do cen netto z gwiazdką w tej karcie (także w zaplanowanym obniżeniu planu
            i przy wyborze planu w bloku zakupu). Kwota zakupu jest brutto i mówi to sama. */}
        <PlanNetPriceFootnote id={footnoteId} />
      </CardContent>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Pending downgrade notice (private to this file)                     */
/* ------------------------------------------------------------------ */

interface PendingDowngradeNoticeProps {
  subscription: SubscriptionData;
  scheduledPlan: NonNullable<ScheduledPlanData>;
  footnoteId: string;
  cancelDowngradeLoading: boolean;
  onCancelDowngrade: () => Promise<void>;
}

function PendingDowngradeNotice({
  subscription,
  scheduledPlan,
  footnoteId,
  cancelDowngradeLoading,
  onCancelDowngrade,
}: PendingDowngradeNoticeProps) {
  return (
    <div className="flex items-start gap-3 p-4 rounded-lg bg-amber-50 border border-amber-200 dark:bg-amber-950/20 dark:border-amber-800">
      <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
      <div className="flex-1">
        <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
          Zaplanowane obniżenie planu
        </p>
        <p className="text-sm text-amber-600 dark:text-amber-300">
          Twój plan zostanie zmieniony na{" "}
          <span className="font-semibold">{scheduledPlan.name}</span> za{" "}
          <PlanNetPriceHeadline price={scheduledPlan.priceMonthly} footnoteId={footnoteId} />
          {subscription.scheduledChangeAt
            ? ` dnia ${formatDate(subscription.scheduledChangeAt)}`
            : " po zakończeniu bieżącego okresu rozliczeniowego"}
          . Do tego czasu zachowujesz pełny dostęp do funkcji Pro.
        </p>
        <div className="mt-3">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={cancelDowngradeLoading}
                className="border-amber-300 text-amber-700 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-amber-950"
              >
                {cancelDowngradeLoading ? (
                  <Loader2 className="h-3 w-3 mr-2 animate-spin" />
                ) : (
                  <XCircle className="h-3 w-3 mr-2" />
                )}
                Anuluj obniżenie planu
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Anulować obniżenie planu?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  Twój plan Pro pozostanie aktywny bez zmian. Zaplanowane
                  obniżenie do planu {scheduledPlan.name} zostanie anulowane.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>
                  Nie, zachowaj obniżenie
                </AlertDialogCancel>
                <AlertDialogAction onClick={onCancelDowngrade}>
                  Tak, anuluj obniżenie
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
    </div>
  );
}
