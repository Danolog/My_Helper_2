"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Download, Gift, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { mutationFetch } from "@/lib/api-client";
import type { VoucherKind, VoucherStatus } from "@/lib/vouchers/constants";
import { formatGr } from "@/lib/vouchers/money";
import {
  VOUCHER_BUYER_EMAIL_MAX_LENGTH,
  VOUCHER_BUYER_NAME_MAX_LENGTH,
  VOUCHER_DEDICATION_MAX_LENGTH,
  VOUCHER_RECIPIENT_NAME_MAX_LENGTH,
} from "@/lib/vouchers/order-schema";

/**
 * Sprzedaż bonu przy ladzie (zapłata w salonie, poza aplikacją): POST /api/vouchers/sell. Tylko rola
 * z `VOUCHER_PANEL_ROLES.sellInSalon` i właściciel (bramkę stawia strona, trasa sprawdza to samo).
 *
 * Klucz żądania (`Idempotency-Key`): jeden na jedną sprzedaż w formularzu. Nowy powstaje przy otwarciu
 * formularza, po jego wyczyszczeniu i dopiero po udanej sprzedaży. Przy 409 RETRY, 429, 5xx i braku
 * połączenia „Spróbuj ponownie” wysyła ten sam klucz, więc powtórka nie sprzeda drugiego bonu, tylko
 * odda pierwszy (`replayed: true`, bez PDF, bo kod istnieje jawnie tylko raz).
 *
 * PDF z kodem żyje wyłącznie w pamięci komponentu: „Pobierz PDF / Drukuj” robi Blob i adres
 * `blob:`, który jest zwalniany po pobraniu i przy odmontowaniu. Odpowiedź nie trafia do odzyskiwania
 * formularza, localStorage, sessionStorage, adresu strony, konsoli ani toastów.
 *
 * Przy e-mailu osoby kupującej panel przypomina o obowiązku informacyjnym salonu, a gdy salon nie
 * podał adresu informacji o przetwarzaniu danych (`sale.missing` z GET /api/vouchers/settings), ostrzega,
 * że e-mail pójdzie bez niej.
 */

interface SellDefinition {
  id: string;
  kind: VoucherKind;
  name: string;
  serviceName: string | null;
  grossAmountGr: number;
  validityMonths: number;
  isActive: boolean;
}

/** Powód braku e-maila z odpowiedzi trasy (`InSalonEmailSkipReason`). */
export type VoucherSellEmailSkipReason =
  | "not_requested"
  | "demo_salon"
  | "salon_daily_limit"
  | "not_found"
  | "invalid_state"
  | "seller_data_missing"
  | "recipient_limit"
  | "send_failed"
  | "code_superseded"
  | "error";

export const VOUCHER_SELL_EMAIL_SKIP_TEXTS: Record<VoucherSellEmailSkipReason, string> = {
  not_requested: "Wysyłki e-mailem nie zaznaczono.",
  demo_salon: "W salonie demonstracyjnym e-maile z bonami nie są wysyłane.",
  salon_daily_limit: "Salon wysłał dziś już najwięcej e-maili z bonami, ile można.",
  not_found: "Nie udało się przygotować e-maila z bonem.",
  invalid_state: "Nie udało się przygotować e-maila z bonem.",
  seller_data_missing: "Na bonie brakuje danych salonu (nazwa salonu, pełna nazwa firmy, adres, NIP, e-mail), więc e-mail nie wyszedł.",
  recipient_limit: "Na ten adres wysłano niedawno zbyt wiele bonów.",
  send_failed: "Poczta nie przyjęła wiadomości.",
  code_superseded: "Kod bonu zmienił się w trakcie wysyłki.",
  error: "Nie udało się sprawdzić warunków wysyłki, więc e-mail nie wyszedł.",
};

const STATUS_LABELS: Record<VoucherStatus, string> = {
  pending_payment: "Czeka na wpłatę",
  active: "Aktywny",
  used: "Wykorzystany",
  expired: "Przeterminowany",
  cancelled: "Anulowany",
};

const DATE_PL = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric" });
const SALON_DATA_HREF = "/dashboard/settings/salon";
const PRIVACY_NOTICE_HREF = `${SALON_DATA_HREF}#salon-privacy-notice-url`;
const REGISTRY_HREF = "/dashboard/settings/vouchers/registry";
/** Czas na rozpoczęcie pobierania, zanim adres `blob:` zostanie zwolniony. */
const OBJECT_URL_TTL_MS = 1000;

interface SellResult {
  status: VoucherStatus;
  validUntil: string | null;
  replayed: boolean;
  emailSent: boolean;
  emailSkipReason: VoucherSellEmailSkipReason | null;
  pdf: { fileName: string; contentBase64: string } | null;
  /** Adres, na który poszedł e-mail (z formularza w chwili sprzedaży). */
  sentTo: string | null;
}

interface SellError {
  message: string;
  /** Ten sam klucz: powtórka bezpieczna (409 RETRY, 429, 5xx, brak połączenia). */
  retry: boolean;
  /** Klucz już sprzedał inny bon: tylko wyczyszczenie formularza (nowy klucz). */
  clear: boolean;
  link?: { href: string; text: string };
}

type ErrorJson = { code?: string; error?: string; details?: Record<string, string> } | null;

function errorFor(status: number, json: ErrorJson): SellError {
  const plain = (message: string, extra: Partial<SellError> = {}): SellError => ({ message, retry: false, clear: false, ...extra });
  if (status === 400) {
    const detail = json?.details ? Object.values(json.details)[0] : undefined;
    return plain(detail ?? json?.error ?? "Sprawdź dane w formularzu.");
  }
  if (status === 401) return plain("Sesja wygasła. Zaloguj się ponownie.");
  if (status === 403) return plain(json?.error ?? "Nie masz uprawnień do sprzedaży bonów.");
  if (status === 404) return plain("Tego bonu nie ma już w ofercie salonu. Lista bonów została odświeżona.");
  if (status === 409) {
    if (json?.code === "RETRY") {
      return plain("Sprzedaż tego bonu jeszcze trwa. Spróbuj ponownie za chwilę.", { retry: true });
    }
    if (json?.code === "IDEMPOTENCY_KEY_REUSED") {
      return plain(
        "Wcześniejsza próba z tego formularza sprzedała już bon (inny niż wybrany teraz). Sprawdź go w rejestrze bonów, a jeśli trzeba sprzedać kolejny, wyczyść formularz.",
        { clear: true, link: { href: REGISTRY_HREF, text: "Otwórz rejestr bonów" } }
      );
    }
    if (json?.code === "VOUCHER_SELLER_DATA_MISSING") {
      return plain(json.error ?? "Uzupełnij dane salonu na bonie.", { link: { href: SALON_DATA_HREF, text: "Uzupełnij w Dane salonu" } });
    }
    return plain(json?.error ?? "Tego bonu nie można teraz sprzedać.");
  }
  if (status === 429) return plain("Za dużo sprzedaży naraz. Spróbuj ponownie za chwilę.", { retry: true });
  return plain("Nie udało się sprzedać bonu. Spróbuj ponownie: powtórka nie sprzeda drugiego bonu.", { retry: true });
}

function definitionLabel(d: SellDefinition): string {
  const what = d.kind === "service" && d.serviceName ? `${d.name} (${d.serviceName})` : d.name;
  return `${what} · ${formatGr(d.grossAmountGr)}`;
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function VoucherSellPanel() {
  const [definitions, setDefinitions] = useState<SellDefinition[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [privacyNoticeMissing, setPrivacyNoticeMissing] = useState(false);

  const [definitionId, setDefinitionId] = useState("");
  const [buyerName, setBuyerName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [dedication, setDedication] = useState("");
  const [sendEmail, setSendEmail] = useState(false);

  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<SellError | null>(null);
  const [result, setResult] = useState<SellResult | null>(null);

  const objectUrlRef = useRef<string | null>(null);
  const revokeTimerRef = useRef<number | null>(null);

  const revokePdfUrl = useCallback(() => {
    if (revokeTimerRef.current !== null) {
      window.clearTimeout(revokeTimerRef.current);
      revokeTimerRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  useEffect(() => revokePdfUrl, [revokePdfUrl]);

  const loadDefinitions = useCallback(async (signal?: AbortSignal) => {
    setLoadError(false);
    try {
      const res = await fetch("/api/vouchers/definitions", { signal: signal ?? null });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !Array.isArray(json.data)) throw new Error("load");
      const active = (json.data as SellDefinition[]).filter((d) => d.isActive);
      setDefinitions(active);
      setDefinitionId((current) => (active.some((d) => d.id === current) ? current : ""));
    } catch (e) {
      if ((e as { name?: string }).name === "AbortError") return;
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadDefinitions(controller.signal);
    // Brak adresu informacji o danych: lista warunków sprzedaży z ustawień bonów. Błąd odczytu nie
    // blokuje sprzedaży (przypomnienie o obowiązku informacyjnym i tak się pokazuje).
    fetch("/api/vouchers/settings", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { success?: boolean; data?: { sale?: { missing?: string[] } } } | null) => {
        if (json?.success) setPrivacyNoticeMissing(json.data?.sale?.missing?.includes("privacy_notice") ?? false);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [loadDefinitions]);

  const emailFilled = buyerEmail.trim() !== "";
  const emailRequested = sendEmail && emailFilled;

  function clearForm() {
    setDefinitionId("");
    setBuyerName("");
    setBuyerEmail("");
    setRecipientName("");
    setDedication("");
    setSendEmail(false);
    setError(null);
    setRequestKey(crypto.randomUUID());
  }

  function startNextSale() {
    revokePdfUrl();
    setResult(null);
    clearForm();
  }

  async function sell() {
    if (submitting || !definitionId) return;
    setSubmitting(true);
    setError(null);
    const sentTo = emailRequested ? buyerEmail.trim() : null;
    let res: Response;
    try {
      res = await mutationFetch("/api/vouchers/sell", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey },
        body: JSON.stringify({
          definitionId,
          buyerName,
          buyerEmail,
          recipientName,
          dedication,
          sendEmail: emailRequested,
        }),
      });
    } catch {
      setError({ message: "Brak połączenia. Spróbuj ponownie: powtórka nie sprzeda drugiego bonu.", retry: true, clear: false });
      setSubmitting(false);
      return;
    }
    try {
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        if (res.status === 400 && json?.code === "IDEMPOTENCY_KEY_REQUIRED") {
          // Serwer nie przyjął klucza, więc nic nie sprzedał: nowy klucz jest bezpieczny.
          setRequestKey(crypto.randomUUID());
          setError({ message: "Formularz wymagał odświeżenia. Spróbuj ponownie.", retry: true, clear: false });
          return;
        }
        if (res.status === 404 || json?.code === "VOUCHER_DEFINITION_INACTIVE" || json?.code === "VOUCHER_SERVICE_UNAVAILABLE") {
          void loadDefinitions();
        }
        setError(errorFor(res.status, json));
        return;
      }
      const data = json.data as Omit<SellResult, "sentTo">;
      setResult({
        status: data.status,
        validUntil: data.validUntil,
        replayed: data.replayed,
        emailSent: data.emailSent,
        emailSkipReason: data.emailSkipReason,
        pdf: data.pdf,
        sentTo: data.emailSent ? sentTo : null,
      });
      // Sprzedaż zakończona (także powtórka): kolejna sprzedaż dostaje nowy klucz.
      setRequestKey(crypto.randomUUID());
      toast.success(data.replayed ? "Ten bon był już sprzedany" : "Bon sprzedany");
    } finally {
      setSubmitting(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void sell();
  }

  function onDownloadPdf() {
    if (!result?.pdf) return;
    revokePdfUrl();
    const url = URL.createObjectURL(new Blob([base64ToBytes(result.pdf.contentBase64)], { type: "application/pdf" }));
    objectUrlRef.current = url;
    const link = document.createElement("a");
    link.href = url;
    link.download = result.pdf.fileName;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    revokeTimerRef.current = window.setTimeout(revokePdfUrl, OBJECT_URL_TTL_MS);
  }

  if (result) {
    return (
      <Card data-testid="voucher-sell-result">
        <CardContent className="space-y-3 p-4 text-sm" role="status">
          <div className="flex flex-wrap items-center gap-2">
            <Gift className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="font-semibold">{result.replayed ? "Ten bon był już sprzedany" : "Bon sprzedany"}</span>
            <Badge variant={result.status === "active" ? "default" : "secondary"}>{STATUS_LABELS[result.status]}</Badge>
          </div>
          {result.validUntil ? <p>Ważny do: {DATE_PL.format(new Date(result.validUntil))}</p> : null}

          {result.replayed ? (
            <div className="space-y-2" data-testid="voucher-sell-replayed">
              <p>
                To samo żądanie dotarło wcześniej, więc drugi bon nie powstał. PDF z kodem nie jest dostępny przy
                powtórce.
              </p>
              <p>
                Jeśli osoba kupująca nie dostała bonu, anuluj go w rejestrze bonów i sprzedaj ponownie.{" "}
                <Link href={REGISTRY_HREF} className="text-primary underline">
                  Otwórz rejestr bonów
                </Link>
              </p>
            </div>
          ) : result.emailSent ? (
            <p data-testid="voucher-sell-email-sent">Bon wysłany na adres {result.sentTo}.</p>
          ) : (
            <div className="space-y-2">
              {result.emailSkipReason && result.emailSkipReason !== "not_requested" ? (
                <p data-testid="voucher-sell-email-skipped">
                  E-mail z bonem nie został wysłany. {VOUCHER_SELL_EMAIL_SKIP_TEXTS[result.emailSkipReason]}
                </p>
              ) : null}
              {result.pdf ? (
                <>
                  <p>Wydrukuj bon albo zapisz PDF i przekaż go osobie kupującej.</p>
                  <Button type="button" onClick={onDownloadPdf}>
                    <Download aria-hidden="true" />
                    Pobierz PDF / Drukuj
                  </Button>
                </>
              ) : (
                <p data-testid="voucher-sell-no-pdf">
                  Nie udało się przygotować PDF. Bon jest sprzedany i aktywny: anuluj go w rejestrze bonów i sprzedaj
                  ponownie.{" "}
                  <Link href={REGISTRY_HREF} className="text-primary underline">
                    Otwórz rejestr bonów
                  </Link>
                </p>
              )}
            </div>
          )}

          <Button type="button" variant="outline" onClick={startNextSale}>
            Sprzedaj kolejny bon
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={submitting} data-testid="voucher-sell-form">
      <p className="text-sm text-muted-foreground">
        Osoba kupująca płaci w salonie (gotówką albo kartą w kasie). Bon od razu jest opłacony i aktywny.
      </p>

      <div className="space-y-1">
        <Label htmlFor="voucher-sell-definition">Bon z oferty</Label>
        {loadError ? (
          <p className="text-sm text-destructive" role="alert">
            Nie udało się pobrać oferty bonów.{" "}
            <button type="button" className="text-primary underline" onClick={() => void loadDefinitions()}>
              Spróbuj ponownie
            </button>
          </p>
        ) : definitions !== null && definitions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            W ofercie nie ma bonów.{" "}
            <Link href="/dashboard/settings/vouchers" className="text-primary underline">
              Dodaj bon w ustawieniach bonów
            </Link>
          </p>
        ) : null}
        <select
          id="voucher-sell-definition"
          value={definitionId}
          onChange={(e) => setDefinitionId(e.target.value)}
          disabled={definitions === null || definitions.length === 0}
          className="flex h-9 w-full rounded-md border border-field bg-transparent px-3 py-1 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">{definitions === null && !loadError ? "Wczytuję ofertę…" : "Wybierz bon"}</option>
          {(definitions ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {definitionLabel(d)}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="voucher-sell-buyer-name">Imię i nazwisko osoby kupującej (opcjonalnie)</Label>
          <Input
            id="voucher-sell-buyer-name"
            value={buyerName}
            maxLength={VOUCHER_BUYER_NAME_MAX_LENGTH}
            autoComplete="off"
            onChange={(e) => setBuyerName(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="voucher-sell-buyer-email">E-mail osoby kupującej (opcjonalnie)</Label>
          <Input
            id="voucher-sell-buyer-email"
            type="email"
            value={buyerEmail}
            maxLength={VOUCHER_BUYER_EMAIL_MAX_LENGTH}
            autoComplete="off"
            aria-describedby={emailFilled ? "voucher-sell-privacy-hint" : undefined}
            onChange={(e) => {
              setBuyerEmail(e.target.value);
              if (e.target.value.trim() === "") setSendEmail(false);
            }}
          />
        </div>
      </div>

      {emailFilled ? (
        <div id="voucher-sell-privacy-hint" className="space-y-1 rounded-md bg-muted p-3 text-xs" data-testid="voucher-sell-privacy-hint">
          <p>
            Zapisując adres e-mail, salon przetwarza dane osoby kupującej. Poinformuj ją, kto i w jakim celu przetwarza
            jej dane.
          </p>
          {privacyNoticeMissing ? (
            <p className="text-destructive" data-testid="voucher-sell-privacy-missing">
              Salon nie podał adresu informacji o przetwarzaniu danych, więc e-mail z bonem pójdzie bez niej. Przekaż
              osobie kupującej tę informację w salonie albo{" "}
              <Link href={PRIVACY_NOTICE_HREF} className="underline">
                uzupełnij adres w Dane salonu
              </Link>
              .
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor="voucher-sell-recipient">Imię osoby obdarowanej (opcjonalnie)</Label>
        <Input
          id="voucher-sell-recipient"
          value={recipientName}
          maxLength={VOUCHER_RECIPIENT_NAME_MAX_LENGTH}
          autoComplete="off"
          onChange={(e) => setRecipientName(e.target.value)}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="voucher-sell-dedication">Dedykacja na bonie (opcjonalnie)</Label>
        <Textarea
          id="voucher-sell-dedication"
          value={dedication}
          maxLength={VOUCHER_DEDICATION_MAX_LENGTH}
          rows={3}
          onChange={(e) => setDedication(e.target.value)}
        />
      </div>

      <div className="flex items-start gap-2">
        <Checkbox
          id="voucher-sell-send-email"
          checked={emailRequested}
          disabled={!emailFilled}
          onCheckedChange={(v) => setSendEmail(v === true)}
        />
        <Label htmlFor="voucher-sell-send-email" className="font-normal leading-snug">
          Wyślij bon e-mailem
          {!emailFilled ? <span className="text-muted-foreground"> (wpisz adres e-mail osoby kupującej)</span> : null}
        </Label>
      </div>

      {error ? (
        <div role="alert" className="space-y-2 text-sm" data-testid="voucher-sell-error">
          <p className="text-destructive">{error.message}</p>
          {error.link ? (
            <Link href={error.link.href} className="text-primary underline">
              {error.link.text}
            </Link>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {error.retry ? (
              <Button type="button" variant="outline" onClick={() => void sell()} disabled={submitting}>
                <RotateCcw aria-hidden="true" />
                Spróbuj ponownie
              </Button>
            ) : null}
            {error.clear ? (
              <Button type="button" variant="outline" onClick={clearForm} disabled={submitting}>
                Wyczyść formularz
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <Button type="submit" disabled={submitting || !definitionId || (error?.clear ?? false)}>
        <Gift aria-hidden="true" />
        {submitting ? "Sprzedaję…" : "Sprzedaj bon (zapłata w salonie)"}
      </Button>
    </form>
  );
}
