"use client";

import Link from "next/link";
import { AlertTriangle, Timer, CreditCard, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trialTone } from "@/components/subscription/trial-tone";
import { useSubscription } from "@/hooks/use-subscription";
import { isPlanPurchaseOpen } from "@/lib/features";
import {
  PAYMENT_FAILED_GRACE_TITLE,
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_CONTACT_TEXT,
  READ_ONLY_PAST_DUE_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  paymentFailedGraceText,
  readOnlyTitle,
} from "@/lib/salon-read-only";

/**
 * Odliczanie okresu próbnego na stronie głównej panelu. Po końcu okresu
 * próbnego (serwer: `access.mode === "read_only"`) milknie — zamiast
 * „kończy się za 0 dni” stan opisuje `DashboardReadOnlyBanner` w layoucie.
 */
export function DashboardTrialBanner() {
  const { isTrialing, trialDaysRemaining, readOnly } = useSubscription();

  if (readOnly || !isTrialing || trialDaysRemaining === null) return null;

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

/**
 * Baner trybu tylko do odczytu (decyzja D2) na każdej stronie panelu
 * (layout). Pokazuje się, gdy serwer zwrócił `access.mode === "read_only"`:
 * okres próbny po terminie albo subskrypcja nieaktywna. Zapisów i tak
 * odmawia serwer (403 SALON_READ_ONLY), baner tylko to zapowiada.
 *
 * Zaległa płatność po okresie łaski (`past_due`): zamiast „Wykup” — opłacenie
 * faktury inną kartą albo kontakt, bo subskrypcja w Stripe dalej istnieje
 * i nowy zakup założyłby drugą (dług D-811-1).
 */
export function DashboardReadOnlyBanner({ className = "" }: { className?: string }) {
  const { readOnly, accessState } = useSubscription();

  if (!readOnly) return null;

  const pastDue = accessState === "past_due";
  const purchaseOpen = !pastDue && isPlanPurchaseOpen();
  const tone = trialTone(true);
  const action = pastDue ? READ_ONLY_PAST_DUE_TEXT : purchaseOpen ? READ_ONLY_PURCHASE_TEXT : READ_ONLY_CONTACT_TEXT;

  return (
    <div
      role="status"
      className={`flex items-center gap-3 p-4 rounded-lg ${tone.surface} ${className}`}
      data-testid="dashboard-read-only-banner"
    >
      <Lock className={`h-5 w-5 shrink-0 ${tone.icon}`} aria-hidden="true" />
      <div className="flex-1">
        <p className={`text-sm font-semibold ${tone.title}`}>
          {readOnlyTitle(accessState ?? "inactive")}
        </p>
        <p className={`text-sm mt-0.5 ${tone.body}`}>
          {READ_ONLY_BANNER_TEXT} {action}
        </p>
      </div>
      <Button asChild size="sm">
        <Link href="/dashboard/subscription">
          <CreditCard className="h-3 w-3 mr-2" />
          {purchaseOpen ? "Wykup teraz" : "Szczegóły"}
        </Link>
      </Button>
    </div>
  );
}

/**
 * Baner okresu łaski po nieudanej płatności za plan (`access.state === "past_due"`
 * przy pełnym dostępie): termin pełnego dostępu i co zrobić. Po okresie łaski
 * serwer zwraca tryb tylko do odczytu i stan opisuje `DashboardReadOnlyBanner`.
 * Bez przycisku zakupu: portalu płatności Stripe w panelu nie ma.
 */
export function DashboardPaymentFailedBanner({ className = "" }: { className?: string }) {
  const { readOnly, accessState, accessUntil } = useSubscription();

  if (readOnly || accessState !== "past_due") return null;

  const tone = trialTone(true);

  return (
    <div
      role="status"
      className={`flex items-center gap-3 p-4 rounded-lg ${tone.surface} ${className}`}
      data-testid="dashboard-payment-failed-banner"
    >
      <AlertTriangle className={`h-5 w-5 shrink-0 ${tone.icon}`} aria-hidden="true" />
      <div className="flex-1">
        <p className={`text-sm font-semibold ${tone.title}`}>{PAYMENT_FAILED_GRACE_TITLE}</p>
        <p className={`text-sm mt-0.5 ${tone.body}`}>{paymentFailedGraceText(accessUntil ?? null)}</p>
      </div>
      <Button asChild size="sm" variant="outline">
        <Link href="/dashboard/subscription">
          <CreditCard className="h-3 w-3 mr-2" />
          Szczegóły
        </Link>
      </Button>
    </div>
  );
}
