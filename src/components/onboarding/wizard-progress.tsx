"use client";

import { WIZARD_STEP_COUNT, wizardProgressLabel, type WizardStep } from "@/lib/onboarding/wizard-copy";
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
