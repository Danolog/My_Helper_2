"use client";

import { Sparkles } from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { RoleGate } from "@/components/dashboard/role-gate";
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
      <BackLink {...BACK_TARGETS.settings} className="mb-2" />
      <div className="flex items-center gap-4 mb-8">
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
