"use client";

import { useEffect, useState } from "react";
import { Gift } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mutationFetch } from "@/lib/api-client";
import type { VoucherKind, VoucherVatKind } from "@/lib/vouchers/constants";
import { formatGr } from "@/lib/vouchers/money";
import {
  VOUCHER_BUYER_EMAIL_MAX_LENGTH,
  VOUCHER_BUYER_NAME_MAX_LENGTH,
  VOUCHER_DEDICATION_MAX_LENGTH,
  VOUCHER_RECIPIENT_NAME_MAX_LENGTH,
} from "@/lib/vouchers/order-schema";
import { voucherPreContractInfo, voucherSellerSentence, voucherValueNote } from "@/lib/vouchers/sale-texts";

/**
 * Publiczny formularz zamówienia bonu podarunkowego (PR bony 1b-ii), strona
 * `/salons/[id]/vouchers`. Przed zamówieniem kupująca widzi dane salonu (sprzedawcy), zdanie
 * o stronie umowy, informacje o płatności, ważności, odstąpieniu i klauzulę salonu (Ryan,
 * warunek 1b pkt 5). Bon różnego przeznaczenia: tylko kwota brutto jako wartość, bez VAT.
 * Po zamówieniu: dane przelewu BLIK (numer, odbiorca, kwota, tytuł).
 * API: GET/POST `/api/salons/[id]/vouchers`.
 */

export interface VoucherOfferView {
  id: string;
  name: string;
  kind: VoucherKind;
  serviceName: string | null;
  grossGr: number;
  vatKind: VoucherVatKind;
  validityMonths: number;
}

export interface VoucherSellerView {
  name: string;
  /** Pełna nazwa firmy: strona umowy w informacji przed zamówieniem (art. 12 ust. 1 pkt 2 u.p.k.). */
  legalName: string;
  address: string;
  nip: string;
  email: string;
  phone: string | null;
  privacyNoticeUrl: string | null;
}

type OfferState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "unavailable"; demo: boolean }
  | { kind: "ready"; seller: VoucherSellerView; definitions: VoucherOfferView[] };

interface OrderResult {
  title: string;
  amountGr: number;
  vatKind: VoucherVatKind;
  blik: { phone: string; recipient: string; title: string };
  emailSent: boolean;
}

const DEMO_MESSAGE = "To salon demonstracyjny z przykładowymi danymi. Sprzedaż bonów jest w nim wyłączona.";
const UNAVAILABLE_MESSAGE = "Ten salon nie sprzedaje teraz bonów online. Zapytaj o bon w salonie.";

function firstError(data: { details?: Record<string, string>; error?: string } | null): string {
  const detail = data?.details ? Object.values(data.details)[0] : undefined;
  return detail ?? data?.error ?? "Nie udało się złożyć zamówienia. Spróbuj ponownie.";
}

function ValueLine({ grossGr, vatKind }: { grossGr: number; vatKind: VoucherVatKind }) {
  const note = voucherValueNote(vatKind);
  return (
    <span>
      {formatGr(grossGr)}
      {note && <span className="text-muted-foreground"> ({note})</span>}
    </span>
  );
}

export function VoucherOrderForm({ salonId }: { salonId: string }) {
  const [offer, setOffer] = useState<OfferState>({ kind: "loading" });
  const [definitionId, setDefinitionId] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [dedication, setDedication] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OrderResult | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/salons/${salonId}/vouchers`, { signal: controller.signal });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          setOffer({ kind: "error" });
          return;
        }
        if (!json.data.available) {
          setOffer({ kind: "unavailable", demo: json.data.reason === "DEMO_SALON" });
          return;
        }
        const definitions = json.data.definitions as VoucherOfferView[];
        setOffer({ kind: "ready", seller: json.data.seller as VoucherSellerView, definitions });
        if (definitions.length === 1) setDefinitionId(definitions[0]!.id);
      } catch {
        if (!controller.signal.aborted) setOffer({ kind: "error" });
      }
    })();
    return () => controller.abort();
  }, [salonId]);

  if (offer.kind === "loading") {
    return <p className="text-muted-foreground" role="status">Ładowanie oferty bonów…</p>;
  }
  if (offer.kind === "error") {
    return <p role="alert">Nie udało się pobrać oferty bonów. Odśwież stronę.</p>;
  }
  if (offer.kind === "unavailable" || offer.definitions.length === 0) {
    return (
      <p role="status" data-testid="voucher-sale-unavailable">
        {offer.kind === "unavailable" && offer.demo ? DEMO_MESSAGE : UNAVAILABLE_MESSAGE}
      </p>
    );
  }

  const { seller, definitions } = offer;
  const selected = definitions.find((d) => d.id === definitionId) ?? null;

  if (result) {
    return (
      <Card data-testid="voucher-order-done">
        <CardContent className="space-y-4 p-6">
          <h2 className="text-xl font-semibold">Zamówienie przyjęte</h2>
          <p>
            Bon „{result.title}”, wartość <ValueLine grossGr={result.amountGr} vatKind={result.vatKind} />.
          </p>
          <p>Wpłać kwotę przelewem BLIK na telefon salonu:</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="voucher-blik">
            <dt className="text-muted-foreground">Numer telefonu</dt>
            <dd className="font-semibold">{result.blik.phone}</dd>
            <dt className="text-muted-foreground">Odbiorca</dt>
            <dd>{result.blik.recipient}</dd>
            <dt className="text-muted-foreground">Kwota</dt>
            <dd>{formatGr(result.amountGr)}</dd>
            <dt className="text-muted-foreground">Tytuł przelewu</dt>
            <dd className="font-semibold">{result.blik.title}</dd>
          </dl>
          <p className="text-sm text-muted-foreground">
            {result.emailSent
              ? "Te dane wysłaliśmy też e-mailem. Bon w PDF dostaniesz e-mailem, gdy salon potwierdzi wpłatę."
              : "Nie udało się wysłać e-maila z potwierdzeniem: zapisz te dane. Bon w PDF dostaniesz e-mailem, gdy salon potwierdzi wpłatę."}
          </p>
        </CardContent>
      </Card>
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!selected) {
      setError("Wybierz bon");
      return;
    }
    if (!acceptTerms) {
      setError("Potwierdź, że znasz informacje o zamówieniu");
      return;
    }
    setSubmitting(true);
    try {
      const res = await mutationFetch(`/api/salons/${salonId}/vouchers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ definitionId: selected.id, buyerName, buyerEmail, recipientName, dedication, acceptTerms }),
      });
      const json = await res.json().catch(() => null);
      if (res.status === 201 && json?.success) {
        setResult(json.data as OrderResult);
        return;
      }
      setError(firstError(json));
    } catch {
      setError("Brak połączenia. Spróbuj ponownie.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate data-testid="voucher-order-form">
      <section aria-labelledby="voucher-seller" className="rounded-lg border p-4 text-sm" data-testid="voucher-seller">
        <h2 id="voucher-seller" className="mb-2 font-semibold">Sprzedawca</h2>
        <p className="mb-2">{voucherSellerSentence(seller.legalName)}</p>
        <p>{seller.legalName}</p>
        <p>{seller.address}</p>
        <p>NIP: {seller.nip}</p>
        <p>E-mail: {seller.email}</p>
        {seller.phone && <p>Telefon: {seller.phone}</p>}
      </section>

      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold">Wybierz bon</legend>
        {definitions.map((d) => (
          <label
            key={d.id}
            className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:checked]:border-primary"
          >
            <input
              type="radio"
              name="definitionId"
              value={d.id}
              checked={definitionId === d.id}
              onChange={() => setDefinitionId(d.id)}
              className="mt-1"
            />
            <span>
              <span className="block font-medium">{d.name}</span>
              {d.serviceName && <span className="block text-sm text-muted-foreground">Usługa: {d.serviceName}</span>}
              <span className="block text-sm">
                Wartość: <ValueLine grossGr={d.grossGr} vatKind={d.vatKind} />
              </span>
              <span className="block text-sm text-muted-foreground">Ważny {d.validityMonths} miesięcy od wpłaty</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="voucher-buyer-name">Twoje imię i nazwisko</Label>
          <Input
            id="voucher-buyer-name"
            value={buyerName}
            maxLength={VOUCHER_BUYER_NAME_MAX_LENGTH}
            autoComplete="name"
            onChange={(e) => setBuyerName(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="voucher-buyer-email">Twój e-mail</Label>
          <Input
            id="voucher-buyer-email"
            type="email"
            value={buyerEmail}
            maxLength={VOUCHER_BUYER_EMAIL_MAX_LENGTH}
            autoComplete="email"
            onChange={(e) => setBuyerEmail(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="voucher-recipient">Imię osoby obdarowanej (opcjonalnie)</Label>
          <Input
            id="voucher-recipient"
            value={recipientName}
            maxLength={VOUCHER_RECIPIENT_NAME_MAX_LENGTH}
            onChange={(e) => setRecipientName(e.target.value)}
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="voucher-dedication">Dedykacja na bonie (opcjonalnie)</Label>
        <Textarea
          id="voucher-dedication"
          value={dedication}
          maxLength={VOUCHER_DEDICATION_MAX_LENGTH}
          onChange={(e) => setDedication(e.target.value)}
          rows={3}
        />
      </div>

      <section aria-labelledby="voucher-info" className="rounded-lg bg-muted p-4 text-sm" data-testid="voucher-pre-contract">
        <h2 id="voucher-info" className="mb-2 font-semibold">Zanim zamówisz</h2>
        {selected && (
          <p className="mb-2">
            Zamawiasz bon „{selected.name}” u {seller.name} za <ValueLine grossGr={selected.grossGr} vatKind={selected.vatKind} />.
          </p>
        )}
        <ul className="list-disc space-y-1 pl-5">
          {voucherPreContractInfo(selected?.validityMonths ?? definitions[0]!.validityMonths).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {seller.privacyNoticeUrl && (
          <p className="mt-2">
            <a href={seller.privacyNoticeUrl} target="_blank" rel="noopener noreferrer" className="underline">
              Jak salon przetwarza Twoje dane
            </a>
          </p>
        )}
      </section>

      <div className="flex items-start gap-2">
        <Checkbox
          id="voucher-accept"
          checked={acceptTerms}
          onCheckedChange={(v) => setAcceptTerms(v === true)}
        />
        <Label htmlFor="voucher-accept" className="font-normal leading-snug">
          Znam dane sprzedawcy i informacje o zamówieniu, płatności i odstąpieniu od umowy.
        </Label>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive" data-testid="voucher-order-error">
          {error}
        </p>
      )}

      <Button type="submit" size="lg" disabled={submitting} className="w-full sm:w-auto">
        <Gift aria-hidden="true" />
        {submitting ? "Wysyłanie…" : "Zamawiam i płacę BLIK-iem"}
      </Button>
    </form>
  );
}
