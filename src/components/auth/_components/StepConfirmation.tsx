"use client";

import { ArrowRight } from "lucide-react";
import { AUTH_CARD_CLASS, AUTH_TITLE_CLASS } from "@/components/auth/auth-styles";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { sendVerificationEmail } from "@/lib/auth-client";
import { registrationCallbackPath } from "../_hooks/use-registration";

interface StepConfirmationProps {
  email: string;
  onNavigateToDashboard: () => void;
  onSetError: (error: string) => void;
}

export function StepConfirmation({
  email,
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
                  // Ten sam adres co przy rejestracji (z parametrami źródła).
                  callbackURL: registrationCallbackPath(),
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
