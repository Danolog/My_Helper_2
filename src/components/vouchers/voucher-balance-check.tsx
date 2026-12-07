"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Gift } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mutationFetch } from "@/lib/api-client";
import type { VoucherKind, VoucherStatus } from "@/lib/vouchers/constants";
import { formatGr } from "@/lib/vouchers/money";

/**
 * „Mam bon” na stronie rezerwacji salonu: klientka wpisuje kod z bonu i widzi saldo (brutto),
 * ważność i czy bon działa w tym salonie. Tylko podgląd: kwotę odejmuje salon przy wizycie.
 * Pole jest widoczne tylko, gdy salon ma włączony moduł bonów (GET trasy podglądu).
 * API: GET/POST /api/salons/[id]/vouchers/check (kod wyłącznie w ciele POST).
 */

export interface VoucherBalanceView {
  title: string;
  kind: VoucherKind;
  serviceName: string | null;
  status: VoucherStatus;
  balanceGr: number;
  validUntil: string | null;
}

interface CheckResult {
  voucher: VoucherBalanceView;
  usable: boolean;
}

/** Co klientka może zrobić z bonem w danym stanie (bez danych z panelu salonu). */
const STATUS_TEXTS: Record<VoucherStatus, { label: string; hint: string }> = {
  active: {
    label: "Aktywny",
    hint: "Bon działa w tym salonie. Pokaż kod przy wizycie, a salon odejmie kwotę od salda.",
  },
  pending_payment: {
    label: "Czeka na wpłatę",
    hint: "Salon nie potwierdził jeszcze wpłaty za ten bon. Do tego czasu nie można go wykorzystać.",
  },
  used: { label: "Wykorzystany", hint: "Bon został już w całości wykorzystany." },
  expired: { label: "Po terminie", hint: "Termin ważności bonu minął. W tej sprawie skontaktuj się z salonem." },
  cancelled: { label: "Anulowany", hint: "Bon został anulowany. W tej sprawie skontaktuj się z salonem." },
};

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });

function errorText(json: { details?: Record<string, string>; error?: string } | null, fallback: string): string {
  const detail = json?.details ? Object.values(json.details)[0] : undefined;
  return detail ?? json?.error ?? fallback;
}

export function VoucherBalanceCheck({ salonId }: { salonId: string }) {
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/salons/${salonId}/vouchers/check`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { success?: boolean; data?: { available?: boolean } } | null) => {
        if (json?.success && json.data?.available === true) setAvailable(true);
      })
      // Bez odpowiedzi pole się nie pokazuje: rezerwacja działa dalej bez niego.
      .catch(() => undefined);
    return () => controller.abort();
  }, [salonId]);

  if (!available) return null;

  async function onCheck(e: FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    setChecking(true);
    setResult(null);
    setError(null);
    try {
      const res = await mutationFetch(`/api/salons/${salonId}/vouchers/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(errorText(json, "Nie udało się sprawdzić bonu. Spróbuj ponownie."));
        return;
      }
      setResult(json.data as CheckResult);
    } catch {
      setError("Brak połączenia. Spróbuj ponownie.");
    } finally {
      setChecking(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" className="mt-6 w-full" onClick={() => setOpen(true)} data-testid="voucher-balance-open">
        <Gift aria-hidden="true" />
        Mam bon podarunkowy
      </Button>
    );
  }

  const voucher = result?.voucher ?? null;
  const texts = voucher ? STATUS_TEXTS[voucher.status] : null;

  return (
    <Card className="mt-6" data-testid="voucher-balance-check">
      <CardContent className="space-y-4 pt-6">
        <form onSubmit={onCheck} className="space-y-2">
          <Label htmlFor="voucher-balance-code">Kod bonu</Label>
          <div className="flex gap-2">
            <Input
              id="voucher-balance-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="ABCD-EFGH-JKLM-NPQR"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={40}
            />
            <Button type="submit" disabled={checking || !code.trim()}>
              {checking ? "Sprawdzam…" : "Sprawdź saldo"}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Tu tylko sprawdzisz saldo. Bon wykorzystasz w salonie przy wizycie.
          </p>
        </form>

        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="voucher-balance-error">
            {error}
          </p>
        )}

        {voucher && texts && (
          <div className="space-y-1 text-sm" data-testid="voucher-balance-result" aria-live="polite">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{voucher.title}</span>
              <Badge variant={result?.usable ? "default" : "secondary"}>{texts.label}</Badge>
            </div>
            {voucher.serviceName && <p>Usługa: {voucher.serviceName}</p>}
            {/* Cena dla klientki zawsze brutto: saldo w bazie jest kwotą brutto. */}
            <p>Saldo: {formatGr(voucher.balanceGr)} brutto</p>
            {voucher.validUntil && <p>Ważny do: {DATE_PL.format(new Date(voucher.validUntil))}</p>}
            <p className="text-muted-foreground">{texts.hint}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
