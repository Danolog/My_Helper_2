"use client";

import { ClipboardList } from "lucide-react";
import { BackLink } from "@/components/dashboard/back-link";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { RoleGate } from "@/components/dashboard/role-gate";
import { VoucherRegistryPanel } from "@/components/vouchers/voucher-registry-panel";

/**
 * Ustawienia → Bony podarunkowe → Rejestr bonów (PR bony 2b): wszystkie bony salonu z filtrem,
 * eksportem i szczegółami. Tylko właścicielka: rejestr ma dane kupujących (Ryan, #744). Strona jest
 * pod /dashboard/settings, a nie pod /dashboard/vouchers, bo prefiks /dashboard/vouchers daje
 * dostęp recepcji (`ROUTE_ROLE_MAP`; Ethan i Leo, #744); ścieżka bez wpisu w mapie = tylko właściciel.
 */
export default function VoucherRegistryPage() {
  return (
    <RoleGate allow={["owner"]}>
      <ModuleGate module="giftVouchers">
        <div className="container mx-auto max-w-3xl space-y-6 p-6">
          <div>
            <BackLink href="/dashboard/settings/vouchers" label="Wróć do bonów podarunkowych" className="mb-2" />
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <ClipboardList className="h-6 w-6 text-primary" aria-hidden="true" />
              Rejestr bonów
            </h1>
            <p className="text-muted-foreground">
              Wszystkie bony salonu ze stanem, saldem i historią. Eksport służy też do rozliczeń z księgową.
            </p>
          </div>
          <VoucherRegistryPanel />
        </div>
      </ModuleGate>
    </RoleGate>
  );
}
