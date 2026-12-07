"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import type { VoucherKind, VoucherVatKind, VoucherVatRate } from "@/lib/vouchers/constants";
import { formatGr } from "@/lib/vouchers/money";
import {
  VOUCHER_REGISTRY_FILTERS,
  VOUCHER_REGISTRY_STATE_LABELS,
  type VoucherRegistryFilter,
  type VoucherRegistryState,
} from "@/lib/vouchers/registry";
import { voucherExportFilename, type VoucherSaleChannel, type VoucherSeller } from "@/lib/vouchers/registry-export";
import { VoucherDetails } from "./voucher-details";

/**
 * Rejestr bonów (PR bony 2b, tylko właścicielka): wszystkie bony salonu ze stanem rejestru
 * (oczekujące, aktywne, częściowo wykorzystane, wykorzystane, przeterminowane, anulowane), filtr
 * po stanie, eksport CSV/XLSX (bez kodów) i szczegóły bonu z historią. Bon z saldem niezgodnym
 * z sumą wykorzystań jest oznaczony. API: GET /api/vouchers/registry, GET /api/vouchers/[id].
 */

export interface VoucherRegistryView {
  id: string;
  reference: string;
  title: string;
  kind: VoucherKind;
  serviceName: string | null;
  state: VoucherRegistryState;
  vatKind: VoucherVatKind;
  vatRate: VoucherVatRate;
  netValueGr: number;
  initialValueGr: number;
  balanceGr: number;
  redeemedGr: number;
  redemptionCount: number;
  balanceMismatch: boolean;
  buyerName: string;
  buyerEmail: string;
  /** W `buyerEmail` jest e-mail salonu (sprzedaż w salonie bez adresu kupującego): panel go nie pokazuje. */
  buyerEmailIsSalon: boolean;
  saleChannel: VoucherSaleChannel;
  /** Osoba sprzedająca (tylko sprzedaż w salonie). Id konta nie trafia do widoku. */
  seller: VoucherSeller | null;
  recipientName: string | null;
  orderedAt: string;
  paymentMarkedAt: string | null;
  validUntil: string | null;
  lastRedeemedAt: string | null;
}

export const VOUCHER_SALE_CHANNEL_BADGES: Readonly<Record<VoucherSaleChannel, string>> = {
  online: "Zamówienie online",
  in_salon: "Sprzedany w salonie",
};

/** Napis zapisywany jako osoba kupująca przy sprzedaży w salonie bez danych (`VOUCHER_IN_SALON_BUYER_NAME`). */
const IN_SALON_BUYER_NAME = "Sprzedaż w salonie";

/** Osoba sprzedająca do panelu: nazwa z karty, konto właściciela albo konto bez karty (bez id konta). */
export function voucherSellerText(seller: VoucherSeller | null): string {
  if (seller === null) return "";
  if (seller.name) return seller.isOwner ? `${seller.name} (konto właściciela)` : seller.name;
  if (seller.isOwner) return "konto właściciela";
  return "konto usunięte albo bez karty w zespole";
}

/**
 * Osoba kupująca do panelu. Przy e-mailu salonu w bonie (sprzedaż w salonie bez adresu) adres
 * nie jest pokazywany: to nie jest dana osoby kupującej. Bez imienia zostaje „Sprzedaż w salonie”.
 */
export function voucherBuyerText(v: Pick<VoucherRegistryView, "buyerName" | "buyerEmail" | "buyerEmailIsSalon">): string {
  if (v.buyerEmailIsSalon) {
    return v.buyerName.trim() === IN_SALON_BUYER_NAME || !v.buyerName.trim() ? IN_SALON_BUYER_NAME : `Osoba kupująca: ${v.buyerName}`;
  }
  return `Osoba kupująca: ${v.buyerName} (${v.buyerEmail})`;
}

const FILTER_LABELS: Readonly<Record<VoucherRegistryFilter, string>> = {
  all: "Wszystkie",
  ...VOUCHER_REGISTRY_STATE_LABELS,
};

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });

/** Pobranie pliku eksportu (wzorzec raportów: blob i tymczasowy link). */
async function downloadExport(filter: VoucherRegistryFilter, format: "csv" | "xlsx"): Promise<void> {
  const params = new URLSearchParams({ state: filter, format });
  const res = await fetch(`/api/vouchers/registry?${params.toString()}`);
  if (!res.ok) throw new Error("export");
  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = voucherExportFilename(filter, format);
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

export function VoucherRegistryPanel() {
  const [filter, setFilter] = useState<VoucherRegistryFilter>("all");
  const [items, setItems] = useState<VoucherRegistryView[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async (state: VoucherRegistryFilter, signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(false);
    try {
      const params = new URLSearchParams({ state });
      const res = await fetch(`/api/vouchers/registry?${params.toString()}`, { signal: signal ?? null });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error("load");
      setItems(json.data.items as VoucherRegistryView[]);
      setTruncated(json.data.truncated === true);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(filter, controller.signal);
    return () => controller.abort();
  }, [filter, load]);

  async function onExport(format: "csv" | "xlsx") {
    setExporting(true);
    try {
      await downloadExport(filter, format);
      toast.success(format === "xlsx" ? "Rejestr wyeksportowany do Excel" : "Rejestr wyeksportowany do CSV");
    } catch {
      toast.error("Nie udało się wyeksportować rejestru");
    } finally {
      setExporting(false);
    }
  }

  const mismatches = items.filter((v) => v.balanceMismatch).length;

  return (
    <section aria-labelledby="voucher-registry" className="space-y-4" data-testid="voucher-registry-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <Label htmlFor="voucher-registry-filter">Stan bonu</Label>
          <select
            id="voucher-registry-filter"
            value={filter}
            onChange={(e) => {
              setOpenId(null);
              setFilter(e.target.value as VoucherRegistryFilter);
            }}
            className="flex h-9 rounded-md border border-field bg-transparent px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {VOUCHER_REGISTRY_FILTERS.map((f) => (
              <option key={f} value={f}>
                {FILTER_LABELS[f]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={exporting} onClick={() => void onExport("csv")}>
            <Download aria-hidden="true" /> CSV
          </Button>
          <Button size="sm" variant="outline" disabled={exporting} onClick={() => void onExport("xlsx")}>
            <Download aria-hidden="true" /> Excel
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void load(filter)} aria-label="Odśwież rejestr bonów">
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </div>
      <h2 id="voucher-registry" className="sr-only">
        Rejestr bonów
      </h2>
      <p className="text-xs text-muted-foreground">
        Eksport nie zawiera kodów bonów. Bon opisuje numer, taki sam jak w tytule przelewu.
      </p>
      {mismatches > 0 ? (
        <p role="alert" className="font-medium text-destructive" data-testid="voucher-registry-mismatch">
          Bony z saldem niezgodnym z sumą wykorzystań: {mismatches}. Nie realizuj ich i skontaktuj się z pomocą MyHelper.
        </p>
      ) : null}
      {loading && <p className="text-muted-foreground">Ładowanie…</p>}
      {loadError && <p role="alert">Nie udało się pobrać rejestru bonów.</p>}
      {!loading && !loadError && items.length === 0 && (
        <p className="text-sm text-muted-foreground">Brak bonów w tym stanie.</p>
      )}
      {!loading && !loadError && truncated && (
        <p className="text-sm text-muted-foreground">Pokazano najnowsze bony. Pełną listę zawiera eksport.</p>
      )}
      {!loading &&
        !loadError &&
        items.map((v) => {
          const open = openId === v.id;
          return (
            <Card key={v.id} data-testid={`voucher-registry-row-${v.id}`}>
              <CardContent className="space-y-2 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {v.title} <span className="font-mono text-xs text-muted-foreground">{v.reference}</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" data-testid={`voucher-registry-channel-${v.id}`}>
                      {VOUCHER_SALE_CHANNEL_BADGES[v.saleChannel]}
                    </Badge>
                    {v.balanceMismatch ? <Badge variant="destructive">Saldo do sprawdzenia</Badge> : null}
                    <Badge variant={v.state === "active" || v.state === "partially_used" ? "default" : "secondary"}>
                      {VOUCHER_REGISTRY_STATE_LABELS[v.state]}
                    </Badge>
                  </div>
                </div>
                <p>
                  Saldo {formatGr(v.balanceGr)} z {formatGr(v.initialValueGr)}
                  {v.validUntil ? `, ważny do ${DATE_PL.format(new Date(v.validUntil))}` : ""}
                </p>
                <p className="text-muted-foreground">
                  {voucherBuyerText(v)}
                  {v.recipientName ? `, dla: ${v.recipientName}` : ""}
                </p>
                {v.seller ? (
                  <p className="text-muted-foreground">Osoba sprzedająca: {voucherSellerText(v.seller)}</p>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={open}
                  aria-controls={`voucher-details-panel-${v.id}`}
                  onClick={() => setOpenId(open ? null : v.id)}
                >
                  {open ? "Ukryj szczegóły" : "Szczegóły i historia"}
                </Button>
                {open ? (
                  <div id={`voucher-details-panel-${v.id}`} className="border-t pt-3">
                    <VoucherDetails voucherId={v.id} />
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
    </section>
  );
}
