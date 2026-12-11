"use client";

import { useEffect, useState, useCallback } from "react";
import { toast } from "sonner";
import { parseAITier, type AITier } from "@/lib/ai/plan-ai-limits";
import { mutationFetch } from "@/lib/api-client";
import { TERMS_VERSION_MISMATCH_CODE, documentVersionFromResponse } from "@/lib/legal/checkout-consent";
import { parseStaffOverBasicLimit, type StaffOverBasicLimit } from "../_components/basic-plan-staff";
import { parsePilotDiscount, type PilotDiscountOffer } from "../_components/pilot-discount";
import { cancelSuccessDescription } from "../_types";
import type {
  AccessData,
  ChangePlanHandler,
  PurchaseRefusal,
  SubscriptionData,
  PlanData,
  ScheduledPlanData,
  AllPlansMap,
  ExpirationData,
} from "../_types";

interface UseSubscriptionDataReturn {
  subscription: SubscriptionData | null;
  plan: PlanData | null;
  allPlans: AllPlansMap;
  scheduledPlan: ScheduledPlanData;
  access: AccessData | null;
  purchaseBlockedUntil: string | null;
  /**
   * Poziom AI z serwera (pole `aiTier`), ta sama reguła co `useSubscription`:
   * tylko przy `aiAvailable === true` i znanej wartości poziomu; brak pola,
   * inna wartość, sprzeczne pola albo błąd odczytu = `none` (fail-closed).
   */
  aiTier: AITier;
  /** Więcej osób przyjmujących klientów, niż obejmuje Basic (z serwera); null = Basic do wyboru. */
  staffOverBasicLimit: StaffOverBasicLimit | null;
  /** Rabat pilotażowy przy zakupie (z serwera); null = zwykłe ceny. */
  pilotDiscount: PilotDiscountOffer | null;
  loading: boolean;
  error: string | null;
  expirationData: ExpirationData | null;
  cancelLoading: boolean;
  changePlanLoading: boolean;
  cancelDowngradeLoading: boolean;
  fetchSubscription: (signal?: AbortSignal | null) => Promise<void>;
  handleCancel: () => Promise<void>;
  /** Zwraca kod odmowy trasy zakupu (przy zmianie regulaminu z nową wersją) albo null (`ChangePlanHandler`). */
  handleChangePlan: ChangePlanHandler;
  handleCancelDowngrade: () => Promise<void>;
  setLoading: (loading: boolean) => void;
}

export function useSubscriptionData(): UseSubscriptionDataReturn {
  const [subscription, setSubscription] = useState<SubscriptionData | null>(
    null,
  );
  const [plan, setPlan] = useState<PlanData | null>(null);
  const [allPlans, setAllPlans] = useState<AllPlansMap>({});
  const [scheduledPlan, setScheduledPlan] = useState<ScheduledPlanData>(null);
  const [access, setAccess] = useState<AccessData | null>(null);
  const [purchaseBlockedUntil, setPurchaseBlockedUntil] = useState<
    string | null
  >(null);
  const [aiTier, setAiTier] = useState<AITier>("none");
  const [staffOverBasicLimit, setStaffOverBasicLimit] = useState<StaffOverBasicLimit | null>(null);
  const [pilotDiscount, setPilotDiscount] = useState<PilotDiscountOffer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [changePlanLoading, setChangePlanLoading] = useState(false);
  const [cancelDowngradeLoading, setCancelDowngradeLoading] = useState(false);
  const [expirationData, setExpirationData] = useState<ExpirationData | null>(
    null,
  );

  const fetchExpirationWarning = useCallback(
    async (signal: AbortSignal | null = null) => {
      try {
        const res = await fetch("/api/subscriptions/expiration-warning", {
          signal,
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.success && data.data) {
          setExpirationData(data.data);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        // Non-critical, silently fail
      }
    },
    [],
  );

  const fetchSubscription = useCallback(
    async (signal: AbortSignal | null = null) => {
      try {
        setError(null);
        const [subRes, plansRes] = await Promise.all([
          fetch("/api/subscriptions/current", { signal }),
          fetch("/api/subscription-plans", { signal }),
        ]);
        const subData = await subRes.json();
        const plansData = await plansRes.json();

        if (!subRes.ok || !subData.success) {
          throw new Error(
            subData.error || "Nie udało się pobrać subskrypcji",
          );
        }

        setSubscription(subData.subscription ?? null);
        setPlan(subData.plan ?? null);
        setScheduledPlan(subData.scheduledPlan ?? null);
        setAccess(subData.access ?? null);
        setPurchaseBlockedUntil(subData.purchaseBlockedUntil ?? null);
        setAiTier(subData.aiAvailable === true ? parseAITier(subData.aiTier) : "none");
        setStaffOverBasicLimit(parseStaffOverBasicLimit(subData.staffOverBasicLimit));
        setPilotDiscount(parsePilotDiscount(subData.pilotDiscount));

        // Build a map of all plans by slug for price comparison
        if (plansData.success && Array.isArray(plansData.data)) {
          const map: AllPlansMap = {};
          for (const p of plansData.data) {
            map[p.slug] = p;
          }
          setAllPlans(map);
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
        setAiTier("none");
        setPilotDiscount(null);
        setError(
          "Nie udało się załadować informacji o subskrypcji. Spróbuj ponownie później.",
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchSubscription(controller.signal);
    fetchExpirationWarning(controller.signal);
    return () => controller.abort();
  }, [fetchSubscription, fetchExpirationWarning]);

  /** Cancel the current subscription. */
  const handleCancel = useCallback(async () => {
    setCancelLoading(true);
    try {
      const res = await mutationFetch("/api/subscriptions/cancel", {
        method: "POST",
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        toast.error(data.error || "Nie udało się anulować subskrypcji");
        return;
      }

      toast.success("Subskrypcja anulowana", {
        description: cancelSuccessDescription(
          data.subscription?.currentPeriodEnd ??
            subscription?.currentPeriodEnd,
          new Date(),
        ),
      });

      // Refresh subscription data
      setLoading(true);
      await fetchSubscription();
    } catch {
      toast.error("Wystąpił błąd podczas anulowania subskrypcji");
    } finally {
      setCancelLoading(false);
    }
  }, [fetchSubscription, subscription?.currentPeriodEnd]);

  /**
   * Change the plan (upgrade only).
   * Uses the checkout API which handles new subscriptions and upgrades.
   * `acceptedTermsVersion`: wersja regulaminu z zaznaczonego pola zgody.
   * `acceptedDpaVersion`: wersja umowy powierzenia z pola, które panel pokazuje po
   * 409 DPA_ACCEPTANCE_REQUIRED; bez niego pole nie trafia do żądania.
   */
  const handleChangePlan = useCallback(
    async (targetSlug: string, acceptedTermsVersion: string, acceptedDpaVersion?: string): Promise<PurchaseRefusal> => {
      setChangePlanLoading(true);
      try {
        const res = await mutationFetch("/api/subscriptions/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            acceptedDpaVersion === undefined
              ? { planSlug: targetSlug, acceptedTermsVersion }
              : { planSlug: targetSlug, acceptedTermsVersion, acceptedDpaVersion },
          ),
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          const code = typeof data.code === "string" ? data.code : null;
          // Regulamin zmienił się przy otwartej karcie, a trasa podała bieżącą wersję:
          // karta zakupu pokaże pole zgody z tą wersją i zdanie o zmianie (role="status").
          // Bez toastu: czytnik ekranu przeczytałby to samo zdanie drugi raz.
          const newTermsVersion =
            code === TERMS_VERSION_MISMATCH_CODE ? documentVersionFromResponse(data.termsVersion) : null;
          // Pozostałe odmowy z trasy (m.in. 409 o umowie powierzenia) pokazane salonowi w toaście.
          if (newTermsVersion === null) toast.error(data.error || "Nie udało się zmienić planu");
          // 409: the purchase was refused; refresh the current subscription data.
          if (res.status === 409) {
            await fetchSubscription();
          }
          if (code !== null && newTermsVersion !== null) return { code, termsVersion: newTermsVersion };
          return code;
        }

        // Navigate to checkout URL or refresh if dev fallback
        if (data.url) {
          if (data.url.startsWith("/")) {
            // Dev fallback - local redirect with upgraded param
            window.location.href = data.url;
          } else {
            // Stripe checkout URL
            window.location.href = data.url;
          }
        }
      } catch {
        toast.error("Wystąpił błąd podczas zmiany planu");
      } finally {
        setChangePlanLoading(false);
      }
      return null;
    },
    [fetchSubscription],
  );

  /** Cancel a scheduled downgrade. */
  const handleCancelDowngrade = useCallback(async () => {
    setCancelDowngradeLoading(true);
    try {
      const res = await mutationFetch("/api/subscriptions/downgrade", {
        method: "DELETE",
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        toast.error(data.error || "Nie udało się anulować obniżenia planu");
        return;
      }

      toast.success("Obniżenie planu anulowane", {
        description: "Twój plan Pro pozostaje aktywny.",
      });

      // Refresh subscription data
      setLoading(true);
      await fetchSubscription();
    } catch {
      toast.error("Wystąpił błąd podczas anulowania obniżenia planu");
    } finally {
      setCancelDowngradeLoading(false);
    }
  }, [fetchSubscription]);

  return {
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
  };
}
