"use client";

import { Gift } from "lucide-react";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { RoleGate } from "@/components/dashboard/role-gate";
import { VoucherRedeemPanel } from "@/components/vouchers/voucher-redeem-panel";

/**
 * Bony → realizacja (PR bony, część 2): sprawdzenie kodu i odjęcie kwoty od salda przy wizycie.
 * Właściciel i recepcja (realizacja to obsługa wizyty; `VOUCHER_PANEL_ROLES.redeem`, mapa tras
 * `ROUTE_ROLE_MAP`), moduł „Bony podarunkowe” włączony. Sprzedaż, anulowanie i przedłużenie
 * zostają w Ustawieniach → Bony podarunkowe (tylko właściciel).
 */
export default function VoucherRedeemPage() {
  return (
    <RoleGate allow={["owner", "receptionist"]}>
      <ModuleGate module="giftVouchers">
        <div className="container mx-auto max-w-2xl space-y-6 p-6">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <Gift className="h-6 w-6 text-primary" aria-hidden="true" />
              Realizacja bonu
            </h1>
            <p className="text-muted-foreground">
              Sprawdź saldo i ważność bonu podarunkowego i odejmij kwotę wizyty.
            </p>
          </div>
          <VoucherRedeemPanel />
        </div>
      </ModuleGate>
    </RoleGate>
  );
}
