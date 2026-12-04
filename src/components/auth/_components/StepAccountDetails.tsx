"use client";

import Link from "next/link";
import {
  Check,
  Crown,
  Zap,
  ArrowLeft,
  Loader2,
} from "lucide-react";
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles";
import { FormRecoveryBanner } from "@/components/form-recovery-banner";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PURCHASE_CLOSED_NO_CHARGE_TEXT, isPlanPurchaseOpen } from "@/lib/features";
import type { LegalAcceptanceForm } from "@/lib/legal/documents";
import type { Plan } from "../_hooks/use-registration";

interface StepAccountDetailsProps {
  selectedPlan: string | null;
  selectedPlanData: Plan | undefined;
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
  error: string;
  fieldErrors: Record<string, string>;
  isPending: boolean;
  wasRecovered: boolean;
  /**
   * Dokumenty akceptowane przy zakładaniu salonu; `null` przed publikacją
   * dokumentów (bez informacji). Tu tylko informacja, bez pól akceptacji.
   */
  legalForm: LegalAcceptanceForm | null;
  onNameChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onConfirmPasswordChange: (value: string) => void;
  onClearFieldError: (field: string) => void;
  onBack: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onRestore: () => void;
  onDismissRecovery: () => void;
}

export function StepAccountDetails({
  selectedPlan,
  selectedPlanData,
  name,
  email,
  password,
  confirmPassword,
  error,
  fieldErrors,
  isPending,
  wasRecovered,
  legalForm,
  onNameChange,
  onEmailChange,
  onPasswordChange,
  onConfirmPasswordChange,
  onClearFieldError,
  onBack,
  onSubmit,
  onRestore,
  onDismissRecovery,
}: StepAccountDetailsProps) {
  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardHeader className="text-center">
        {/* Step indicator */}
        <div className="flex items-center justify-center gap-3 mb-4">
          <div className="flex items-center gap-2">
            <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary text-primary-foreground font-semibold text-sm">
              <Check className="h-4 w-4" />
            </div>
            <span className="text-sm text-muted-foreground">Plan</span>
          </div>
          <div className="w-8 h-px bg-primary" />
          <div className="flex items-center gap-2">
            <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary text-primary-foreground font-semibold text-sm">
              2
            </div>
            <span className="text-sm font-medium">Dane konta</span>
          </div>
        </div>

        {/* Selected plan summary */}
        {selectedPlanData && (
          <button
            type="button"
            onClick={onBack}
            className="flex items-center justify-center gap-2 mx-auto mb-2 px-3 py-1.5 rounded-full border border-border bg-muted/50 hover:bg-muted transition-colors"
          >
            {selectedPlan === "pro" ? (
              <Crown className="h-4 w-4 text-primary" />
            ) : (
              <Zap className="h-4 w-4 text-info" />
            )}
            <span className="text-sm font-medium">
              Plan {selectedPlanData.name}
            </span>
            <PlanPriceHeadline
              price={selectedPlanData.priceMonthly}
              className="text-xs text-muted-foreground"
            />
          </button>
        )}
        {selectedPlanData && <PlanPriceFootnote className="mb-2" />}
        {/* Wejście z ?plan= (cennik, strona główna) pomija wybór planu, więc zdanie
            o braku opłat musi stać też tutaj, przy cenie. */}
        {selectedPlanData && !isPlanPurchaseOpen() && (
          <p className="mb-2 text-xs text-muted-foreground" data-testid="plan-purchase-closed-note">
            {PURCHASE_CLOSED_NO_CHARGE_TEXT}
          </p>
        )}

        <h1 className={AUTH_TITLE_CLASS}>Utwórz konto</h1>
        <CardDescription>Wypełnij dane, aby rozpocząć</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center">
        {wasRecovered && (
          <div className="w-full max-w-sm">
            <FormRecoveryBanner
              onRestore={onRestore}
              onDismiss={onDismissRecovery}
            />
          </div>
        )}
        <form onSubmit={onSubmit} noValidate className="space-y-4 w-full max-w-sm">
          <div className="space-y-2">
            <Label htmlFor="name">Imię i nazwisko</Label>
            <Input
              id="name"
              type="text"
              placeholder="Jan Kowalski"
              value={name}
              onChange={(e) => {
                onNameChange(e.target.value);
                onClearFieldError("name");
              }}
              required
              aria-invalid={!!fieldErrors.name}
              disabled={isPending}
            />
            {fieldErrors.name && (
              <p className="text-sm text-destructive">{fieldErrors.name}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              placeholder="jan@example.com"
              value={email}
              onChange={(e) => {
                onEmailChange(e.target.value);
                onClearFieldError("email");
              }}
              required
              aria-invalid={!!fieldErrors.email}
              disabled={isPending}
            />
            {fieldErrors.email && (
              <p className="text-sm text-destructive">{fieldErrors.email}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Hasło</Label>
            <Input
              id="password"
              type="password"
              placeholder="Minimum 8 znaków"
              value={password}
              onChange={(e) => {
                onPasswordChange(e.target.value);
                onClearFieldError("password");
              }}
              required
              aria-invalid={!!fieldErrors.password}
              disabled={isPending}
            />
            {fieldErrors.password && (
              <p className="text-sm text-destructive">{fieldErrors.password}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirmPassword">Powtórz hasło</Label>
            <Input
              id="confirmPassword"
              type="password"
              placeholder="Powtórz hasło"
              value={confirmPassword}
              onChange={(e) => {
                onConfirmPasswordChange(e.target.value);
                onClearFieldError("confirmPassword");
              }}
              required
              aria-invalid={!!fieldErrors.confirmPassword}
              disabled={isPending}
            />
            {fieldErrors.confirmPassword && (
              <p className="text-sm text-destructive">{fieldErrors.confirmPassword}</p>
            )}
          </div>
          {/* Umowę o konto zawieramy przez działanie (regulamin pkt 6.1), wzorem
              przycisku Google: bez pola wyboru. Umowę z salonem i DPA akceptuje
              się przy zakładaniu salonu (pkt 6.3): tam są pola i zapis. */}
          {legalForm && (
            <p className="text-sm text-muted-foreground" data-testid="registration-legal-info">
              Zakładając konto, akceptujesz{" "}
              <Link
                href={legalForm.terms.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline-offset-2 hover:underline"
              >
                Regulamin
              </Link>
              .{" "}
              <Link
                href={legalForm.dpa.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline-offset-2 hover:underline"
              >
                Umowę powierzenia przetwarzania danych
              </Link>{" "}
              zaakceptujesz przy zakładaniu salonu.
            </p>
          )}
          {error && (
            <p className="text-sm text-destructive">{error}</p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onBack}
              disabled={isPending}
            >
              <ArrowLeft className="h-4 w-4 mr-1" />
              Wstecz
            </Button>
            <Button
              type="submit"
              className="flex-1"
              disabled={isPending}
            >
              {isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Tworzenie konta...
                </>
              ) : (
                "Utwórz konto"
              )}
            </Button>
          </div>
          <div className="text-center text-sm text-muted-foreground">
            Masz już konto?{" "}
            <Link href="/login" className="text-primary hover:underline">
              Zaloguj się
            </Link>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
