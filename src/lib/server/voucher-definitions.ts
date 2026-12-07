import { NextResponse } from "next/server";
import { and, eq, type SQL } from "drizzle-orm";
import { MODULE_DISABLED_MESSAGE } from "@/lib/features";
import { requireSalonStaff, type SalonContext, type SalonRole } from "@/lib/salon-context";
import { services, voucherDefinitions } from "@/lib/schema";
import { getSalonModules } from "@/lib/server/modules";
import type { DbTx } from "@/lib/server/repository";
import type { VoucherKind, VoucherVatRate } from "@/lib/vouchers/constants";
import { voucherPriceFromGross, type VoucherPrice } from "@/lib/vouchers/money";

/**
 * Wspólne części API oferty bonów (`/api/vouchers/definitions`, PR bony 1a).
 *
 * Dostęp: tylko właściciel salonu z sesji (`roles: []`; recepcja i pracownik 403, bez sesji
 * 401, konto bez salonu 404); salon zawsze z sesji, nigdy z żądania. Moduł „Bony
 * podarunkowe” wyłączony → 403 `MODULE_DISABLED` (druga linia obok bramki strony).
 */

const OWNER_ONLY = { roles: [] } as const;

export const VOUCHER_MODULE_DISABLED_CODE = "MODULE_DISABLED";

export type VoucherOwnerGuard = { ctx: SalonContext; error?: never } | { ctx?: never; error: NextResponse };

export function requireVoucherOwner(): Promise<VoucherOwnerGuard> {
  return requireVoucherStaff(OWNER_ONLY.roles);
}

/**
 * Jak `requireVoucherOwner`, z dodatkowymi rolami poza właścicielem (lista zamówień i oznaczenie
 * wpłaty: także recepcja, jak przy zadatkach BLIK; PR bony 1b-ii).
 */
export async function requireVoucherStaff(roles: readonly SalonRole[]): Promise<VoucherOwnerGuard> {
  const guard = await requireSalonStaff({ roles });
  if (guard.error) return { error: guard.error };
  const modules = await getSalonModules(guard.ctx.salonId);
  if (!modules.giftVouchers) {
    return {
      error: NextResponse.json(
        { success: false, error: MODULE_DISABLED_MESSAGE, code: VOUCHER_MODULE_DISABLED_CODE },
        { status: 403 }
      ),
    };
  }
  return { ctx: guard.ctx };
}

/** Kolumny definicji zwracane do panelu (z nazwą usługi przy bonie na usługę). */
export const definitionColumns = {
  id: voucherDefinitions.id,
  kind: voucherDefinitions.kind,
  serviceId: voucherDefinitions.serviceId,
  serviceName: services.name,
  name: voucherDefinitions.name,
  grossAmountGr: voucherDefinitions.grossAmountGr,
  vatRate: voucherDefinitions.vatRate,
  validityMonths: voucherDefinitions.validityMonths,
  isActive: voucherDefinitions.isActive,
  createdAt: voucherDefinitions.createdAt,
  updatedAt: voucherDefinitions.updatedAt,
};

export interface DefinitionRow {
  id: string;
  kind: string;
  serviceId: string | null;
  serviceName: string | null;
  name: string;
  grossAmountGr: number;
  vatRate: string;
  validityMonths: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface VoucherDefinitionDto extends Omit<DefinitionRow, "kind" | "vatRate"> {
  kind: VoucherKind;
  vatRate: VoucherVatRate;
  /** Netto, VAT i brutto w groszach (brutto = cena wpisana przez salon, netto i VAT liczone). */
  price: VoucherPrice;
}

/** Wiersz z bazy jako odpowiedź API; rodzaj i stawkę pilnują CHECK-i tabeli. */
export function toDefinitionDto(row: DefinitionRow): VoucherDefinitionDto {
  const vatRate = row.vatRate as VoucherVatRate;
  return {
    ...row,
    kind: row.kind as VoucherKind,
    vatRate,
    price: voucherPriceFromGross(row.grossAmountGr, vatRate),
  };
}

/**
 * Definicje salonu z nazwą usługi (w transakcji forSalon; filtr jawny po salonie),
 * opcjonalnie zawężone warunkiem `extra` (np. po id).
 */
export function selectDefinitions(tx: DbTx, salonId: string, extra?: SQL) {
  return tx
    .select(definitionColumns)
    .from(voucherDefinitions)
    .leftJoin(services, eq(services.id, voucherDefinitions.serviceId))
    .where(and(eq(voucherDefinitions.salonId, salonId), extra));
}

/**
 * Czy usługa należy do salonu i jest aktywna (bon na usługę tylko na usługę z oferty).
 * W transakcji forSalon RLS i tak ukrywa usługi innych salonów; filtr po salonie jest jawny.
 */
export async function isActiveSalonService(tx: DbTx, salonId: string, serviceId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: services.id })
    .from(services)
    .where(and(eq(services.id, serviceId), eq(services.salonId, salonId), eq(services.isActive, true)))
    .limit(1);
  return Boolean(row);
}

export const SERVICE_NOT_AVAILABLE_BODY = {
  success: false,
  error: "Validation failed",
  details: { serviceId: "Wybierz aktywną usługę swojego salonu" },
} as const;