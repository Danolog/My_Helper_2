"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Gift } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mutationFetch } from "@/lib/api-client";
import type { VoucherKind, VoucherStatus, VoucherVatKind } from "@/lib/vouchers/constants";
import { formatGr, grToPlnInput, parsePlnToGr } from "@/lib/vouchers/money";
import type { VoucherRedeemRefusal } from "@/lib/vouchers/redeem-schema";
import { VOUCHER_REDEEM_VAT_HINTS } from "@/lib/vouchers/sale-texts";

/**
 * Realizacja bonu w panelu (PR bony, część 2): właścicielka albo recepcja wpisuje kod z bonu
 * (czytnik QR działający jak klawiatura wpisuje ten sam kod) → saldo, ważność i stan → odejmuje
 * kwotę, opcjonalnie przy dzisiejszej wizycie. Bon na usługę wykorzystuje się w całości.
 * Przy bonie do wykorzystania panel podpowiada, co z kasą fiskalną, zależnie od rodzaju bonu pod VAT
 * (PR bony 2b, Ryan #744).
 * API: POST /api/vouchers/redeem (kod tylko w ciele żądania), GET /api/appointments (dzisiejsze
 * wizyty do powiązania).
 */

export interface VoucherRedeemView {
  id: string;
  title: string;
  kind: VoucherKind;
  vatKind: VoucherVatKind;
  serviceName: string | null;
  status: VoucherStatus;
  initialValueGr: number;
  balanceGr: number;
  validUntil: string | null;
  recipientName: string | null;
}

interface CheckResult {
  voucher: VoucherRedeemView;
  redeemable: boolean;
  refusal: VoucherRedeemRefusal | null;
  message: string | null;
}

interface TodayAppointment {
  id: string;
  label: string;
}

const STATUS_LABELS: Record<VoucherStatus, string> = {
  pending_payment: "Czeka na wpłatę",
  active: "Aktywny",
  used: "Wykorzystany",
  expired: "Przeterminowany",
  cancelled: "Anulowany",
};

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric" });
const TIME_PL = new Intl.DateTimeFormat("pl-PL", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Warsaw" });

function errorText(json: { details?: Record<string, string>; error?: string } | null, fallback: string): string {
  const detail = json?.details ? Object.values(json.details)[0] : undefined;
  return detail ?? json?.error ?? fallback;
}

/** Granice dzisiejszego dnia w czasie urządzenia (zakres listy wizyt). */
function todayRange(now: Date): { start: string; end: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

type AppointmentRow = {
  id: string;
  startTime: string;
  status?: string;
  client?: { firstName?: string | null; lastName?: string | null } | null;
  service?: { name?: string | null } | null;
};

function appointmentLabel(a: AppointmentRow): string {
  const who = [a.client?.firstName, a.client?.lastName].filter(Boolean).join(" ") || "Klient";
  const what = a.service?.name ?? "Wizyta";
  return `${TIME_PL.format(new Date(a.startTime))} · ${who} · ${what}`;
}

export function VoucherRedeemPanel() {
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [checked, setChecked] = useState<CheckResult | null>(null);
  const [amount, setAmount] = useState("");
  const [appointmentId, setAppointmentId] = useState("");
  const [appointments, setAppointments] = useState<TodayAppointment[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const { start, end } = todayRange(new Date());
    const params = new URLSearchParams({ startDate: start, endDate: end });
    fetch(`/api/appointments?${params.toString()}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { success?: boolean; data?: AppointmentRow[] } | null) => {
        if (!json?.success || !Array.isArray(json.data)) return;
        const list = json.data
          .filter((a) => a.status !== "cancelled")
          .sort((a, b) => a.startTime.localeCompare(b.startTime))
          .map((a) => ({ id: a.id, label: appointmentLabel(a) }));
        setAppointments(list);
      })
      // Lista wizyt jest tylko pomocą: bez niej bon da się wykorzystać bez powiązania.
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  function resetVoucher() {
    setChecked(null);
    setAmount("");
    setAppointmentId("");
  }

  async function post(body: Record<string, unknown>) {
    const res = await mutationFetch("/api/vouchers/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    return { res, json };
  }

  async function onCheck(e: FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    setChecking(true);
    resetVoucher();
    try {
      const { res, json } = await post({ action: "check", code });
      if (!res.ok || !json?.success) {
        toast.error(errorText(json, "Nie udało się sprawdzić bonu"));
        return;
      }
      const result = json.data as CheckResult;
      setChecked(result);
      // Podpowiedź kwoty: całe saldo (bon na usługę i tak tylko w całości).
      if (result.redeemable) setAmount(grToPlnInput(result.voucher.balanceGr));
    } catch {
      toast.error("Brak połączenia. Spróbuj ponownie.");
    } finally {
      setChecking(false);
    }
  }

  const voucher = checked?.voucher ?? null;
  const isService = voucher?.kind === "service";
  const amountGr = voucher ? (isService ? voucher.balanceGr : parsePlnToGr(amount)) : null;
  const amountValid = voucher !== null && amountGr !== null && amountGr >= 1 && amountGr <= voucher.balanceGr;

  async function onRedeem() {
    if (!voucher || !amountValid || amountGr === null) return;
    setRedeeming(true);
    try {
      const { res, json } = await post({
        action: "redeem",
        code,
        amountGr,
        appointmentId: appointmentId || null,
      });
      if (!res.ok || !json?.success) {
        toast.error(errorText(json, "Nie udało się wykorzystać bonu"));
        return;
      }
      const after = json.data.voucher as VoucherRedeemView;
      toast.success(
        after.status === "used"
          ? `Odjęto ${formatGr(amountGr)}. Bon jest w całości wykorzystany.`
          : `Odjęto ${formatGr(amountGr)}. Zostało ${formatGr(after.balanceGr)}.`
      );
      // Po wykorzystaniu kod znika z ekranu: następna osoba przy recepcji go nie zobaczy.
      setCode("");
      resetVoucher();
    } catch {
      toast.error("Brak połączenia. Spróbuj ponownie.");
    } finally {
      setRedeeming(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={onCheck} className="space-y-2" aria-label="Sprawdzenie bonu">
        <Label htmlFor="voucher-code">Kod bonu</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="voucher-code"
            name="voucher-code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              if (checked) resetVoucher();
            }}
            placeholder="ABCD-EFGH-JKLM-NPQR"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={40}
            className="font-mono uppercase"
          />
          <Button type="submit" disabled={checking || !code.trim()}>
            {checking ? "Sprawdzam…" : "Sprawdź bon"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Wpisz kod z bonu albo zeskanuj kod QR czytnikiem: kod QR zawiera ten sam kod.
        </p>
      </form>

      {voucher && checked ? (
        <Card data-testid="voucher-redeem-result">
          <CardContent className="space-y-3 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Gift className="h-4 w-4 text-primary" aria-hidden="true" />
              <span className="font-semibold">{voucher.title}</span>
              <Badge variant={checked.redeemable ? "default" : "secondary"}>{STATUS_LABELS[voucher.status]}</Badge>
            </div>
            {voucher.serviceName ? <p>Usługa: {voucher.serviceName}</p> : null}
            {voucher.recipientName ? <p>Dla: {voucher.recipientName}</p> : null}
            <p>
              Saldo: <strong>{formatGr(voucher.balanceGr)}</strong> z {formatGr(voucher.initialValueGr)}
            </p>
            {voucher.validUntil ? <p>Ważny do: {DATE_PL.format(new Date(voucher.validUntil))}</p> : null}

            {checked.redeemable ? (
              <div className="space-y-3 border-t pt-3">
                <p className="rounded-md bg-muted p-2 text-xs" data-testid="voucher-redeem-vat-hint">
                  {VOUCHER_REDEEM_VAT_HINTS[voucher.vatKind]}
                </p>
                {isService ? (
                  <p>Bon na usługę wykorzystuje się w całości ({formatGr(voucher.balanceGr)}).</p>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor="voucher-amount">Kwota do odjęcia (zł)</Label>
                    <Input
                      id="voucher-amount"
                      inputMode="decimal"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      aria-invalid={!amountValid}
                      className="max-w-40"
                    />
                    {!amountValid ? (
                      <p className="text-xs text-destructive">
                        Podaj kwotę od 0,01 zł do {formatGr(voucher.balanceGr)}.
                      </p>
                    ) : null}
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor="voucher-appointment">Wizyta (opcjonalnie)</Label>
                  <select
                    id="voucher-appointment"
                    value={appointmentId}
                    onChange={(e) => setAppointmentId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-field bg-transparent px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">Bez powiązania z wizytą</option>
                    {appointments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
                <Button onClick={onRedeem} disabled={redeeming || !amountValid}>
                  {redeeming ? "Zapisuję…" : `Odejmij ${amountGr !== null && amountValid ? formatGr(amountGr) : ""}`.trim()}
                </Button>
              </div>
            ) : (
              <p className="text-destructive" role="status">
                {checked.message}
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
