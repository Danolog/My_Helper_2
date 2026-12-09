"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
  const { status, keys, dpaOutdated, retry, refresh } = useImportDpaStatus();
  const [historyKey, setHistoryKey] = useState(0);
  const [inviteShownInFlow, setInviteShownInFlow] = useState(false);
  return (
    <div className="flex flex-col gap-8">
      <ClientImportFlow
        dpaStatus={status}
        dpaOutdated={dpaOutdated}
        existingKeys={keys}
        onRetryDpa={retry}
        onDpaAccepted={refresh}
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

/** Kotwica sekcji zaproszeń — krok „Zaproś klientki” w kafelku „Przeprowadzka” na „Dziś”. */
const INVITE_LATER_ANCHOR = "zaproszenia";

function subscribeHashChange(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
const readInviteAnchor = () => window.location.hash === `#${INVITE_LATER_ANCHOR}`;
const readInviteAnchorOnServer = () => false;

/**
 * Zwinięta sekcja zaproszeń; sekcja montuje się (i pyta o salon) dopiero po
 * rozwinięciu. Wejście z kotwicą `#zaproszenia` otwiera ją od razu. Nagłówek
 * h2 w `<summary>`: bloki zaproszeń (h3) należą do tej sekcji, a nie do
 * „Historii importów”.
 */
function InviteLaterSection() {
  // Kotwica w adresie (serwer jej nie zna: false do hydratacji) otwiera sekcję;
  // potem decyduje właścicielka (rozwinięcie albo zwinięcie).
  const fromAnchor = useSyncExternalStore(subscribeHashChange, readInviteAnchor, readInviteAnchorOnServer);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? fromAnchor;
  const detailsRef = useRef<HTMLDetailsElement>(null);

  // Treść strony powstaje po stronie klienta, więc przeglądarka mogła nie
  // znaleźć sekcji w chwili nawigacji — przewijamy, gdy sekcja już jest.
  useEffect(() => {
    if (fromAnchor) detailsRef.current?.scrollIntoView?.({ block: "start" });
  }, [fromAnchor]);

  return (
    <details
      ref={detailsRef}
      id={INVITE_LATER_ANCHOR}
      open={open}
      onToggle={(e) => setToggled(e.currentTarget.open)}
      className="scroll-mt-4"
      data-testid="import-invite-later"
    >
      <summary className="min-h-11 cursor-pointer py-2">
        <h2 className="inline text-lg font-semibold">{INVITE_HEADING_PAGE}</h2>
      </summary>
      {open && (
        <div className="mt-4">
          <ImportInviteKit variant="page" />
        </div>
      )}
    </details>
  );
}
