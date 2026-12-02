"use client";

import {
  Crown,
  Zap,
  ArrowRight,
} from "lucide-react";
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles";
import {
  PlanPriceFootnote,
  PlanPriceHeadline,
} from "@/components/subscription/plan-price-headline";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { sendVerificationEmail } from "@/lib/auth-client";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT, isPlanPurchaseOpen } from "@/lib/features";
import type { Plan } from "../_hooks/use-registration";

interface StepConfirmationProps {
  email: string;
  selectedPlan: string | null;
  selectedPlanData: Plan | undefined;
  /** Konto powstało, ale salon nie (np. brak akceptacji dokumentów); pusty = brak błędu. */
  salonSetupError?: string;
  onNavigateToDashboard: () => void;
  onSetError: (error: string) => void;
}

export function StepConfirmation({
  email,
  selectedPlan,
  selectedPlanData,
  salonSetupError = "",
  onNavigateToDashboard,
  onSetError,
}: StepConfirmationProps) {
  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardHeader className="text-center">
        <h1 className={AUTH_TITLE_CLASS}>Konto utworzone!</h1>
        <CardDescription>Jeszcze jeden krok...</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border border-success/30 bg-success/10 p-4 text-center">
          <h3 className="font-semibold text-success mb-2">
            Konto zostało utworzone pomyślnie!
          </h3>
          <p className="text-sm text-foreground">
            Wysłaliśmy email weryfikacyjny na adres{" "}
            <strong>{email}</strong>. Kliknij link w wiadomości, aby
            aktywować konto.
          </p>
        </div>

        {salonSetupError && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-sm text-destructive"
          >
            {salonSetupError}
          </div>
        )}

        {selectedPlanData && (
          <div className="rounded-lg border border-border p-4 text-center">
            <p className="text-sm text-muted-foreground mb-1">
              Wybrany plan
            </p>
            <div className="flex items-center justify-center gap-2">
              {selectedPlan === "pro" ? (
                <Crown className="h-5 w-5 text-primary" />
              ) : (
                <Zap className="h-5 w-5 text-info" />
              )}
              <span className="font-semibold text-lg">
                {selectedPlanData.name}
              </span>
              <span className="text-muted-foreground">
                - <PlanPriceHeadline price={selectedPlanData.priceMonthly} />
              </span>
            </div>
            <PlanPriceFootnote className="mt-2" />
            {!isPlanPurchaseOpen() && (
              <p className="mt-1 text-xs text-muted-foreground" data-testid="plan-purchase-closed-note">
                {PURCHASE_CLOSED_NO_CHARGE_TEXT}
              </p>
            )}
          </div>
        )}

        <Button
          className="w-full"
          onClick={onNavigateToDashboard}
        >
          Przejdź do aplikacji
          <ArrowRight className="h-4 w-4 ml-2" />
        </Button>

        <div className="text-center text-sm text-muted-foreground">
          Email nie dotarł?{" "}
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={async () => {
              try {
                await sendVerificationEmail({
                  email,
                  callbackURL: "/dashboard",
                });
                onSetError("");
              } catch {
                onSetError("Nie udało się ponownie wysłać emaila");
              }
            }}
          >
            Wyślij ponownie
          </button>
        </div>
      </CardContent>
    </Card>
  );
}
