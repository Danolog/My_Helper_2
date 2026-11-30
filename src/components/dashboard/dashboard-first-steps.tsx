"use client";

import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { FirstStepsProgress } from "@/lib/dashboard-first-steps";
import { cn } from "@/lib/utils";

interface DashboardFirstStepsProps {
  progress: FirstStepsProgress;
}

/**
 * „Pierwsze kroki” nowego salonu (makieta A, `?stan=nowy`): pasek postępu
 * „N z M” i lista kroków. Zrobione kroki są przekreślone, przycisk ma tylko
 * pierwszy niezrobiony — jedna oczywista następna czynność zamiast czterech.
 */
export function DashboardFirstSteps({ progress }: DashboardFirstStepsProps) {
  const { steps, doneCount, totalCount } = progress;
  const nextStepId = steps.find((step) => !step.done)?.id ?? null;
  const percent = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  return (
    <Card className="mb-6" data-testid="first-steps">
      <CardHeader className="pb-2">
        <CardTitle id="first-steps-title" className="text-lg">
          Pierwsze kroki do rezerwacji online
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div
          role="progressbar"
          aria-labelledby="first-steps-title"
          aria-valuemin={0}
          aria-valuemax={totalCount}
          aria-valuenow={doneCount}
          aria-valuetext={`${doneCount} z ${totalCount}`}
          className="h-2 overflow-hidden rounded-full bg-accent"
        >
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground" data-testid="first-steps-progress">
          {doneCount} z {totalCount}
        </p>

        <ol className="mt-3">
          {steps.map((step, index) => (
            <li
              key={step.id}
              data-step={step.id}
              data-done={step.done ? "true" : "false"}
              className="grid grid-cols-[28px_1fr] gap-3 border-t py-3"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid h-7 w-7 place-items-center rounded-full border-2 text-xs font-bold",
                  step.done ? "border-foreground bg-foreground text-background" : "border-border",
                )}
              >
                {step.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <div className="min-w-0">
                <p className={cn("font-semibold", step.done && "text-muted-foreground line-through")}>
                  {step.title}
                  {step.done && <span className="sr-only"> — zrobione</span>}
                </p>
                <p className="text-sm text-muted-foreground">{step.description}</p>
                {step.id === nextStepId ? (
                  <Button asChild size="sm" className="mt-2">
                    <Link href={step.href}>
                      {step.actionLabel}
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </Button>
                ) : (
                  !step.done && (
                    <Link
                      href={step.href}
                      className="mt-1 inline-block text-sm font-medium text-accent-foreground underline-offset-4 hover:underline"
                    >
                      {step.actionLabel}
                    </Link>
                  )
                )}
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
