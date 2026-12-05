"use client";

import { useState } from "react";
import { Users } from "lucide-react";
import { useClientImportEnabled } from "@/components/dashboard/client-import-flag-provider";
import { RoleGate } from "@/components/dashboard/role-gate";
import { PageShell } from "@/components/layout/page-shell";
import { MODULE_DISABLED_MESSAGE } from "@/lib/features";
import { INVITE_HEADING_PAGE } from "@/lib/client-import/invite-texts";
import { ClientImportFlow } from "./_components/ClientImportFlow";
import { ImportHistory } from "./_components/ImportHistory";
import { ImportInviteKit } from "./_components/ImportInviteKit";
import { useImportDpaStatus } from "./_hooks/use-import-dpa-status";

/**
 * Import listy klientek („Przenieś klientki”). Tylko właścicielka (spec
 * sekcja 3): recepcja i pracownik dostają kartę braku uprawnień, a trasy
 * importu odpowiadają im 403 niezależnie od interfejsu. Za flagą
 * `isClientImportEnabled()` (moduł serwerowy) — wartość podaje layout panelu
 * przez `ClientImportFlagProvider`; domyślnie wyłączona.
 */
export default function ClientImportPage() {
  const enabled = useClientImportEnabled();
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
        {enabled ? (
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

/**
 * Przepływ importu i „Historia importów” (spec sekcja 13). Historia jest
 * widoczna także bez umowy powierzenia i w trybie tylko do odczytu, bo
 * cofnięcie tylko usuwa karty. Po zapisie albo cofnięciu odświeżają się historia
 * i klucze kartoteki (`refresh`: stare klucze zostają do odpowiedzi).
 *
 * Pod historią zwinięta sekcja „Zaproszenia i wizytówka”, żeby teksty zaproszeń
 * nie znikały po wyjściu z wyniku. Ukryta tylko wtedy, gdy krok 6 sam pokazuje
 * zaproszenia — na ekranie jest najwyżej jeden kod QR.
 */
function ClientImportScreen() {
  const { status, keys, retry, refresh } = useImportDpaStatus();
  const [historyKey, setHistoryKey] = useState(0);
  const [inviteShownInFlow, setInviteShownInFlow] = useState(false);
  return (
    <div className="flex flex-col gap-8">
      <ClientImportFlow
        dpaStatus={status}
        existingKeys={keys}
        onRetryDpa={retry}
        onInviteShownChange={setInviteShownInFlow}
        onImportChanged={() => {
          setHistoryKey((n) => n + 1);
          // Świeże klucze kartoteki do następnego podglądu (dodane albo cofnięte karty).
          refresh();
        }}
      />
      <ImportHistory refreshKey={historyKey} onReverted={refresh} />
      {!inviteShownInFlow && <InviteLaterSection />}
    </div>
  );
}

/** Zwinięta sekcja zaproszeń; sekcja montuje się (i pyta o salon) dopiero po rozwinięciu. */
function InviteLaterSection() {
  const [open, setOpen] = useState(false);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      data-testid="import-invite-later"
    >
      <summary className="min-h-11 cursor-pointer py-2 text-lg font-semibold">
        {INVITE_HEADING_PAGE}
      </summary>
      {open && (
        <div className="mt-4">
          <ImportInviteKit variant="page" />
        </div>
      )}
    </details>
  );
}
