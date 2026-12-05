"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { WizardHoursScreen } from "@/components/onboarding/wizard-hours-screen";
import { WizardProgress } from "@/components/onboarding/wizard-progress";
import { WizardReadyScreen } from "@/components/onboarding/wizard-ready-screen";
import { WizardServicesScreen } from "@/components/onboarding/wizard-services-screen";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/auth-client";
import { readReadyMarker, writeReadyMarker } from "@/lib/onboarding/wizard-client";
import {
  HOURS_SCREEN_COPY,
  WIZARD_DEMO_MESSAGE,
  WIZARD_HEADER,
  WIZARD_GO_TO_PANEL,
  WIZARD_GO_TO_SUBSCRIPTION,
  WIZARD_LOADING,
} from "@/lib/onboarding/wizard-copy";
import { loadWizardStartFacts, wizardStartStep, type WizardShellStep } from "@/lib/onboarding/wizard-start-step";
import { useSuppressInstallPrompt } from "@/lib/pwa/install-prompt-visibility";

export type WizardStartView =
  | { kind: "steps"; salonId: string }
  | { kind: "demo" }
  | { kind: "readOnly"; message: string };

/**
 * Powłoka `/dashboard/start`. Kolumna maks. 480 px, bez paska bocznego
 * i dolnej nawigacji panelu (D3, `DashboardChrome`), bez dymka instalacji
 * aplikacji.
 *
 * - `steps`: ekran 2 („Godziny”) → 3 („Usługi”) → 4 („Gotowe”); „Wstecz”
 *   3 → 2 i 4 → 3. Kroki w stanie powłoki (jeden adres). Ekran startowy
 *   liczony z danych API przy wejściu (`wizardStartStep`): brak grafiku →
 *   2, brak usług → 3, reszta → 4; odświeżenie na „Gotowe” zostaje na
 *   „Gotowe” (znacznik `?krok=gotowe`). Błąd odczytu → ekran 2 (sam pokaże
 *   swój błąd wczytania);
 * - `demo`: komunikat salonu demonstracyjnego i link do panelu;
 * - `readOnly`: komunikat trybu tylko do odczytu, bez formularzy.
 */
export function WizardStartShell({ view }: { view: WizardStartView }) {
  if (view.kind !== "steps") {
    return (
      <div className="mx-auto w-full max-w-120 space-y-4 px-4 py-8">
        <p role="status" className="text-base">
          {view.kind === "demo" ? WIZARD_DEMO_MESSAGE : view.message}
        </p>
        <Button asChild size="lg" className="w-full">
          <Link href={view.kind === "demo" ? "/dashboard" : "/dashboard/subscription"}>
            {view.kind === "demo" ? WIZARD_GO_TO_PANEL : WIZARD_GO_TO_SUBSCRIPTION}
          </Link>
        </Button>
      </div>
    );
  }

  return <WizardSteps salonId={view.salonId} />;
}

function WizardSteps({ salonId }: { salonId: string }) {
  const { data: session, isPending } = useSession();
  const accountUserId = session?.user?.id ?? null;
  const [step, setStep] = useState<WizardShellStep | null>(null);
  // Salon ma grafik (z odczytu przy wejściu albo po zapisie ekranu 2).
  const [hasSchedule, setHasSchedule] = useState(false);
  // Po przejściu między ekranami fokus idzie na tytuł nowego ekranu (nie przy pierwszym wejściu).
  const [moved, setMoved] = useState(false);
  useSuppressInstallPrompt();

  useEffect(() => {
    // Ekran startowy liczony raz, przy wejściu (dalej kroki prowadzi powłoka).
    if (isPending || step !== null) return undefined;
    const controller = new AbortController();
    loadWizardStartFacts(accountUserId, controller.signal)
      .then((facts) => {
        setHasSchedule(facts.hasSchedule);
        setStep(wizardStartStep(facts, readReadyMarker()));
      })
      .catch(() => {
        if (!controller.signal.aborted) setStep(2);
      });
    return () => controller.abort();
  }, [isPending, accountUserId, step]);

  useEffect(() => {
    if (step !== null) writeReadyMarker(step === 4);
  }, [step]);

  const goTo = (next: WizardShellStep) => {
    setStep(next);
    setMoved(true);
    if (typeof window.scrollTo === "function") window.scrollTo(0, 0);
  };

  if (step === null) {
    return (
      <div className="mx-auto w-full max-w-120 space-y-4 px-4 py-8" aria-busy="true" data-testid="wizard-start-loading">
        <p className="sr-only" role="status">
          {WIZARD_LOADING}
        </p>
        <Skeleton className="h-6 w-1/2 rounded-md" />
        <Skeleton className="h-80 w-full rounded-lg" />
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-120 flex-col" data-testid="wizard-start">
      <header className="space-y-3 px-4 pt-4">
        {step === 2 ? (
          <Link
            href="/dashboard/settings/salon"
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {HOURS_SCREEN_COPY.changeSalonData}
          </Link>
        ) : (
          <Button type="button" variant="ghost" className="min-h-11 px-2" onClick={() => goTo(step === 4 ? 3 : 2)}>
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            {WIZARD_HEADER.back}
          </Button>
        )}
        <WizardProgress step={step} />
      </header>
      {step === 2 && (
        <WizardHoursScreen
          key="hours"
          salonId={salonId}
          focusHeading={moved}
          onSaved={() => {
            setHasSchedule(true);
            goTo(3);
          }}
          onSkipped={() => goTo(3)}
        />
      )}
      {step === 3 && (
        <WizardServicesScreen
          key="services"
          salonId={salonId}
          hoursMissing={!hasSchedule}
          focusHeading={moved}
          onSaved={() => goTo(4)}
          onSetHours={() => goTo(2)}
        />
      )}
      {step === 4 && (
        <WizardReadyScreen key="ready" hoursSkipped={!hasSchedule} focusHeading={moved} onSetHours={() => goTo(2)} />
      )}
    </div>
  );
}
