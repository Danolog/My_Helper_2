"use client";

import { useCallback, useEffect, useState } from "react";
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
import {
  VOUCHER_BLIK_CONSENT_LABEL,
  VOUCHER_BLIK_CONSENT_SENTENCES,
  VOUCHER_BLIK_CONSENT_VERSION,
} from "@/lib/vouchers/sale-texts";

/**
 * Numer BLIK do wpłat za bony (PR bony 1b-ii, tylko właściciel), osobny od numeru zadatków.
 * Bez numeru sprzedaż bonów online jest wyłączona. Numer to dane osobowe właściciela: pole bez
 * atrybutu `name`, toasty bez numeru. API: GET/PUT /api/vouchers/settings.
 * Pod zdaniami potwierdzenia link do polityki prywatności (miejsce zbierania numeru, art. 13 RODO),
 * jak na karcie zadatków: tylko gdy `BLIK_PRIVACY_POLICY_HREF` wskazuje opublikowaną politykę.
 */

const API_URL = "/api/vouchers/settings";

interface Settings {
  blikPhone: string | null;
  consentCurrent: boolean;
  saveAvailable: boolean;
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
    <Card data-testid="voucher-blik-settings">
      <CardHeader>
        <CardTitle>Sprzedaż bonów online: numer BLIK</CardTitle>
        <CardDescription>
          {settings.blikPhone && settings.consentCurrent
            ? "Sprzedaż bonów online jest włączona."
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
            <Label htmlFor="voucher-blik-phone">Numer telefonu BLIK</Label>
            <Input
              id="voucher-blik-phone"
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
  );
}
