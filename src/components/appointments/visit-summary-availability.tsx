"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSalonRole } from "@/components/dashboard/role-provider";
// Moduł bez importów serwerowych — bezpieczny w kodzie klienta.
import { AI_VISIT_SUMMARY_DISABLED } from "@/lib/ai/visit-summary-option";

/**
 * Dostępność przycisku „Generuj podsumowanie AI” w oknach wizyty.
 *
 * Przycisk widzi tylko właściciel; recepcja i pracownik dostają jedno zdanie
 * i nie wysyłają żadnego żądania. Właścicielowi opcję salonu
 * (`/api/salon/ai-visit-summary`) czytamy, zanim kliknie: przy wyłączonej
 * opcji przycisk jest nieaktywny z linkiem do ustawień. Przy włączonej
 * opcji pod przyciskiem stoi stała linia o danych wysyłanych do Google.
 * Rozstrzyga i tak serwer: trasa podsumowania odpowiada 403
 * `AI_VISIT_SUMMARY_DISABLED`, gdy opcja jest wyłączona.
 */

const OPTION_URL = "/api/salon/ai-visit-summary";

/** Karta opcji w ustawieniach salonu (strona „Funkcje AI”). */
export const AI_VISIT_SUMMARY_SETTINGS_HREF = "/dashboard/settings/ai#podsumowanie-wizyty";

/** Stała linia pod przyciskiem przy włączonej opcji. */
export const VISIT_SUMMARY_GENERATE_NOTICE =
  "Notatki z tej wizyty trafią do Google (AI). Nie wpisuj w nich informacji o zdrowiu.";

export const VISIT_SUMMARY_DISABLED_TEXT = "Podsumowanie wizyty jest wyłączone w tym salonie.";
/** Zdanie dla recepcji i pracownika w miejscu przycisku podsumowania. */
export const VISIT_SUMMARY_OWNER_ONLY_TEXT =
  "Podsumowanie wizyty (AI) jest dostępne dla właściciela salonu.";
export const VISIT_SUMMARY_ENABLE_LINK_TEXT = "Włącz w ustawieniach";
export const VISIT_SUMMARY_CHECK_FAILED_TEXT =
  "Nie udało się sprawdzić, czy podsumowanie wizyty jest włączone.";

export type VisitSummaryAvailability = "idle" | "loading" | "enabled" | "disabled" | "error";

/**
 * Treść odpowiedzi jako obiekt albo `null` (brak JSON, inny typ). Wspólne dla
 * okien wizyty i karty opcji w ustawieniach.
 */
export async function readJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Data zmiany opcji do wyświetlenia („29 listopada 2026 14:05”) albo `null`. */
export function formatChangedAt(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("pl-PL", { dateStyle: "long", timeStyle: "short" });
}

/**
 * Stan opcji dla bieżącego salonu. `active = false` — bez żądania (np. okno
 * zakończenia wizyty przed zakończeniem). `markDisabled` ustawia stan po
 * odpowiedzi 403 trasy podsumowania, bez ponownego odczytu.
 *
 * `ownerOnly = true` dla recepcji i pracownika: okna pokazują wtedy zdanie
 * zamiast przycisku, a opcji nie czytamy wcale. Bramka AI na serwerze szuka
 * salonu tylko po właścicielu, więc personel i tak dostałby 404.
 */
export function useVisitSummaryAvailability(active: boolean) {
  const ownerOnly = useSalonRole() !== "owner";
  const [state, setState] = useState<VisitSummaryAvailability>("idle");
  const reading = active && !ownerOnly;

  useEffect(() => {
    if (!reading) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(OPTION_URL, { signal: controller.signal });
        const body = await readJsonObject(res);
        if (controller.signal.aborted) return;
        const data = res.ok ? body?.data : undefined;
        const enabled =
          data && typeof data === "object" ? (data as { enabled?: unknown }).enabled : undefined;
        // Tylko jawne `true` włącza przycisk; każda inna odpowiedź to brak dostępu.
        if (enabled === true) setState("enabled");
        else if (enabled === false) setState("disabled");
        else setState("error");
      } catch {
        if (!controller.signal.aborted) setState("error");
      }
    })();
    return () => {
      controller.abort();
      // Ponowna aktywacja (np. ponowne otwarcie okna) zaczyna od „loading”,
      // a nie od stanu z poprzedniego odczytu albo z `markDisabled`.
      setState("idle");
    };
  }, [reading]);

  const markDisabled = useCallback(() => setState("disabled"), []);

  // Przed pierwszą odpowiedzią aktywny odczyt to „loading”: przycisk nieaktywny.
  const shown: VisitSummaryAvailability = reading && state === "idle" ? "loading" : state;
  return { state: shown, canGenerate: shown === "enabled", ownerOnly, markDisabled };
}

/**
 * Komunikat odpowiedzi 403 `AI_VISIT_SUMMARY_DISABLED` z trasy podsumowania
 * (tekst serwera), albo `null` dla innej odpowiedzi.
 */
export function visitSummaryDisabledMessage(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const { code, error } = data as { code?: unknown; error?: unknown };
  if (code !== AI_VISIT_SUMMARY_DISABLED) return null;
  return typeof error === "string" && error ? error : VISIT_SUMMARY_DISABLED_TEXT;
}

/** Zdanie w miejscu przycisku dla recepcji i pracownika (bez stałej linii o Google). */
export function VisitSummaryOwnerOnlyNote() {
  return (
    <p className="text-xs text-muted-foreground" data-testid="visit-summary-owner-only">
      {VISIT_SUMMARY_OWNER_ONLY_TEXT}
    </p>
  );
}

/**
 * Linia pod przyciskiem podsumowania: ostrzeżenie, stan wyłączony albo błąd
 * odczytu. Tylko dla właściciela — personel widzi `VisitSummaryOwnerOnlyNote`.
 */
export function VisitSummaryAvailabilityNote({ state }: { state: VisitSummaryAvailability }) {
  if (state === "enabled") {
    return (
      <p className="text-xs text-muted-foreground" data-testid="visit-summary-notice">
        {VISIT_SUMMARY_GENERATE_NOTICE}
      </p>
    );
  }

  if (state === "disabled") {
    return (
      <p className="text-xs text-muted-foreground" data-testid="visit-summary-disabled">
        {VISIT_SUMMARY_DISABLED_TEXT}{" "}
        <Link href={AI_VISIT_SUMMARY_SETTINGS_HREF} className="text-primary underline">
          {VISIT_SUMMARY_ENABLE_LINK_TEXT}
        </Link>
      </p>
    );
  }

  if (state === "error") {
    return (
      <p className="text-xs text-muted-foreground" data-testid="visit-summary-check-failed">
        {VISIT_SUMMARY_CHECK_FAILED_TEXT}
      </p>
    );
  }

  return null;
}
