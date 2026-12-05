"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles";
import { FormRecoveryBanner } from "@/components/form-recovery-banner";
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
import { trialOfferText } from "@/lib/trial-offer";

interface StepAccountDetailsProps {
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
  onSubmit: (e: React.FormEvent) => void;
  onRestore: () => void;
  onDismissRecovery: () => void;
}

export function StepAccountDetails({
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
  onSubmit,
  onRestore,
  onDismissRecovery,
}: StepAccountDetailsProps) {
  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardHeader className="text-center">
        <h1 className={AUTH_TITLE_CLASS}>Utwórz konto</h1>
        <CardDescription>Wypełnij dane, aby rozpocząć</CardDescription>
        {/* Bez wyboru planu: okres próbny zakłada serwer, zawsze na tym samym planie. */}
        <p className="mt-2 text-sm text-muted-foreground" data-testid="registration-trial-note">
          {trialOfferText()}
        </p>
        {!isPlanPurchaseOpen() && (
          <p className="text-xs text-muted-foreground" data-testid="plan-purchase-closed-note">
            {PURCHASE_CLOSED_NO_CHARGE_TEXT}
          </p>
        )}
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
