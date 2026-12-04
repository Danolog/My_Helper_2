"use client";

import { Users } from "lucide-react";
import { RoleGate } from "@/components/dashboard/role-gate";
import { PageShell } from "@/components/layout/page-shell";
import { isClientImportEnabled, MODULE_DISABLED_MESSAGE } from "@/lib/features";
import { ClientImportFlow } from "./_components/ClientImportFlow";
import { useImportDpaStatus } from "./_hooks/use-import-dpa-status";

/**
 * Import listy klientek („Przenieś klientki”). Tylko właścicielka (spec
 * sekcja 3): recepcja i pracownik dostają kartę braku uprawnień, a trasy
 * importu odpowiadają im 403 niezależnie od interfejsu. Za flagą
 * `isClientImportEnabled()` — domyślnie wyłączona.
 */
export default function ClientImportPage() {
  return (
    <RoleGate allow={["owner"]}>
      <PageShell
        title="Przenieś klientki"
        description="Dodaj stałe klientki z pliku, kontaktów albo listy"
        icon={Users}
        width="narrow"
        backHref="/dashboard/clients"
        backLabel="Klienci"
      >
        {isClientImportEnabled() ? (
          <ClientImportScreen />
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="client-import-disabled">
            {MODULE_DISABLED_MESSAGE}
          </p>
        )}
      </PageShell>
    </RoleGate>
  );
}

function ClientImportScreen() {
  const { status, retry } = useImportDpaStatus();
  return <ClientImportFlow dpaStatus={status} onRetryDpa={retry} />;
}
