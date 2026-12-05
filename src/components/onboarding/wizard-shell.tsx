"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { WizardHoursScreen } from "@/components/onboarding/wizard-hours-screen";
import { WizardProgress } from "@/components/onboarding/wizard-progress";
import { WizardReadyScreen } from "@/components/onboarding/wizard-ready-screen";
import { Button } from "@/components/ui/button";
import {
  HOURS_SCREEN_COPY,
  WIZARD_DEMO_MESSAGE,
  WIZARD_HEADER,
  WIZARD_GO_TO_PANEL,
  WIZARD_GO_TO_SUBSCRIPTION,
  type WizardStep,
} from "@/lib/onboarding/wizard-copy";
import { useSuppressInstallPrompt } from "@/lib/pwa/install-prompt-visibility";

export type WizardStartView =
  | { kind: "steps"; salonId: string }
  | { kind: "demo" }
  | { kind: "readOnly"; message: string };

/** Ekrany kreatora w tej powłoce. Ekran 3 („Usługi”) dochodzi w PR-2. */
type ShellStep = Extract<WizardStep, 2 | 4>;

/**
 * Powłoka `/dashboard/start`. Kolumna maks. 480 px, bez paska bocznego
 * i dolnej nawigacji panelu (D3, `DashboardChrome`), bez dymka instalacji
 * aplikacji (K-PWA).
 *
 * - `steps`: ekran 2 („Godziny”), po zapisie albo „Ustawię później” ekran 4
 *   („Gotowe”). Do czasu ekranu 3 (PR-2) ekran 2 prowadzi wprost do 4,
 *   a „Wstecz” na ekranie 4 wraca do 2. Kroki w stanie powłoki (jeden adres);
 *   po odświeżeniu kreator zaczyna od ekranu 2 z zapisanym grafikiem;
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
  const [step, setStep] = useState<ShellStep>(2);
  const [hoursSkipped, setHoursSkipped] = useState(false);
  // Po przejściu między ekranami fokus idzie na tytuł nowego ekranu (nie przy pierwszym wejściu).
  const [moved, setMoved] = useState(false);
  useSuppressInstallPrompt();

  const goTo = (next: ShellStep) => {
    setStep(next);
    setMoved(true);
    if (typeof window.scrollTo === "function") window.scrollTo(0, 0);
  };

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
          <Button type="button" variant="ghost" className="min-h-11 px-2" onClick={() => goTo(2)}>
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            {WIZARD_HEADER.back}
          </Button>
        )}
        <WizardProgress step={step} />
      </header>
      {step === 2 ? (
        <WizardHoursScreen
          key="hours"
          salonId={salonId}
          focusHeading={moved}
          onSaved={() => {
            setHoursSkipped(false);
            goTo(4);
          }}
          onSkipped={() => {
            setHoursSkipped(true);
            goTo(4);
          }}
        />
      ) : (
        <WizardReadyScreen key="ready" hoursSkipped={hoursSkipped} focusHeading={moved} onSetHours={() => goTo(2)} />
      )}
    </div>
  );
}
