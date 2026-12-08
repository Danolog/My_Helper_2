"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Copy, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mutationFetch } from "@/lib/api-client";
import {
  BLIK_CONSENT_VERSION_STALE,
  BLIK_PRIVACY_POLICY_HREF,
  BLIK_SETTINGS_NOT_AVAILABLE,
} from "@/lib/blik-consent";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE, usePublicAppOrigin } from "@/lib/public-app-origin";
import {
  VOUCHER_BLIK_CONSENT_LABEL,
  VOUCHER_BLIK_CONSENT_SENTENCES,
  VOUCHER_BLIK_CONSENT_VERSION,
} from "@/lib/vouchers/sale-texts";
import { VOUCHER_SELLER_FIELD_LABELS, type VoucherSellerField } from "@/lib/vouchers/seller-data";

/**
 * Numer BLIK do wpłat za bony (PR bony 1b-ii, tylko właściciel), osobny od numeru zadatków.
 * Bez numeru sprzedaż bonów online jest wyłączona. Numer to dane osobowe właściciela: pole bez
 * atrybutu `name`, toasty bez numeru. API: GET/PUT /api/vouchers/settings.
 * Pod zdaniami potwierdzenia link do polityki prywatności (miejsce zbierania numeru, art. 13 RODO),
 * jak na karcie zadatków: tylko gdy `BLIK_PRIVACY_POLICY_HREF` wskazuje opublikowaną politykę.
 *
 * Nad numerem karta „Co jest potrzebne do sprzedaży online”: lista warunków z `sale` (serwer liczy
 * ją tymi samymi funkcjami co „Kup bon” i przyjęcie zamówienia), przy każdym braku link do miejsca,
 * gdzie się go uzupełnia. „Włączona” i link „Kup bon” z kopiowaniem tylko przy komplecie.
 * Brak pełnej nazwy firmy (`legalName` w `sellerFields`) dostaje osobny baner nad listą: pole doszło
 * po starcie sprzedaży, więc salon, który już sprzedawał, musi zobaczyć, dlaczego sprzedaż stanęła.
 */

const API_URL = "/api/vouchers/settings";

/** Kotwica pola numeru BLIK (link z listy warunków). */
const BLIK_PHONE_INPUT_ID = "voucher-blik-phone";
/** Kotwica sekcji oferty bonów w `VoucherDefinitionsManager`. */
export const VOUCHER_OFFER_ANCHOR = "oferta-bonow";
const SALON_DATA_HREF = "/dashboard/settings/salon";
/** Kotwica pola „Pełna nazwa firmy” w Dane salonu. */
const LEGAL_NAME_HREF = `${SALON_DATA_HREF}#salon-legal-name`;
const PRIVACY_NOTICE_HREF = `${SALON_DATA_HREF}#salon-privacy-notice-url`;
const SUBSCRIPTION_HREF = "/dashboard/subscription";
const COPIED_FEEDBACK_MS = 2000;

type SaleRequirement = "blik" | "privacy_notice" | "active_offer" | "seller_data";
type SaleBlock = "demo_salon" | "online_sale_closed" | "module_disabled" | "read_only";

/** Stan sprzedaży online z GET/PUT /api/vouchers/settings. */
export interface VoucherSaleStatus {
  enabled: boolean;
  blockedBy: SaleBlock | null;
  missing: SaleRequirement[];
  sellerFields: VoucherSellerField[];
  salePath: string;
}

interface Settings {
  blikPhone: string | null;
  consentCurrent: boolean;
  saveAvailable: boolean;
  sale: VoucherSaleStatus;
}

interface RequirementView {
  key: SaleRequirement;
  label: string;
  /** Opis braku; dostaje stan, bo numer może być zapisany, ale potwierdzony w starej wersji. */
  missingText: (sale: VoucherSaleStatus, settings: Settings) => string;
  href: string;
  linkText: string;
}

const REQUIREMENTS: readonly RequirementView[] = [
  {
    key: "blik",
    label: "Numer BLIK do wpłat zapisany i potwierdzony",
    missingText: (_sale, settings) =>
      settings.blikPhone
        ? "Treść potwierdzenia numeru się zmieniła. Potwierdź numer ponownie."
        : "Zapisz numer BLIK, na który osoby kupujące wpłacają za bon.",
    href: `#${BLIK_PHONE_INPUT_ID}`,
    linkText: "Przejdź do numeru BLIK",
  },
  {
    key: "privacy_notice",
    label: "Adres klauzuli RODO salonu (https://)",
    missingText: () => "Podaj adres informacji o przetwarzaniu danych w Dane salonu.",
    href: PRIVACY_NOTICE_HREF,
    linkText: "Uzupełnij w Dane salonu",
  },
  {
    key: "active_offer",
    label: "Co najmniej jeden bon „W ofercie”",
    missingText: () => "Dodaj bon albo włącz istniejący w ofercie bonów.",
    href: `#${VOUCHER_OFFER_ANCHOR}`,
    linkText: "Przejdź do oferty bonów",
  },
  {
    key: "seller_data",
    label: "Dane sprzedawcy: nazwa salonu, pełna nazwa firmy, adres, NIP i e-mail",
    missingText: (sale) =>
      `Brakuje: ${sale.sellerFields.map((f) => VOUCHER_SELLER_FIELD_LABELS[f]).join(", ") || "danych salonu"}.`,
    href: SALON_DATA_HREF,
    linkText: "Uzupełnij w Dane salonu",
  },
];

const BLOCK_MESSAGES: Readonly<Record<SaleBlock, string>> = {
  demo_salon: "To salon demonstracyjny. Sprzedaż bonów online jest w nim wyłączona.",
  online_sale_closed: "Sprzedaż bonów online nie jest jeszcze dostępna w MyHelper.",
  module_disabled: "Moduł „Bony podarunkowe” jest wyłączony.",
  read_only: "Salon ma teraz dostęp tylko do odczytu, więc sprzedaż bonów online jest wstrzymana.",
};

function SaleLink({ salePath }: { salePath: string }) {
  // undefined na serwerze i przy hydratacji, null = brak poprawnego adresu publicznego.
  const origin = usePublicAppOrigin();
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  if (origin === undefined) return null;
  if (origin === null) return <p className="text-muted-foreground">{PUBLIC_LINK_UNAVAILABLE_MESSAGE}</p>;
  const url = `${origin}${salePath}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success("Skopiowano");
    } catch {
      // Brak schowka (np. stara przeglądarka albo http): zaznaczamy link do ręcznego skopiowania.
      inputRef.current?.focus();
      inputRef.current?.select();
      toast.error("Nie udało się skopiować. Link jest zaznaczony, skopiuj go ręcznie.");
    }
  };

  return (
    <div className="space-y-1" data-testid="voucher-sale-link">
      <Label htmlFor="voucher-sale-link-url">Link „Kup bon” do udostępnienia</Label>
      <div className="flex gap-2">
        <Input id="voucher-sale-link-url" ref={inputRef} readOnly value={url} onFocus={(e) => e.target.select()} />
        <Button type="button" variant="outline" onClick={() => void handleCopy()}>
          <Copy className="mr-1 h-4 w-4" aria-hidden="true" />
          {copied ? "Skopiowano" : "Kopiuj"}
        </Button>
      </div>
      <p className="text-muted-foreground">
        Wyślij go klientom albo dodaj do profilu w mediach społecznościowych. Pod tym adresem można kupić bon.
      </p>
    </div>
  );
}

/** Baner nad listą: bez pełnej nazwy firmy nowa sprzedaż bonów (online i w salonie) stoi. */
function LegalNameBanner() {
  return (
    <div role="status" data-testid="voucher-legal-name-banner" className="rounded-md border border-destructive/50 bg-destructive/5 p-4 text-sm">
      <p className="font-medium">Uzupełnij pełną nazwę firmy, aby wznowić sprzedaż bonów.</p>
      <p className="text-muted-foreground">
        Bez niej nie sprzedasz nowego bonu ani online, ani w salonie. Wydane bony można dalej realizować.{" "}
        <Link href={LEGAL_NAME_HREF} className="text-primary underline">
          Uzupełnij w Dane salonu
        </Link>
      </p>
    </div>
  );
}

function SaleChecklist({ settings }: { settings: Settings }) {
  const { sale } = settings;
  return (
    <Card data-testid="voucher-sale-checklist">
      <CardHeader>
        <CardTitle>Co jest potrzebne do sprzedaży online</CardTitle>
        <CardDescription data-testid="voucher-sale-status">
          {sale.enabled
            ? "Sprzedaż bonów online jest włączona."
            : "Sprzedaż bonów online jest wyłączona. Uzupełnij brakujące elementy."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {sale.blockedBy && (
          <p role="status" data-testid="voucher-sale-blocked">
            {BLOCK_MESSAGES[sale.blockedBy]}
            {sale.blockedBy === "read_only" && (
              <>
                {" "}
                <Link href={SUBSCRIPTION_HREF} className="text-primary underline">
                  Przejdź do subskrypcji
                </Link>
              </>
            )}
          </p>
        )}
        <ul className="space-y-2">
          {REQUIREMENTS.map((req) => {
            const missing = sale.missing.includes(req.key);
            return (
              <li key={req.key} className="flex items-start gap-2" data-testid={`voucher-sale-req-${req.key}`} data-done={!missing}>
                {missing ? (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                )}
                <div>
                  <p>
                    <span className="sr-only">{missing ? "Brak: " : "Gotowe: "}</span>
                    {req.label}
                  </p>
                  {missing && (
                    <p className="text-muted-foreground">
                      {req.missingText(sale, settings)}{" "}
                      <Link href={req.href} className="text-primary underline">
                        {req.linkText}
                      </Link>
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {sale.enabled && <SaleLink salePath={sale.salePath} />}
      </CardContent>
    </Card>
  );
}

export function VoucherBlikSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const apply = useCallback((data: Settings) => {
    setSettings(data);
    setPhone(data.blikPhone ?? "");
    setConsent(false);
    setError(null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(API_URL, { signal: controller.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error("load");
        apply(json.data as Settings);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, [apply]);

  async function put(body: Record<string, unknown>, success: string) {
    setSaving(true);
    setError(null);
    try {
      const res = await mutationFetch(API_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        apply(json.data as Settings);
        toast.success(success);
        return;
      }
      if (res.status === 409 && json?.code === BLIK_CONSENT_VERSION_STALE) {
        setError("Treść potwierdzenia została zaktualizowana. Odśwież stronę.");
      } else if (res.status === 409 && json?.code === BLIK_SETTINGS_NOT_AVAILABLE) {
        setError("Numer BLIK będzie można zapisać po publikacji polityki prywatności.");
      } else {
        const detail = json?.details ? (Object.values(json.details)[0] as string | undefined) : undefined;
        setError(detail ?? json?.error ?? "Nie udało się zapisać numeru BLIK.");
      }
    } catch {
      setError("Brak połączenia. Spróbuj ponownie.");
    } finally {
      setSaving(false);
    }
  }

  if (loadError) return <p role="alert">Nie udało się pobrać ustawień sprzedaży bonów.</p>;
  if (!settings) return <p className="text-muted-foreground">Ładowanie…</p>;

  return (
    <>
      {settings.sale.sellerFields.includes("legalName") && <LegalNameBanner />}
      <SaleChecklist settings={settings} />
      <Card data-testid="voucher-blik-settings">
        <CardHeader>
          <CardTitle>Sprzedaż bonów online: numer BLIK</CardTitle>
          <CardDescription>
            {settings.blikPhone && settings.consentCurrent
              ? "Numer BLIK do wpłat za bony jest zapisany."
              : "Bez numeru BLIK sprzedaż bonów online jest wyłączona."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <ul className="list-disc space-y-1 pl-5">
            {VOUCHER_BLIK_CONSENT_SENTENCES.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          {BLIK_PRIVACY_POLICY_HREF !== null && (
            <p>
              <a href={BLIK_PRIVACY_POLICY_HREF} className="text-primary underline">
                Polityka prywatności
              </a>
            </p>
          )}
          {!settings.saveAvailable && (
            <p role="status" data-testid="voucher-blik-closed">
              Numer BLIK będzie można zapisać po publikacji polityki prywatności.
            </p>
          )}
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!consent || phone.trim() === "" || saving) return;
              void put(
                { blikPhone: phone, consent: true, consentVersion: VOUCHER_BLIK_CONSENT_VERSION },
                "Numer BLIK do bonów zapisany."
              );
            }}
          >
            <div className="space-y-1">
              <Label htmlFor={BLIK_PHONE_INPUT_ID}>Numer telefonu BLIK</Label>
              <Input
                id={BLIK_PHONE_INPUT_ID}
                className="scroll-mt-4"
                type="tel"
                autoComplete="off"
                value={phone}
                disabled={!settings.saveAvailable}
                onChange={(e) => setPhone(e.target.value)}
              />
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="voucher-blik-consent"
                checked={consent}
                disabled={!settings.saveAvailable}
                onCheckedChange={(v) => setConsent(v === true)}
              />
              <Label htmlFor="voucher-blik-consent" className="font-normal leading-snug">
                {VOUCHER_BLIK_CONSENT_LABEL}
              </Label>
            </div>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <Button type="submit" disabled={!settings.saveAvailable || !consent || phone.trim() === "" || saving}>
                Zapisz numer
              </Button>
              {settings.blikPhone && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => void put({ blikPhone: null }, "Numer BLIK do bonów usunięty.")}
                >
                  Usuń numer
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </>
  );
}
