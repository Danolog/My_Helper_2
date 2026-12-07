/**
 * Kwoty bonów: cena brutto wpisywana przez salon (07.12) i stawka VAT; netto i VAT liczone
 * z brutto. Cena dla konsumentki to cena brutto (ustawa o informowaniu o cenach), więc brutto
 * jest zawsze dokładnie kwotą wpisaną przez salon, także okrągłą (np. 500,00 zł przy 23%).
 * Wszystko w groszach (liczby całkowite), bez liczb zmiennoprzecinkowych w rachunku.
 * Plik bez zależności serwerowych: liczy też strona panelu.
 */
import { VOUCHER_VAT_RATES, type VoucherVatRate } from "./constants";

/** Procent VAT dla stawki; zwolnienie („zw”) i 0% nie dodają podatku. */
export const VAT_RATE_PERCENT: Readonly<Record<VoucherVatRate, number>> = {
  "23": 23,
  "8": 8,
  "5": 5,
  "0": 0,
  zw: 0,
};

/** Etykieta stawki w panelu. */
export const VAT_RATE_LABELS: Readonly<Record<VoucherVatRate, string>> = {
  "23": "23%",
  "8": "8%",
  "5": "5%",
  "0": "0%",
  zw: "zw. (zwolnione)",
};

export function isVoucherVatRate(value: unknown): value is VoucherVatRate {
  return typeof value === "string" && (VOUCHER_VAT_RATES as readonly string[]).includes(value);
}

export interface VoucherPrice {
  netGr: number;
  vatGr: number;
  grossGr: number;
}

/** Największe brutto, dla którego rachunek w liczbach całkowitych jest dokładny (z zapasem). */
const MAX_SAFE_GROSS_GR = 1_000_000_000_000;

/**
 * Netto, VAT i brutto z ceny brutto (jedyna ścieżka rachunku ceny bonu: panel, oferta
 * publiczna i zapis sprzedaży). VAT = brutto × stawka / (100 + stawka), zaokrąglony do pełnego
 * grosza (od połowy w górę), netto = brutto − VAT; brutto zwracane bez zmian.
 * Rachunek w liczbach całkowitych: floor((2·brutto·stawka + d) / 2d), d = 100 + stawka.
 * Rzuca przy kwocie, która nie jest nieujemną liczbą całkowitą groszy.
 */
export function voucherPriceFromGross(grossGr: number, rate: VoucherVatRate): VoucherPrice {
  if (!Number.isSafeInteger(grossGr) || grossGr < 0 || grossGr > MAX_SAFE_GROSS_GR) {
    throw new RangeError("Kwota brutto musi być nieujemną liczbą całkowitą groszy");
  }
  const percent = VAT_RATE_PERCENT[rate];
  const divisor = 100 + percent;
  const vatGr = Math.floor((2 * grossGr * percent + divisor) / (2 * divisor));
  return { netGr: grossGr - vatGr, vatGr, grossGr };
}

const PLN = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "PLN" });

/** Grosze jako kwota w złotych do wyświetlenia, np. 12300 → „123,00 zł”. */
export function formatGr(gr: number): string {
  return PLN.format(gr / 100);
}

/**
 * Kwota wpisana w złotych („123”, „123,4”, „1 234,50”, „123.45”) jako grosze.
 * null, gdy napis nie jest kwotą z najwyżej dwoma miejscami po przecinku.
 * Bez liczb zmiennoprzecinkowych: złote i grosze liczone z cyfr.
 */
export function parsePlnToGr(input: string): number | null {
  const compact = input.replace(/[\s\xa0]/g, "");
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(compact);
  if (!m) return null;
  const zl = Number(m[1]);
  const gr = m[2] ? Number(m[2].padEnd(2, "0")) : 0;
  return zl * 100 + gr;
}

/** Grosze jako napis do pola formularza w złotych, np. 12350 → „123,50”. */
export function grToPlnInput(gr: number): string {
  const zl = Math.floor(gr / 100);
  const rest = gr % 100;
  return `${zl},${String(rest).padStart(2, "0")}`;
}
