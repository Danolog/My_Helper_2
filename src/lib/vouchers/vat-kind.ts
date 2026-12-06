/**
 * Rodzaj bonu pod VAT (ocena finansowa, rozdział 3; art. 8a i 8b ustawy o VAT):
 * - bon na usługę → jednego przeznaczenia: wiadomo, co i po jakiej stawce zostanie wydane;
 * - bon na kwotę → jednego przeznaczenia tylko wtedy, gdy wszystkie aktywne usługi salonu mają
 *   tę samą stawkę VAT; inaczej (różne stawki albo stawka którejś usługi nieznana) różnego
 *   przeznaczenia.
 *
 * Usługi nie mają dziś zapisanej stawki VAT: wołający podaje stawki aktywnych usług, a brak
 * stawki (null) liczy się jak stawka nieznana. Brak aktywnych usług też daje bon różnego
 * przeznaczenia: nie da się wtedy wskazać jednej stawki.
 */
import type { VoucherVatKind, VoucherVatRate } from "./constants";

export type VoucherVatKindInput =
  | { kind: "service" }
  | { kind: "amount"; activeServiceVatRates: ReadonlyArray<VoucherVatRate | null> };

export function voucherVatKind(input: VoucherVatKindInput): VoucherVatKind {
  if (input.kind === "service") return "single_purpose";
  const rates = input.activeServiceVatRates;
  if (rates.length === 0) return "multi_purpose";
  if (rates.some((r) => r === null)) return "multi_purpose";
  return new Set(rates).size === 1 ? "single_purpose" : "multi_purpose";
}
