"use client";

import Link from "next/link";
import { AlertTriangle, Timer, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trialTone } from "@/components/subscription/trial-tone";
import { useSubscription } from "@/hooks/use-subscription";
import { isPlanPurchaseOpen } from "@/lib/features";

export function DashboardTrialBanner() {
  const { isTrialing, trialDaysRemaining } = useSubscription();

  if (!isTrialing || trialDaysRemaining === null) return null;

  const purchaseOpen = isPlanPurchaseOpen();
  const isNearEnd = trialDaysRemaining <= 3;
  const tone = trialTone(isNearEnd);

  return (
    <div
      className={`flex items-center gap-3 p-4 rounded-lg mb-6 ${tone.surface}`}
      data-testid="dashboard-trial-banner"
      data-tone={isNearEnd ? "near-end" : "normal"}
    >
      {isNearEnd ? (
        <AlertTriangle className={`h-5 w-5 shrink-0 ${tone.icon}`} />
      ) : (
        <Timer className={`h-5 w-5 shrink-0 ${tone.icon}`} />
      )}
      <div className="flex-1">
        <p className={`text-sm font-semibold ${tone.title}`}>
          {isNearEnd
            ? `Okres próbny kończy się za ${trialDaysRemaining} ${trialDaysRemaining === 1 ? "dzień" : "dni"}!`
            : `Okres próbny - pozostało ${trialDaysRemaining} ${trialDaysRemaining === 1 ? "dzień" : "dni"}`
          }
        </p>
        <p className={`text-sm mt-0.5 ${tone.body}`}>
          {isNearEnd
            ? purchaseOpen
              ? "Wykup subskrypcję, aby zachować pełny dostęp po okresie próbnym."
              : "Po zakończeniu okresu próbnego panel przejdzie w tryb tylko do odczytu."
            : // Bez liczby dni: salon może mieć indywidualną datę końca okresu próbnego.
              // Bez „pełnych funkcji”: przy wyłączonym AI nie byłoby to prawdą.
              "Korzystasz z Aplikacji w okresie próbnym."
          }
        </p>
      </div>
      <Button asChild size="sm" variant={isNearEnd ? "default" : "outline"}>
        <Link href="/dashboard/subscription">
          <CreditCard className="h-3 w-3 mr-2" />
          {isNearEnd
            ? purchaseOpen ? "Wykup teraz" : "Szczegóły"
            : "Zarządzaj"}
        </Link>
      </Button>
    </div>
  );
}
