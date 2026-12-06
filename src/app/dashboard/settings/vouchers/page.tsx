"use client";

import { Gift } from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { RoleGate } from "@/components/dashboard/role-gate";
import { VoucherDefinitionsManager } from "@/components/vouchers/voucher-definitions-manager";

/**
 * Ustawienia → Bony podarunkowe: oferta bonów salonu (tylko właściciel, moduł
 * „Bony podarunkowe” włączony). Sprzedaż bonów dochodzi w części 1b.
 */
export default function VoucherSettingsPage() {
  return (
    <RoleGate allow={["owner"]}>
      <ModuleGate module="giftVouchers">
        <div className="container mx-auto max-w-3xl p-6">
          <BackLink {...BACK_TARGETS.settings} className="mb-2" />
          <div className="mb-6">
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <Gift className="h-6 w-6 text-primary" aria-hidden="true" />
              Bony podarunkowe
            </h1>
            <p className="text-muted-foreground">
              Bony, które sprzedaje Twój salon. Ceny podajesz netto ze stawką VAT.
            </p>
          </div>
          <VoucherDefinitionsManager />
        </div>
      </ModuleGate>
    </RoleGate>
  );
}
