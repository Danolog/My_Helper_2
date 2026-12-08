"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mutationFetch } from "@/lib/api-client";
import { voucherBlikTransferTitle } from "@/lib/blik-transfer-title";
import type { VoucherStatus, VoucherVatKind, VoucherVatRate } from "@/lib/vouchers/constants";
import { formatGr, VAT_RATE_LABELS } from "@/lib/vouchers/money";
import { VOUCHER_FISCAL_SENTENCE } from "@/lib/vouchers/sale-texts";

/**
 * Sprzedane bony w panelu właściciela (PR bony 1b-ii): zamówienia oczekujące na wpłatę u góry,
 * przycisk „Wpłata otrzymana” (wysyła kupującej PDF bonu), stan wysyłki PDF z ponowną wysyłką,
 * anulowanie (odstąpienie, zamówienie bez wpłaty) i przedłużenie ważności, zdanie o kasie
 * fiskalnej. Panel pokazuje netto, VAT i brutto (dla salonu), kupująca widzi tylko brutto.
 * API: GET /api/vouchers, POST /api/vouchers/[id].
 */

export interface VoucherListView {
  id: string;
  title: string;
  status: VoucherStatus;
  vatKind: VoucherVatKind;
  vatRate: VoucherVatRate;
  netValueGr: number;
  initialValueGr: number;
  balanceGr: number;
  buyerName: string;
  buyerEmail: string;
  recipientName: string | null;
  orderedAt: string;
  paymentMarkedAt: string | null;
  validUntil: string | null;
  /** E-mail z PDF dla obecnego kodu: wysłany, niewysłany, null przed wpłatą. */
  pdfSent: boolean | null;
}

const STATUS_LABELS: Record<VoucherStatus, string> = {
  pending_payment: "Czeka na wpłatę",
  active: "Aktywny",
  used: "Wykorzystany",
  expired: "Przeterminowany",
  cancelled: "Anulowany",
};

const VAT_KIND_LABELS: Record<VoucherVatKind, string> = {
  single_purpose: "jednego przeznaczenia",
  multi_purpose: "różnego przeznaczenia",
};

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric" });

type Action =
  | { action: "mark_paid" }
  | { action: "resend" }
  | { action: "cancel"; expectedStatus: "pending_payment" | "active" }
  | { action: "extend"; validUntil: string };

/** Wynik działania, które wysyła PDF: `emailSent: false` = zapis jest, e-mail nie wyszedł. */
const PDF_NOT_SENT_MESSAGE = "Bonu nie udało się wysłać e-mailem. Sprawdź adres osoby kupującej i użyj „Wyślij bon ponownie”.";

/**
 * Brak danych sprzedawcy (`emailSkipReason: "seller_data_missing"`): PDF nie wychodzi, dopóki salon
 * nie uzupełni Dane salonu. Panel mówi to wprost zamiast odsyłać do adresu kupującej, bo ponowna
 * wysyłka bez uzupełnienia danych i tak się nie uda (dług 1 z recenzji #793).
 */
export const PDF_SELLER_DATA_MISSING_MESSAGE =
  "Bonu nie wysłano, bo w Dane salonu brakuje danych sprzedawcy (np. pełnej nazwy firmy). Uzupełnij je, a potem użyj „Wyślij bon ponownie”.";
/** Pole „Pełna nazwa firmy” w Dane salonu. */
export const SALON_LEGAL_NAME_HREF = "/dashboard/settings/salon#salon-legal-name";

function errorText(json: { details?: Record<string, string>; error?: string } | null): string {
  const detail = json?.details ? Object.values(json.details)[0] : undefined;
  return detail ?? json?.error ?? "Nie udało się zapisać zmiany bonu";
}

/** Data z pola `type="date"` jako koniec tego dnia w czasie polskim (bon ważny cały dzień). */
export function endOfDayIso(dateInput: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) return null;
  const probe = new Date(`${dateInput}T23:59:59Z`);
  if (Number.isNaN(probe.getTime())) return null;
  const offsetMin =
    (new Date(probe.toLocaleString("en-US", { timeZone: "Europe/Warsaw" })).getTime() -
      new Date(probe.toLocaleString("en-US", { timeZone: "UTC" })).getTime()) /
    60_000;
  return new Date(probe.getTime() - offsetMin * 60_000).toISOString();
}

export function VoucherOrdersPanel() {
  const [vouchers, setVouchers] = useState<VoucherListView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [extendDates, setExtendDates] = useState<Record<string, string>>({});
  const [sellerDataMissing, setSellerDataMissing] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetch("/api/vouchers", { signal: signal ?? null });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error("load");
      setVouchers(json.data as VoucherListView[]);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  /**
   * `success` jako para: tekst po wysłaniu bonu i tekst tego, co się udało, gdy e-mail nie wyszedł
   * (`null` = nic poza samą wysyłką). Komunikat nie mówi „bon wysłany”, gdy `emailSent` jest false.
   */
  async function run(id: string, body: Action, success: string | { sent: string; notSent: string | null }) {
    setBusyId(id);
    try {
      const res = await mutationFetch(`/api/vouchers/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(errorText(json));
        return;
      }
      if (typeof success === "string") toast.success(success);
      else if (json.data?.emailSent === true) {
        setSellerDataMissing(false);
        toast.success(success.sent);
      } else {
        const missingSellerData = json.data?.emailSkipReason === "seller_data_missing";
        setSellerDataMissing(missingSellerData);
        const reason = missingSellerData ? PDF_SELLER_DATA_MISSING_MESSAGE : PDF_NOT_SENT_MESSAGE;
        toast.warning(success.notSent ? `${success.notSent}. ${reason}` : reason);
      }
      await load();
    } catch {
      toast.error("Brak połączenia. Spróbuj ponownie.");
    } finally {
      setBusyId(null);
    }
  }

  const pending = vouchers.filter((v) => v.status === "pending_payment");
  const others = vouchers.filter((v) => v.status !== "pending_payment");

  function row(v: VoucherListView) {
    const busy = busyId === v.id;
    const extendValue = extendDates[v.id] ?? "";
    const extendIso = endOfDayIso(extendValue);
    const cancelStatus = v.status === "pending_payment" || v.status === "active" ? v.status : null;
    return (
      <Card key={v.id} data-testid={`voucher-row-${v.id}`}>
        <CardContent className="space-y-2 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{v.title}</span>
            <Badge variant={v.status === "pending_payment" ? "default" : "secondary"}>{STATUS_LABELS[v.status]}</Badge>
          </div>
          <p>
            Osoba kupująca: {v.buyerName} ({v.buyerEmail})
            {v.recipientName ? `, dla: ${v.recipientName}` : ""}
          </p>
          <p className="text-muted-foreground">
            Netto {formatGr(v.netValueGr)}, VAT {VAT_RATE_LABELS[v.vatRate]}, brutto {formatGr(v.initialValueGr)}; bon{" "}
            {VAT_KIND_LABELS[v.vatKind]}
          </p>
          <p className="text-muted-foreground">
            Zamówiony {DATE_PL.format(new Date(v.orderedAt))}
            {v.status === "pending_payment" && `, tytuł przelewu: ${voucherBlikTransferTitle(v.id)}`}
            {v.validUntil && `, ważny do ${DATE_PL.format(new Date(v.validUntil))}`}
          </p>
          {v.status === "active" && v.pdfSent === false && (
            <p role="status" className="font-medium text-destructive" data-testid={`voucher-pdf-not-sent-${v.id}`}>
              Bon nie został wysłany osobie kupującej.
            </p>
          )}
          {v.status === "active" && v.pdfSent === true && <p className="text-muted-foreground">Bon wysłany e-mailem.</p>}
          <div className="flex flex-wrap items-end gap-2">
            {v.status === "pending_payment" && (
              <Button size="sm" disabled={busy} onClick={() => run(v.id, { action: "mark_paid" }, { sent: "Wpłata oznaczona, bon wysłany", notSent: "Wpłata oznaczona" })}>
                Wpłata otrzymana
              </Button>
            )}
            {v.status === "active" && (
              <Button
                size="sm"
                variant={v.pdfSent === false ? "default" : "outline"}
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Wysłać bon ponownie? Bon dostanie nowy kod, a poprzedni przestanie działać.")) {
                    void run(v.id, { action: "resend" }, { sent: "Bon wysłany ponownie", notSent: null });
                  }
                }}
              >
                Wyślij bon ponownie
              </Button>
            )}
            {cancelStatus && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Anulować bon? Jeśli osoba kupująca zapłaciła, zwróć pieniądze poza MyHelper.")) {
                    void run(v.id, { action: "cancel", expectedStatus: cancelStatus }, "Bon anulowany");
                  }
                }}
              >
                Anuluj
              </Button>
            )}
            {(v.status === "active" || v.status === "expired") && (
              <div className="flex items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor={`extend-${v.id}`} className="text-xs">
                    Nowa data ważności
                  </Label>
                  <Input
                    id={`extend-${v.id}`}
                    type="date"
                    value={extendValue}
                    onChange={(e) => setExtendDates((d) => ({ ...d, [v.id]: e.target.value }))}
                    className="h-8"
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || extendIso === null}
                  onClick={() => extendIso && run(v.id, { action: "extend", validUntil: extendIso }, "Ważność przedłużona")}
                >
                  Przedłuż
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <section aria-labelledby="voucher-orders" className="space-y-4" data-testid="voucher-orders-panel">
      <div className="flex items-center justify-between">
        <h2 id="voucher-orders" className="text-xl font-semibold">
          Sprzedane bony
        </h2>
        <Button size="sm" variant="ghost" onClick={() => void load()} aria-label="Odśwież listę bonów">
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      <p className="rounded-lg bg-muted p-3 text-sm" data-testid="voucher-fiscal-sentence">
        {VOUCHER_FISCAL_SENTENCE}
      </p>
      {sellerDataMissing && (
        <p role="alert" className="rounded-lg border border-destructive p-3 text-sm" data-testid="voucher-seller-data-missing">
          {PDF_SELLER_DATA_MISSING_MESSAGE}{" "}
          <Link href={SALON_LEGAL_NAME_HREF} className="font-medium underline">
            Przejdź do Dane salonu
          </Link>
        </p>
      )}
      {loading && <p className="text-muted-foreground">Ładowanie…</p>}
      {loadError && <p role="alert">Nie udało się pobrać bonów.</p>}
      {!loading && !loadError && (
        <>
          <h3 className="font-medium">Czekają na wpłatę ({pending.length})</h3>
          {pending.length === 0 ? (
            <p className="text-sm text-muted-foreground">Brak zamówień czekających na wpłatę.</p>
          ) : (
            pending.map(row)
          )}
          {others.length > 0 && (
            <>
              <h3 className="font-medium">Pozostałe</h3>
              {others.map(row)}
            </>
          )}
        </>
      )}
    </section>
  );
}
