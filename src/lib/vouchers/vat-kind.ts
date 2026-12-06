/**
 * Rodzaj bonu pod VAT (ocena finansowa, rozdział 3; ocena prawna 3.2 „VAT bonu”; art. 8a i 8b
 * ustawy o VAT):
 * - bon na usługę → jednego przeznaczenia: wiadomo, co i po jakiej stawce zostanie wydane;
 * - bon na kwotę → jednego przeznaczenia tylko wtedy, gdy wszystkie aktywne usługi salonu mają
 *   znaną i jednakową stawkę VAT równą stawce bonu; w każdym innym przypadku (różne stawki,
 *   stawka którejś usługi nieznana, stawka usług inna niż bonu) różnego przeznaczenia.
 *
 * Usługi nie mają dziś zapisanej stawki VAT: wołający podaje stawki aktywnych usług, a brak
 * stawki (null) liczy się jak stawka nieznana. Brak aktywnych usług też daje bon różnego
 * przeznaczenia: nie da się wtedy wskazać jednej stawki. Rodzaj jest pomocniczy; salon może go
 * poprawić (`correctVoucherVatKind`, ze zdarzeniem w rejestrze bonu).
 */
import type { VoucherVatKind, VoucherVatRate } from "./constants";

export type VoucherVatKindInput =
  | { kind: "service" }
  | {
      kind: "amount";
      /** Stawka VAT bonu (z definicji). */
      voucherVatRate: VoucherVatRate;
      activeServiceVatRates: ReadonlyArray<VoucherVatRate | null>;
    };

export function voucherVatKind(input: VoucherVatKindInput): VoucherVatKind {
  if (input.kind === "service") return "single_purpose";
  const rates = input.activeServiceVatRates;
  if (rates.length === 0) return "multi_purpose";
  return rates.every((r) => r === input.voucherVatRate) ? "single_purpose" : "multi_purpose";
}
