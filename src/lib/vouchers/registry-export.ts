/**
 * Eksport rejestru bonów do CSV i XLSX (PR bony 2b), wzorem eksportów raportów: CSV z BOM UTF-8
 * i przecinkiem, XLSX przez `createExcelWorkbook`. Plik bez zależności serwerowych.
 *
 * W eksporcie nie ma kodu bonu ani jego skrótu (Ryan, #744, warunek do 2b pkt 4): bon opisuje
 * podpis z id („MH-1A2B3C”), ten sam co w tytule przelewu. Dane kupującej są, bo eksport ma tylko
 * właścicielka; ten sam plik służy krokowi 3 runbooka usuwania salonu (bony otwarte).
 *
 * Źródło sprzedaży i osoba sprzedająca (Ryan, #770, W2 i W4): przy bonie sprzedanym w salonie bez
 * adresu kupującego w bonie zapisano e-mail salonu. To nie jest dana osoby kupującej, więc kolumna
 * e-maila zostaje pusta (żądanie dostępu albo usunięcia danych po adresie nie zwraca bonów salonu).
 */
import { dayKeyInSalonZone, formatSalonTime } from "@/lib/salon-clock";
import { VAT_RATE_LABELS } from "./money";
import { VOUCHER_REGISTRY_STATE_LABELS, type VoucherRegistryFilter } from "./registry";
import type { VoucherKind, VoucherVatKind } from "./constants";

/** Skąd bon: zamówienie online osoby kupującej albo sprzedaż przez personel w salonie. */
export type VoucherSaleChannel = "online" | "in_salon";

/** Osoba sprzedająca bon w salonie: konto personelu i nazwa z karty pracownika (null: brak karty). */
export interface VoucherSeller {
  userId: string;
  name: string | null;
  /** Konto właściciela salonu. */
  isOwner: boolean;
}

export const VOUCHER_SALE_CHANNEL_LABELS: Readonly<Record<VoucherSaleChannel, string>> = {
  online: "online",
  in_salon: "w salonie",
};

/**
 * Czy adres w bonie to e-mail salonu (bez względu na wielkość liter i spacje). Wspólna reguła
 * rejestru i `readVoucherResendOrigin`; po zmianie adresu salonu stary adres nie zostanie rozpoznany.
 */
export function isSalonEmailOnVoucher(buyerEmail: string, salonEmail: string | null | undefined): boolean {
  const salon = salonEmail?.trim().toLowerCase() || null;
  return salon !== null && buyerEmail.trim().toLowerCase() === salon;
}

/** Osoba sprzedająca w eksporcie: nazwa z karty, inaczej konto główne salonu albo id konta. */
export function voucherSellerLabel(seller: VoucherSeller | null): string {
  if (seller === null) return "";
  if (seller.name) return seller.name;
  if (seller.isOwner) return "konto główne salonu";
  return `konto usunięte albo bez karty w zespole (${seller.userId})`;
}

/** Pozycja rejestru do eksportu (daty jako Date albo napis ISO z JSON-a). */
export interface VoucherExportItem {
  reference: string;
  title: string;
  kind: VoucherKind;
  serviceName: string | null;
  state: keyof typeof VOUCHER_REGISTRY_STATE_LABELS;
  vatKind: VoucherVatKind;
  vatRate: keyof typeof VAT_RATE_LABELS;
  netValueGr: number;
  initialValueGr: number;
  balanceGr: number;
  redeemedGr: number;
  redemptionCount: number;
  balanceMismatch: boolean;
  buyerName: string;
  buyerEmail: string;
  buyerEmailIsSalon: boolean;
  saleChannel: VoucherSaleChannel;
  seller: VoucherSeller | null;
  recipientName: string | null;
  orderedAt: Date | string;
  paymentMarkedAt: Date | string | null;
  validUntil: Date | string | null;
  lastRedeemedAt: Date | string | null;
}

export const VOUCHER_EXPORT_HEADERS = [
  "Bon",
  "Nazwa",
  "Rodzaj",
  "Usługa",
  "Stan",
  "Rodzaj pod VAT",
  "Stawka VAT",
  "Netto (PLN)",
  "Wartość brutto (PLN)",
  "Wykorzystano (PLN)",
  "Saldo (PLN)",
  "Liczba wykorzystań",
  "Saldo zgodne z wykorzystaniami",
  "Źródło sprzedaży",
  "Osoba sprzedająca",
  "Osoba kupująca",
  "E-mail osoby kupującej",
  "Osoba obdarowana",
  "Zamówiony",
  "Wpłata oznaczona",
  "Ważny do",
  "Ostatnie wykorzystanie",
] as const;

const KIND_LABELS: Readonly<Record<VoucherKind, string>> = { amount: "na kwotę", service: "na usługę" };
const VAT_KIND_LABELS: Readonly<Record<VoucherVatKind, string>> = {
  single_purpose: "jednego przeznaczenia",
  multi_purpose: "różnego przeznaczenia",
};

/** Data w czasie polskim, np. 2026-12-07 14:05; pusty napis dla braku daty. */
function exportDate(value: Date | string | null): string {
  if (value === null) return "";
  const date = new Date(value);
  return `${dayKeyInSalonZone(date)} ${formatSalonTime(date)}`;
}

/** Grosze jako liczba złotych z dwoma miejscami (12345 → 123.45); kwoty bonów są nieujemne. */
export function grToPln(gr: number): number {
  return Number(`${Math.trunc(gr / 100)}.${String(gr % 100).padStart(2, "0")}`);
}

export type VoucherExportCell = string | number;

/** Wiersze eksportu w kolejności `VOUCHER_EXPORT_HEADERS`. */
export function voucherExportRows(items: readonly VoucherExportItem[]): VoucherExportCell[][] {
  return items.map((v) => [
    v.reference,
    v.title,
    KIND_LABELS[v.kind],
    v.serviceName ?? "",
    VOUCHER_REGISTRY_STATE_LABELS[v.state],
    VAT_KIND_LABELS[v.vatKind],
    VAT_RATE_LABELS[v.vatRate],
    grToPln(v.netValueGr),
    grToPln(v.initialValueGr),
    grToPln(v.redeemedGr),
    grToPln(v.balanceGr),
    v.redemptionCount,
    v.balanceMismatch ? "NIE, sprawdź bon" : "tak",
    VOUCHER_SALE_CHANNEL_LABELS[v.saleChannel],
    voucherSellerLabel(v.seller),
    v.buyerName,
    v.buyerEmailIsSalon ? "" : v.buyerEmail,
    v.recipientName ?? "",
    exportDate(v.orderedAt),
    exportDate(v.paymentMarkedAt),
    exportDate(v.validUntil),
    exportDate(v.lastRedeemedAt),
  ]);
}

/**
 * Komórka CSV: cudzysłów przy przecinku, cudzysłowie albo nowej linii. Tekst wpisany przez
 * kupującą (imię, e-mail, nazwa) zaczynający się od =, +, -, @, tabulatora albo powrotu karetki
 * dostaje apostrof na początku, żeby arkusz nie potraktował go jak formuły (CSV injection).
 */
export function csvCell(value: VoucherExportCell): string {
  if (typeof value === "number") return String(value);
  const safe = /^[=+@\-\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Znak BOM UTF-8: Excel czyta wtedy polskie znaki w CSV. */
const BOM = String.fromCharCode(0xfeff);

/** Cały plik CSV rejestru: BOM, nagłówek i wiersze. */
export function voucherRegistryCsv(items: readonly VoucherExportItem[]): string {
  const lines = [VOUCHER_EXPORT_HEADERS.join(","), ...voucherExportRows(items).map((row) => row.map(csvCell).join(","))];
  return BOM + lines.join("\n");
}

/** Nazwa pliku eksportu: stan filtra i dzień w czasie polskim, bez danych salonu. */
export function voucherExportFilename(filter: VoucherRegistryFilter, ext: "csv" | "xlsx", now: Date = new Date()): string {
  const day = dayKeyInSalonZone(now);
  const part = filter === "all" ? "wszystkie" : filter.replace(/_/g, "-");
  return `rejestr-bonow-${part}-${day}.${ext}`;
}
