/**
 * Rejestr bonów w panelu właścicielki (PR bony 2b): stany rejestru, filtr i podpis bonu bez kodu.
 * Plik bez zależności serwerowych: czyta go też panel.
 *
 * Stan rejestru różni się od stanu w bazie (`vouchers.status`) w dwóch miejscach:
 * - bon aktywny po dacie ważności jest już „przeterminowany”, zanim cron zmieni mu stan (ten sam
 *   zegar bazy co przy realizacji, `voucher-redemption.ts`);
 * - bon aktywny z saldem niższym niż wartość początkowa jest „częściowo wykorzystany”.
 */
import { z } from "zod";
import { voucherBlikTransferTitle } from "@/lib/blik-transfer-title";
import type { VoucherStatus } from "./constants";

export const VOUCHER_REGISTRY_STATES = [
  "pending_payment",
  "active",
  "partially_used",
  "used",
  "expired",
  "cancelled",
] as const;
export type VoucherRegistryState = (typeof VOUCHER_REGISTRY_STATES)[number];

export const VOUCHER_REGISTRY_STATE_LABELS: Readonly<Record<VoucherRegistryState, string>> = {
  pending_payment: "Oczekuje na wpłatę",
  active: "Aktywny",
  partially_used: "Częściowo wykorzystany",
  used: "Wykorzystany",
  expired: "Przeterminowany",
  cancelled: "Anulowany",
};

/**
 * Stan rejestru ze stanu w bazie, ważności liczonej zegarem bazy (`validNow`: valid_until > now())
 * i salda. Czysta funkcja; ta sama reguła jest w zapytaniu rejestru (`registryStateSql`).
 */
export function voucherRegistryState(input: {
  status: VoucherStatus;
  validNow: boolean | null;
  balanceGr: number;
  initialValueGr: number;
}): VoucherRegistryState {
  if (input.status !== "active") return input.status;
  if (input.validNow !== true) return "expired";
  return input.balanceGr < input.initialValueGr ? "partially_used" : "active";
}

/** Filtr rejestru: jeden stan albo wszystkie. */
export const VOUCHER_REGISTRY_FILTERS = ["all", ...VOUCHER_REGISTRY_STATES] as const;
export type VoucherRegistryFilter = (typeof VOUCHER_REGISTRY_FILTERS)[number];

/** Formaty odpowiedzi rejestru: JSON do panelu albo plik do pobrania. */
export const VOUCHER_REGISTRY_FORMATS = ["json", "csv", "xlsx"] as const;
export type VoucherRegistryFormat = (typeof VOUCHER_REGISTRY_FORMATS)[number];

/** Parametry zapytania GET /api/vouchers/registry (brak parametru = wartość domyślna). */
export const voucherRegistryQuerySchema = z
  .object({
    state: z.enum(VOUCHER_REGISTRY_FILTERS, { message: "Nieznany stan bonu" }).default("all"),
    format: z.enum(VOUCHER_REGISTRY_FORMATS, { message: "Nieznany format" }).default("json"),
  })
  .strict();

/**
 * Podpis bonu w rejestrze i eksporcie: ten sam co w tytule przelewu BLIK (pierwsze znaki id bonu),
 * nigdy kod ani jego skrót. Kod jest w bazie tylko jako skrót, więc i tak nie da się go odtworzyć.
 */
export function voucherReference(voucherId: string): string {
  return voucherBlikTransferTitle(voucherId).replace(/^Bon /, "");
}
