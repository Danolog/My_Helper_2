"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
// Moduł bez importów serwerowych — bezpieczny w kodzie klienta.
import {
  AI_VISIT_SUMMARY_CONFIRM_LABEL,
  AI_VISIT_SUMMARY_NOTICE,
  AI_VISIT_SUMMARY_NOTICE_OUTDATED,
  AI_VISIT_SUMMARY_NOTICE_VERSION,
} from "@/lib/ai/visit-summary-option";
import { mutationFetch } from "@/lib/api-client";

/**
 * Karta „Podsumowanie wizyty (AI)” w ustawieniach funkcji AI (tylko właściciel).
 *
 * Włączenie to polecenie salonu jako administratora danych, więc wymaga
 * dwóch kroków: zaznaczenia pola pod ostrzeżeniem i przycisku. Wersja
 * ostrzeżenia w żądaniu pochodzi wyłącznie ze stałej
 * `AI_VISIT_SUMMARY_NOTICE_VERSION` (tej samej, z której jest wyświetlana
 * treść) i idzie tylko po zaznaczeniu pola — nigdy z odpowiedzi serwera.
 * Serwer odrzuca inną wersję (409 `NOTICE_OUTDATED`): wtedy karta prosi
 * o odświeżenie strony. Wyłączenie nie wymaga potwierdzenia.
 */

const API_URL = "/api/salon/ai-visit-summary";

/** Stan opcji widziany przez właściciela (odpowiedź GET i PUT). */
export interface VisitSummaryOptionState {
  enabled: boolean;
  current: boolean;
  changedAt: string | null;
}

type LoadState = "loading" | "error" | "not-found" | "ready";

const ENABLE_ERROR = "Nie udało się włączyć podsumowania wizyty. Spróbuj ponownie.";
const DISABLE_ERROR = "Nie udało się wyłączyć podsumowania wizyty. Spróbuj ponownie.";

function formatChangedAt(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("pl-PL", { dateStyle: "long", timeStyle: "short" });
}

function isOptionState(value: unknown): value is VisitSummaryOptionState {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.enabled === "boolean" &&
    typeof v.current === "boolean" &&
    (v.changedAt === null || typeof v.changedAt === "string")
  );
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function AiVisitSummarySection() {
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [option, setOption] = useState<VisitSummaryOptionState | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [outdatedMessage, setOutdatedMessage] = useState<string | null>(null);

  /** Stan po odpowiedzi serwera: pole potwierdzenia zawsze wraca do odznaczonego. */
  const applyOption = useCallback((data: VisitSummaryOptionState) => {
    setOption(data);
    setConfirmed(false);
  }, []);

  const load = useCallback(async () => {
    setLoadState("loading");
    try {
      const res = await fetch(API_URL);
      if (res.status === 404) {
        setLoadState("not-found");
        return;
      }
      const body = await readJson(res);
      if (!res.ok || !body || body.success !== true || !isOptionState(body.data)) {
        setLoadState("error");
        return;
      }
      applyOption(body.data);
      setLoadState("ready");
    } catch {
      setLoadState("error");
    }
  }, [applyOption]);

  useEffect(() => {
    load();
  }, [load]);

  /** Wspólna obsługa odpowiedzi PUT. Zwraca true przy 200. */
  const handlePutResponse = async (res: Response, fallbackError: string) => {
    const body = await readJson(res);

    if (res.ok && body?.success === true && isOptionState(body.data)) {
      applyOption(body.data);
      return true;
    }

    if (res.status === 409 && body?.code === AI_VISIT_SUMMARY_NOTICE_OUTDATED) {
      setConfirmed(false);
      setOutdatedMessage(
        typeof body.error === "string" && body.error
          ? body.error
          : "Treść ostrzeżenia została zmieniona. Odśwież stronę."
      );
      return false;
    }

    if (res.status === 401) {
      toast.error("Sesja wygasła. Zaloguj się ponownie.");
    } else if (res.status === 403) {
      toast.error("Podsumowanie wizyty może włączyć lub wyłączyć tylko właściciel salonu.");
    } else if (res.status === 404) {
      toast.error("Nie znaleziono salonu.");
    } else {
      toast.error(fallbackError);
    }
    return false;
  };

  const handleEnable = async () => {
    // Bez zaznaczenia pola żądanie nie wychodzi (przycisk i tak jest nieaktywny).
    if (!confirmed || saving) return;
    setSaving(true);
    try {
      const res = await mutationFetch(API_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION }),
      });
      if (await handlePutResponse(res, ENABLE_ERROR)) {
        toast.success("Podsumowanie wizyty włączone.");
      }
    } catch {
      toast.error(ENABLE_ERROR);
    } finally {
      setSaving(false);
    }
  };

  const handleDisable = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await mutationFetch(API_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      if (await handlePutResponse(res, DISABLE_ERROR)) {
        toast.success("Podsumowanie wizyty wyłączone.");
      }
    } catch {
      toast.error(DISABLE_ERROR);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="mb-6 scroll-mt-6" id="podsumowanie-wizyty" data-testid="ai-visit-summary-section">
      <CardHeader>
        <div className="flex items-center gap-3">
          <Sparkles className="h-6 w-6 text-primary" aria-hidden="true" />
          <div>
            <CardTitle className="text-xl">Podsumowanie wizyty (AI)</CardTitle>
            <CardDescription>
              Podsumowanie zakończonej wizyty dla personelu. Domyślnie wyłączone.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>{renderBody()}</CardContent>
    </Card>
  );

  function renderBody() {
    if (loadState === "loading") {
      return <p className="py-6 text-center text-muted-foreground">Ładowanie ustawień…</p>;
    }

    if (loadState === "not-found") {
      return <p className="py-6 text-center text-muted-foreground">Nie znaleziono salonu.</p>;
    }

    if (loadState === "error" || !option) {
      return (
        <div className="py-6 text-center">
          <p className="mb-4 text-muted-foreground">
            Nie udało się załadować ustawienia podsumowania wizyty.
          </p>
          <Button onClick={load}>Spróbuj ponownie</Button>
        </div>
      );
    }

    const changedAt = formatChangedAt(option.changedAt);
    // Zapis przy starszej treści ostrzeżenia działa jak wyłączenie.
    const needsNewConfirmation = !option.current && option.changedAt !== null;

    return (
      <div className="space-y-6">
        {outdatedMessage && (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <span>{outdatedMessage}</span>
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              Odśwież stronę
            </Button>
          </div>
        )}

        <p className="text-sm" data-testid="ai-visit-summary-notice">
          {AI_VISIT_SUMMARY_NOTICE}
        </p>

        {option.enabled ? (
          <div className="flex flex-col gap-3 rounded-lg border border-border p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-medium" data-testid="ai-visit-summary-enabled">
              {changedAt ? `Włączone ${changedAt}` : "Włączone"}
            </p>
            <Button variant="outline" onClick={handleDisable} disabled={saving}>
              {saving ? "Zapisywanie…" : "Wyłącz podsumowanie wizyty"}
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {needsNewConfirmation && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Treść ostrzeżenia się zmieniła, więc podsumowanie wizyty jest wyłączone.
                  Przeczytaj ją i włącz funkcję ponownie.
                </span>
              </div>
            )}
            <div className="flex items-start gap-3">
              <Checkbox
                id="ai-visit-summary-confirm"
                checked={confirmed}
                onCheckedChange={(value) => setConfirmed(value === true)}
                className="mt-0.5"
              />
              <label htmlFor="ai-visit-summary-confirm" className="text-sm">
                {AI_VISIT_SUMMARY_CONFIRM_LABEL}
              </label>
            </div>
            <Button onClick={handleEnable} disabled={!confirmed || saving}>
              {saving ? "Zapisywanie…" : "Włącz podsumowanie wizyty"}
            </Button>
          </div>
        )}
      </div>
    );
  }
}
