"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Gift, Pencil, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { VOUCHER_OFFER_ANCHOR } from "@/components/vouchers/voucher-blik-settings";
import { mutationFetch } from "@/lib/api-client";
import {
  VOUCHER_MAX_GROSS_GR,
  VOUCHER_MAX_VALIDITY_MONTHS,
  VOUCHER_MIN_VALIDITY_MONTHS,
  VOUCHER_NAME_MAX_LENGTH,
  VOUCHER_VAT_RATES,
  type VoucherKind,
  type VoucherVatRate,
} from "@/lib/vouchers/constants";
import {
  VAT_RATE_LABELS,
  formatGr,
  grToPlnInput,
  parsePlnToGr,
  voucherPriceFromGross,
  type VoucherPrice,
} from "@/lib/vouchers/money";

/**
 * Oferta bonów podarunkowych salonu (Ustawienia → Bony podarunkowe, PR bony 1a):
 * lista definicji, dodawanie, edycja i wyłączanie. Cena brutto wpisywana przez salon (07.12):
 * salon wpisuje cenę brutto (tyle płaci klientka) i stawkę VAT, a formularz i lista pokazują
 * brutto oraz wyliczone z niego netto i VAT.
 * Sprzedaży bonów tu nie ma (część 1b). API: /api/vouchers/definitions (tylko właściciel).
 */

export interface VoucherDefinitionView {
  id: string;
  kind: VoucherKind;
  serviceId: string | null;
  serviceName: string | null;
  name: string;
  grossAmountGr: number;
  vatRate: VoucherVatRate;
  validityMonths: number;
  isActive: boolean;
  price: VoucherPrice;
}

interface ServiceOption {
  id: string;
  name: string;
}

interface FormState {
  kind: VoucherKind;
  serviceId: string;
  name: string;
  grossPln: string;
  vatRate: VoucherVatRate;
  validityMonths: string;
}

const EMPTY_FORM: FormState = {
  kind: "amount",
  serviceId: "",
  name: "",
  grossPln: "",
  vatRate: "23",
  validityMonths: String(VOUCHER_MIN_VALIDITY_MONTHS),
};

const KIND_LABELS: Record<VoucherKind, string> = {
  amount: "Na kwotę",
  service: "Na usługę",
};

/** Błąd formularza po stronie panelu (ta sama reguła co w API); null = można wysłać. */
export function voucherFormError(form: FormState): string | null {
  if (form.name.trim() === "") return "Podaj nazwę bonu";
  if (form.kind === "service" && form.serviceId === "") return "Wybierz usługę bonu";
  const gross = parsePlnToGr(form.grossPln);
  if (gross === null || gross <= 0) return "Podaj cenę brutto większą od zera, np. 200 albo 99,50";
  if (gross > VOUCHER_MAX_GROSS_GR) return "Cena może wynosić najwyżej 100 000 zł brutto";
  const months = Number(form.validityMonths);
  if (!Number.isInteger(months) || months < VOUCHER_MIN_VALIDITY_MONTHS) {
    return `Bon musi być ważny co najmniej ${VOUCHER_MIN_VALIDITY_MONTHS} miesięcy`;
  }
  if (months > VOUCHER_MAX_VALIDITY_MONTHS) return `Ważność najwyżej ${VOUCHER_MAX_VALIDITY_MONTHS} miesięcy`;
  return null;
}

function firstDetail(data: { details?: Record<string, string>; error?: string }): string {
  const detail = data.details ? Object.values(data.details)[0] : undefined;
  return detail ?? data.error ?? "Nie udało się zapisać bonu";
}

function PriceLine({ price, testId }: { price: VoucherPrice; testId?: string }) {
  return (
    <p className="text-sm text-muted-foreground" data-testid={testId}>
      <span className="font-medium text-foreground">Brutto {formatGr(price.grossGr)}</span>, w tym VAT{" "}
      {formatGr(price.vatGr)} (netto {formatGr(price.netGr)})
    </p>
  );
}

export function VoucherDefinitionsManager() {
  const [definitions, setDefinitions] = useState<VoucherDefinitionView[]>([]);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(false);
    try {
      const [defsRes, servicesRes] = await Promise.all([
        fetch("/api/vouchers/definitions", { signal: signal ?? null }),
        fetch("/api/services?activeOnly=true", { signal: signal ?? null }),
      ]);
      const defs = await defsRes.json();
      if (!defsRes.ok || !defs.success) throw new Error(defs.error ?? "load");
      setDefinitions(defs.data as VoucherDefinitionView[]);
      const svc = await servicesRes.json().catch(() => null);
      if (servicesRes.ok && svc?.success && Array.isArray(svc.data)) {
        setServices((svc.data as ServiceOption[]).map((s) => ({ id: s.id, name: s.name })));
      }
    } catch (error) {
      if ((error as { name?: string }).name === "AbortError") return;
      setLoadError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const preview = useMemo(() => {
    const gross = parsePlnToGr(form.grossPln);
    return gross !== null && gross > 0 && gross <= VOUCHER_MAX_GROSS_GR ? voucherPriceFromGross(gross, form.vatRate) : null;
  }, [form.grossPln, form.vatRate]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (def: VoucherDefinitionView) => {
    setEditingId(def.id);
    setForm({
      kind: def.kind,
      serviceId: def.serviceId ?? "",
      name: def.name,
      grossPln: grToPlnInput(def.grossAmountGr),
      vatRate: def.vatRate,
      validityMonths: String(def.validityMonths),
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    const problem = voucherFormError(form);
    if (problem) {
      toast.error(problem);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        kind: form.kind,
        serviceId: form.kind === "service" ? form.serviceId : null,
        name: form.name.trim(),
        grossAmountGr: parsePlnToGr(form.grossPln),
        vatRate: form.vatRate,
        validityMonths: Number(form.validityMonths),
      };
      const res = await mutationFetch(
        editingId ? `/api/vouchers/definitions/${editingId}` : "/api/vouchers/definitions",
        {
          method: editingId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        toast.error(firstDetail(data));
        return;
      }
      const saved = data.data as VoucherDefinitionView;
      setDefinitions((prev) =>
        editingId ? prev.map((d) => (d.id === saved.id ? saved : d)) : [saved, ...prev]
      );
      toast.success(editingId ? "Bon zapisany" : "Bon dodany");
      setDialogOpen(false);
    } catch {
      toast.error("Nie udało się zapisać bonu");
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (def: VoucherDefinitionView, isActive: boolean) => {
    setTogglingId(def.id);
    try {
      const res = await mutationFetch(`/api/vouchers/definitions/${def.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        toast.error(firstDetail(data));
        return;
      }
      const saved = data.data as VoucherDefinitionView;
      setDefinitions((prev) => prev.map((d) => (d.id === saved.id ? saved : d)));
      toast.success(isActive ? "Bon dostępny w ofercie" : "Bon wyłączony");
    } catch {
      toast.error("Nie udało się zmienić bonu");
    } finally {
      setTogglingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <RefreshCw className="mr-2 h-5 w-5 animate-spin" aria-hidden="true" />
        Ładowanie bonów...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-muted-foreground">Nie udało się wczytać bonów.</p>
        <Button variant="outline" onClick={() => void load()}>
          Spróbuj ponownie
        </Button>
      </div>
    );
  }

  return (
    <div id={VOUCHER_OFFER_ANCHOR} className="scroll-mt-4 space-y-4">
      <div className="flex justify-end">
        <Button onClick={openCreate}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          Dodaj bon
        </Button>
      </div>

      {definitions.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <Gift className="mx-auto mb-3 h-10 w-10 text-muted-foreground/40" aria-hidden="true" />
          <p className="text-muted-foreground">
            Nie masz jeszcze bonów. Dodaj bon na kwotę albo na usługę.
          </p>
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Bony w ofercie salonu">
          {definitions.map((def) => (
            <li key={def.id}>
              <Card className={def.isActive ? undefined : "opacity-60"}>
                <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{def.name}</h3>
                      <Badge variant="outline">{KIND_LABELS[def.kind]}</Badge>
                      {!def.isActive && <Badge variant="secondary">Wyłączony</Badge>}
                    </div>
                    {def.kind === "service" && (
                      <p className="text-sm text-muted-foreground">
                        Usługa: {def.serviceName ?? "usunięta z oferty"}
                      </p>
                    )}
                    <PriceLine price={def.price} testId={`price-${def.id}`} />
                    <p className="text-sm text-muted-foreground">
                      VAT {VAT_RATE_LABELS[def.vatRate]} · ważny {def.validityMonths} mies.
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2">
                      <Switch
                        id={`active-${def.id}`}
                        checked={def.isActive}
                        disabled={togglingId === def.id}
                        onCheckedChange={(checked) => void handleToggle(def, checked)}
                        aria-label={`Bon „${def.name}” dostępny w ofercie`}
                      />
                      <Label htmlFor={`active-${def.id}`} className="text-sm">
                        {def.isActive ? "W ofercie" : "Wyłączony"}
                      </Label>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => openEdit(def)} aria-label={`Edytuj bon „${def.name}”`}>
                      <Pencil className="mr-1 h-4 w-4" aria-hidden="true" />
                      Edytuj
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Edytuj bon" : "Nowy bon"}</DialogTitle>
            <DialogDescription>
              Wpisz cenę brutto, czyli tyle, ile zapłaci klientka, i stawkę VAT. Netto i VAT policzymy za Ciebie.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <Label htmlFor="voucher-kind">Rodzaj bonu</Label>
              <Select
                value={form.kind}
                onValueChange={(value) => setForm((f) => ({ ...f, kind: value as VoucherKind, serviceId: "" }))}
              >
                <SelectTrigger id="voucher-kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="amount">{KIND_LABELS.amount}</SelectItem>
                  <SelectItem value="service">{KIND_LABELS.service}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.kind === "service" && (
              <div>
                <Label htmlFor="voucher-service">Usługa</Label>
                <Select value={form.serviceId} onValueChange={(value) => setForm((f) => ({ ...f, serviceId: value }))}>
                  <SelectTrigger id="voucher-service">
                    <SelectValue placeholder={services.length > 0 ? "Wybierz usługę" : "Brak aktywnych usług"} />
                  </SelectTrigger>
                  <SelectContent>
                    {services.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div>
              <Label htmlFor="voucher-name">Nazwa bonu</Label>
              <Input
                id="voucher-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="np. Bon na 200 zł"
                maxLength={VOUCHER_NAME_MAX_LENGTH}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="voucher-gross">Cena brutto (zł)</Label>
                <Input
                  id="voucher-gross"
                  inputMode="decimal"
                  value={form.grossPln}
                  onChange={(e) => setForm((f) => ({ ...f, grossPln: e.target.value }))}
                  placeholder="np. 200,00"
                />
              </div>
              <div>
                <Label htmlFor="voucher-vat">Stawka VAT</Label>
                <Select value={form.vatRate} onValueChange={(value) => setForm((f) => ({ ...f, vatRate: value as VoucherVatRate }))}>
                  <SelectTrigger id="voucher-vat">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {VOUCHER_VAT_RATES.map((rate) => (
                      <SelectItem key={rate} value={rate}>
                        {VAT_RATE_LABELS[rate]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {preview && <PriceLine price={preview} testId="voucher-price-preview" />}

            <div>
              <Label htmlFor="voucher-validity">Ważność (miesiące)</Label>
              <Input
                id="voucher-validity"
                type="number"
                inputMode="numeric"
                min={VOUCHER_MIN_VALIDITY_MONTHS}
                max={VOUCHER_MAX_VALIDITY_MONTHS}
                value={form.validityMonths}
                onChange={(e) => setForm((f) => ({ ...f, validityMonths: e.target.value }))}
              />
              <p className="mt-1 text-sm text-muted-foreground">
                Co najmniej {VOUCHER_MIN_VALIDITY_MONTHS} miesięcy od dnia zakupu.
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>
              Anuluj
            </Button>
            <Button onClick={() => void handleSave()} disabled={saving}>
              {saving ? "Zapisywanie..." : "Zapisz bon"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}