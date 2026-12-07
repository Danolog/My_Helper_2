"use client";

import { Gift } from "lucide-react";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { RoleGate } from "@/components/dashboard/role-gate";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { VoucherRedeemPanel } from "@/components/vouchers/voucher-redeem-panel";
import { VoucherSellPanel } from "@/components/vouchers/voucher-sell-panel";
import { VOUCHER_PANEL_ROLES } from "@/lib/vouchers/panel-roles";

/**
 * Bony → realizacja i sprzedaż w salonie.
 * Realizacja (sprawdzenie kodu i odjęcie kwoty przy wizycie): właściciel i recepcja
 * (`VOUCHER_PANEL_ROLES.redeem`, mapa tras `ROUTE_ROLE_MAP`), moduł „Bony podarunkowe” włączony.
 * Sprzedaż przy ladzie (POST /api/vouchers/sell): tylko właściciel i role z
 * `VOUCHER_PANEL_ROLES.sellInSalon` (to samo sprawdza trasa); inne role nie widzą tej sekcji.
 * Anulowanie i przedłużenie zostają w Ustawieniach → Bony podarunkowe (tylko właściciel).
 */
export default function VoucherRedeemPage() {
  const role = useSalonRole();
  const canSell = role === "owner" || (VOUCHER_PANEL_ROLES.sellInSalon as readonly string[]).includes(role);

  return (
    <RoleGate allow={["owner", "receptionist"]}>
      <ModuleGate module="giftVouchers">
        <div className="container mx-auto max-w-2xl space-y-6 p-6">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <Gift className="h-6 w-6 text-primary" aria-hidden="true" />
              Bony
            </h1>
            <p className="text-muted-foreground">
              {canSell
                ? "Realizacja bonu przy wizycie i sprzedaż bonu w salonie."
                : "Realizacja bonu przy wizycie: sprawdź saldo i ważność bonu i odejmij kwotę wizyty."}
            </p>
          </div>
          <VoucherRedeemPanel />
          {canSell ? (
            <section aria-labelledby="voucher-sell-heading" className="space-y-4 border-t pt-6">
              <h2 id="voucher-sell-heading" className="text-xl font-semibold">
                Sprzedaż bonu w salonie
              </h2>
              <VoucherSellPanel />
            </section>
          ) : null}
        </div>
      </ModuleGate>
    </RoleGate>
  );
}
