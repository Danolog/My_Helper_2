"use client";

import { Suspense } from "react";
import { ActivationToast } from "./_components/activation-toast";
import { BasicPlanStaffProvider } from "./_components/basic-plan-staff";
import { CurrentPlanCard } from "./_components/current-plan-card";
import { ErrorState } from "./_components/error-state";
import { ExpirationWarningCard } from "./_components/expiration-warning-card";
import { LoadingSkeleton } from "./_components/loading-skeleton";
import { NoSubscription } from "./_components/no-subscription";
import { PaymentHistoryCard } from "./_components/payment-history-card";
import { PilotDiscountProvider } from "./_components/pilot-discount";
import { PlanUnreadableCard } from "./_components/plan-unreadable-card";
import { RenewalCard } from "./_components/renewal-card";
import { SubscriptionHeader } from "./_components/subscription-header";
import { TechnicalInfoCard } from "./_components/technical-info-card";
import { useSubscriptionData } from "./_hooks/use-subscription-data";

export default function SubscriptionPage() {
  const {
    subscription,
    plan,
    allPlans,
    scheduledPlan,
    access,
    purchaseBlockedUntil,
    aiTier,
    staffOverBasicLimit,
    pilotDiscount,
    loading,
    error,
    expirationData,
    cancelLoading,
    changePlanLoading,
    cancelDowngradeLoading,
    fetchSubscription,
    handleCancel,
    handleChangePlan,
    handleCancelDowngrade,
    setLoading,
  } = useSubscriptionData();

  return (
    // Limit osób planu Basic i rabat pilotażowy dla każdego miejsca zakupu na stronie (PanelPurchase).
    <BasicPlanStaffProvider value={staffOverBasicLimit}>
      <PilotDiscountProvider value={pilotDiscount}>
        <div className="container mx-auto p-6 max-w-4xl">
          {/* Activation toast handler */}
          <Suspense fallback={null}>
            <ActivationToast />
          </Suspense>

          {/* Header */}
          <SubscriptionHeader />

          {/* Loading State */}
          {loading && <LoadingSkeleton />}

          {/* Error State */}
          {!loading && error && (
            <ErrorState
              error={error}
              onRetry={() => {
                setLoading(true);
                fetchSubscription();
              }}
            />
          )}

          {/* No Subscription */}
          {/* Lista planów ładuje się razem z subskrypcją, także gdy wiersza subskrypcji nie ma. */}
          {!loading && !error && !subscription && (
            <NoSubscription
              allPlans={allPlans}
              aiTier={aiTier}
              changePlanLoading={changePlanLoading}
              onChangePlan={handleChangePlan}
            />
          )}

          {/* Wiersz subskrypcji bez planu (np. plan usunięty) */}
          {!loading && !error && subscription && !plan && (
            <PlanUnreadableCard
              subscription={subscription}
              access={access}
              purchaseBlockedUntil={purchaseBlockedUntil}
            />
          )}

          {/* Active Subscription */}
          {!loading && !error && subscription && plan && (
            <div className="space-y-6">
              <CurrentPlanCard
                subscription={subscription}
                plan={plan}
                allPlans={allPlans}
                scheduledPlan={scheduledPlan}
                access={access}
                purchaseBlockedUntil={purchaseBlockedUntil}
                aiTier={aiTier}
                changePlanLoading={changePlanLoading}
                cancelLoading={cancelLoading}
                cancelDowngradeLoading={cancelDowngradeLoading}
                onChangePlan={handleChangePlan}
                onCancel={handleCancel}
                onCancelDowngrade={handleCancelDowngrade}
                onRefresh={() => {
                  setLoading(true);
                  fetchSubscription();
                }}
              />

              <PaymentHistoryCard />

              {/* Expiration Warning Card */}
              {(subscription.status === "active" ||
                subscription.status === "trialing") &&
                expirationData && (
                  <ExpirationWarningCard
                    subscription={subscription}
                    expirationData={expirationData}
                  />
                )}

              {/* Automatic Renewal Card */}
              {subscription.status === "active" && (
                <RenewalCard
                  subscription={subscription}
                  plan={plan}
                  scheduledPlan={scheduledPlan}
                />
              )}

              {/* Technical Info */}
              <TechnicalInfoCard subscription={subscription} />
            </div>
          )}
        </div>
      </PilotDiscountProvider>
    </BasicPlanStaffProvider>
  );
}
