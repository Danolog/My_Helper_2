"use client";

import Link from "next/link";
import { ClipboardList, Gift } from "lucide-react";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { ModuleGate } from "@/components/dashboard/module-gate";
import { RoleGate } from "@/components/dashboard/role-gate";
import { VoucherBlikSettings } from "@/components/vouchers/voucher-blik-settings";
import { VoucherDefinitionsManager } from "@/components/vouchers/voucher-definitions-manager";
import { VoucherOrdersPanel } from "@/components/vouchers/voucher-orders-panel";

/**
 * Ustawienia → Bony podarunkowe (tylko właściciel, moduł „Bony podarunkowe” włączony): sprzedane
 * bony i zamówienia czekające na wpłatę, oferta bonów i numer BLIK do sprzedaży online.
 * Wszystkie działania na bonach ma tylko właściciel, także w API (`VOUCHER_PANEL_ROLES`).
 */
export default function VoucherSettingsPage() {
  return (
    <RoleGate allow={["owner"]}>
      <ModuleGate module="giftVouchers">
        <div className="container mx-auto max-w-3xl space-y-10 p-6">
          <div>
            <BackLink {...BACK_TARGETS.settings} className="mb-2" />
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <Gift className="h-6 w-6 text-primary" aria-hidden="true" />
              Bony podarunkowe
            </h1>
            <p className="text-muted-foreground">
              Bony, które sprzedaje Twój salon. Ceny podajesz brutto, czyli tyle, ile płaci klientka, ze stawką VAT.
            </p>
            <Link
              href="/dashboard/settings/vouchers/registry"
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              <ClipboardList className="h-4 w-4" aria-hidden="true" />
              Rejestr bonów: filtr, eksport i historia
            </Link>
          </div>
          <VoucherOrdersPanel />
          <VoucherDefinitionsManager />
          <VoucherBlikSettings />
        </div>
      </ModuleGate>
    </RoleGate>
  );
}
