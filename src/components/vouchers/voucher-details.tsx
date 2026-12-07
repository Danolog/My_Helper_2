"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import type { VoucherEventActorKind, VoucherEventKind } from "@/lib/vouchers/constants";
import { formatGr, VAT_RATE_LABELS } from "@/lib/vouchers/money";
import { VOUCHER_REGISTRY_STATE_LABELS } from "@/lib/vouchers/registry";
import {
  VOUCHER_SALE_CHANNEL_BADGES,
  voucherSellerText,
  type VoucherRegistryView,
} from "./voucher-registry-panel";

/**
 * Szczegóły bonu w rejestrze (PR bony 2b, tylko właścicielka): saldo z bazy obok sumy wykorzystań
 * (rozjazd oznaczony), historia zdarzeń i wykorzystań z wizytą. Bez kodu bonu, dedykacji i kont
 * personelu (osoba sprzedająca bez id konta). API: GET /api/vouchers/[id].
 */

export interface VoucherEventDto {
  kind: VoucherEventKind;
  previousValue: string | null;
  newValue: string | null;
  actorKind: VoucherEventActorKind;
  createdAt: string;
}

export interface VoucherRedemptionDto {
  id: string;
  amountGr: number;
  redeemedAt: string;
  appointment: { id: string; startTime: string; status: string } | null;
}

export interface VoucherDetailsDto {
  voucher: VoucherRegistryView;
  events: VoucherEventDto[];
  redemptions: VoucherRedemptionDto[];
}

const DATE_TIME_PL = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Warsaw",
});
const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Warsaw" });

const EVENT_LABELS: Readonly<Record<VoucherEventKind, string>> = {
  issued: "Zamówienie bonu",
  payment_marked: "Wpłata oznaczona",
  validity_extended: "Przedłużenie ważności",
  vat_kind_corrected: "Korekta rodzaju pod VAT",
  cancelled: "Anulowanie",
  code_reissued: "Nowy kod bonu",
  code_sent: "Bon wysłany e-mailem",
  redeemed: "Wykorzystanie",
};

const ACTOR_LABELS: Readonly<Record<VoucherEventActorKind, string>> = {
  staff: "salon",
  buyer: "osoba kupująca",
  system: "system",
};

const VAT_KIND_LABELS = { single_purpose: "jednego przeznaczenia", multi_purpose: "różnego przeznaczenia" } as const;
const APPOINTMENT_CANCELLED = new Set(["cancelled", "no_show"]);

/** Data z wartości zdarzenia (ISO) do wyświetlenia; inny napis bez zmian. */
function eventDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : DATE_PL.format(d);
}

/** Saldo w groszach z wartości zdarzenia `redeemed`. */
function eventGr(value: string | null): string {
  return value && /^[0-9]{1,9}$/.test(value) ? formatGr(Number(value)) : "";
}

/** Opis wartości zdarzenia (bez danych osobowych: zdarzenia ich nie mają). */
export function voucherEventDetail(e: Pick<VoucherEventDto, "kind" | "previousValue" | "newValue">): string {
  switch (e.kind) {
    case "payment_marked":
      return e.newValue ? `ważny do ${eventDate(e.newValue)}` : "";
    case "validity_extended":
      return `z ${eventDate(e.previousValue)} na ${eventDate(e.newValue)}`;
    case "vat_kind_corrected":
      return e.previousValue && e.newValue && e.previousValue in VAT_KIND_LABELS && e.newValue in VAT_KIND_LABELS
        ? `z ${VAT_KIND_LABELS[e.previousValue as keyof typeof VAT_KIND_LABELS]} na ${VAT_KIND_LABELS[e.newValue as keyof typeof VAT_KIND_LABELS]}`
        : "";
    case "redeemed":
      return `saldo ${eventGr(e.previousValue)} → ${eventGr(e.newValue)}`;
    default:
      return "";
  }
}

export function VoucherDetails({ voucherId }: { voucherId: string }) {
  const [details, setDetails] = useState<VoucherDetailsDto | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    // Komponent montuje się przy rozwinięciu jednego bonu, więc stan startowy jest już pusty.
    const controller = new AbortController();
    fetch(`/api/vouchers/${voucherId}`, { signal: controller.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error("details");
        setDetails(json.data as VoucherDetailsDto);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [voucherId]);

  if (error) return <p role="alert">Nie udało się pobrać szczegółów bonu.</p>;
  if (!details) return <p className="text-muted-foreground">Ładowanie szczegółów…</p>;

  const v = details.voucher;
  return (
    <div className="space-y-4 text-sm" data-testid={`voucher-details-${v.id}`}>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
        <div>
          <dt className="inline text-muted-foreground">Stan: </dt>
          <dd className="inline">{VOUCHER_REGISTRY_STATE_LABELS[v.state]}</dd>
        </div>
        <div>
          <dt className="inline text-muted-foreground">Źródło: </dt>
          <dd className="inline">{VOUCHER_SALE_CHANNEL_BADGES[v.saleChannel]}</dd>
        </div>
        {v.seller ? (
          <div>
            <dt className="inline text-muted-foreground">Osoba sprzedająca: </dt>
            <dd className="inline">{voucherSellerText(v.seller)}</dd>
          </div>
        ) : null}
        <div>
          <dt className="inline text-muted-foreground">Rodzaj pod VAT: </dt>
          <dd className="inline">
            {VAT_KIND_LABELS[v.vatKind]}, stawka {VAT_RATE_LABELS[v.vatRate]}
          </dd>
        </div>
        <div>
          <dt className="inline text-muted-foreground">Wartość: </dt>
          <dd className="inline">
            netto {formatGr(v.netValueGr)}, brutto {formatGr(v.initialValueGr)}
          </dd>
        </div>
        <div>
          <dt className="inline text-muted-foreground">Saldo: </dt>
          <dd className="inline">
            {formatGr(v.balanceGr)} (wykorzystano {formatGr(v.redeemedGr)})
          </dd>
        </div>
        {v.validUntil ? (
          <div>
            <dt className="inline text-muted-foreground">Ważny do: </dt>
            <dd className="inline">{DATE_PL.format(new Date(v.validUntil))}</dd>
          </div>
        ) : null}
      </dl>
      {v.balanceMismatch ? (
        <p role="alert" className="font-medium text-destructive" data-testid="voucher-balance-mismatch">
          Saldo bonu nie zgadza się z sumą wykorzystań. Nie realizuj bonu i skontaktuj się z pomocą MyHelper.
        </p>
      ) : null}

      <section aria-label="Wykorzystania" className="space-y-1">
        <h4 className="font-medium">Wykorzystania ({details.redemptions.length})</h4>
        {details.redemptions.length === 0 ? (
          <p className="text-muted-foreground">Bon nie był jeszcze wykorzystany.</p>
        ) : (
          <ul className="space-y-1">
            {details.redemptions.map((r) => (
              <li key={r.id}>
                {DATE_TIME_PL.format(new Date(r.redeemedAt))}: {formatGr(r.amountGr)}
                {r.appointment ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · wizyta {DATE_TIME_PL.format(new Date(r.appointment.startTime))}
                    {APPOINTMENT_CANCELLED.has(r.appointment.status) ? " (wizyta odwołana)" : ""}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Historia bonu" className="space-y-1">
        <h4 className="font-medium">Historia</h4>
        <ol className="space-y-1">
          {details.events.map((e, i) => {
            const detail = voucherEventDetail(e);
            return (
              <li key={`${e.createdAt}-${i}`} className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{DATE_TIME_PL.format(new Date(e.createdAt))}</span>
                <span>{EVENT_LABELS[e.kind]}</span>
                {detail ? <span className="text-muted-foreground">{detail}</span> : null}
                <Badge variant="secondary">{ACTOR_LABELS[e.actorKind]}</Badge>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
