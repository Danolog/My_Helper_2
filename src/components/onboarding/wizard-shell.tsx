"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import {
  HOURS_SCREEN_COPY,
  WIZARD_DEMO_MESSAGE,
  WIZARD_GO_TO_PANEL,
  WIZARD_GO_TO_SUBSCRIPTION,
  WIZARD_STEP_COUNT,
  wizardProgressLabel,
  type WizardStep,
} from "@/lib/onboarding/wizard-copy";
import { cn } from "@/lib/utils";

/**
 * Pasek postępu kreatora (P1, Z4): „Krok X z 3”, ekran 4 — pełny pasek
 * z „Gotowe — wszystkie kroki za Tobą”. `role="progressbar"` z tekstem.
 */
export function WizardProgress({ step, className }: { step: WizardStep; className?: string }) {
  const done = Math.min(step, WIZARD_STEP_COUNT);
  const label = wizardProgressLabel(step);
  return (
    <div className={cn("space-y-1.5", className)}>
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={WIZARD_STEP_COUNT}
        aria-valuenow={done}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary"
          // Szerokość zależy od kroku (wartość dynamiczna — jedyny styl w linii).
          style={{ width: `${(step === 4 ? WIZARD_STEP_COUNT : step) * (100 / WIZARD_STEP_COUNT)}%` }}
        />
      </div>
    </div>
  );
}

export type WizardStartView =
  | { kind: "steps"; step: Exclude<WizardStep, 1> }
  | { kind: "demo" }
  | { kind: "readOnly"; message: string };

/**
 * Powłoka `/dashboard/start` (PR-1a: szkielet). Kolumna maks. 480 px, bez
 * paska bocznego i dolnej nawigacji panelu (D3, `DashboardChrome`).
 *
 * - `steps`: pasek postępu i szkielet kroku (treść ekranów 2–4 w PR-1b
 *   i PR-2) oraz wyjście „Przejdę do panelu” (ciasteczko `mh_wizard_skip`,
 *   bez niego „Dziś” odesłałby tu z powrotem);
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

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-120 flex-col" data-testid="wizard-start">
      <header className="space-y-3 px-4 pt-4">
        {view.step === 2 && (
          <Link
            href="/dashboard/settings/salon"
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {HOURS_SCREEN_COPY.changeSalonData}
          </Link>
        )}
        <WizardProgress step={view.step} />
      </header>
      <div className="flex-1 space-y-4 px-4 py-6" aria-busy="true">
        {view.step === 2 && <h1 className="text-2xl font-semibold">{HOURS_SCREEN_COPY.title}</h1>}
        {/* Szkielet kroku (makieta: „Ładowanie kroku”); treść w PR-1b. */}
        <Skeleton className="h-12 w-full rounded-lg" />
        <Skeleton className="h-56 w-full rounded-lg" />
      </div>
      <div className="sticky bottom-0 border-t bg-background px-4 py-3">
        <Button type="button" variant="ghost" size="lg" className="w-full" onClick={() => exitWizardToPanel()}>
          {HOURS_SCREEN_COPY.exitToPanel}
        </Button>
      </div>
    </div>
  );
}
