"use client";

import Link from "next/link";
import { ArrowLeft, Sparkles } from "lucide-react";
import { RoleGate } from "@/components/dashboard/role-gate";
import { Button } from "@/components/ui/button";
import { AiVisitSummarySection } from "./_components/ai-visit-summary-section";

/** Ustawienia funkcji AI salonu — tylko właściciel (opcje to polecenia administratora danych). */
export default function AiSettingsPage() {
  return (
    <RoleGate allow={["owner"]}>
      <AiSettingsPageInner />
    </RoleGate>
  );
}

function AiSettingsPageInner() {
  return (
    <div className="container mx-auto p-6 max-w-4xl">
      <div className="flex items-center gap-4 mb-8">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/dashboard/settings" aria-label="Powrót do ustawień">
            <ArrowLeft className="w-5 h-5" />
          </Link>
        </Button>
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Sparkles className="w-8 h-8 text-primary" aria-hidden="true" />
            Funkcje AI
          </h1>
          <p className="text-muted-foreground mt-1">
            Funkcje AI, które salon włącza sam, i dane, które do nich trafiają
          </p>
        </div>
      </div>

      <AiVisitSummarySection />
    </div>
  );
}
