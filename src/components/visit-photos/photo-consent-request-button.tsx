"use client";

import { useId, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { mutationFetch } from "@/lib/api-client";
import { PHOTO_RECIPIENT_STATEMENT, PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string };

const ERROR_TEXT = "Nie udało się wysłać prośby o zgodę. Spróbuj ponownie za chwilę.";

/**
 * Oświadczenie personelu przed wysyłką (warunek z recenzji #792); trasa zapisuje je trwale z kontem
 * i numerem wersji treści (`lib/visit-photos/staff-statements`).
 */
export const RECIPIENT_CONFIRMATION_TEXT = PHOTO_RECIPIENT_STATEMENT;

interface PhotoConsentRequestButtonProps {
  photoId: string;
}

/**
 * „Poproś o zgodę e-mailem” przy zdjęciu pracy (autopilot A4b): wysyła link decyzji na adres
 * e-mail z karty klientki (`POST /api/visit-photos/[id]/consent-link`, nagłówek CSRF
 * z `mutationFetch`). Wysyłka wymaga zaznaczenia oświadczenia, że adres podała klientka
 *: bez niego przycisk jest nieaktywny, a trasa i tak odrzuca żądanie (400). Wzór:
 * `ConsentLinkAction` — stan tylko po kliknięciu, tekst błędu z trasy (np. karta bez adresu albo
 * adres zmieniony po zdjęciu). Link nie wraca do panelu: personel go nie widzi.
 * Miejsce w karcie „Zdjęcia pracy” wizyty (A4a).
 */
export function PhotoConsentRequestButton({ photoId }: PhotoConsentRequestButtonProps) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [confirmed, setConfirmed] = useState(false);
  const checkboxId = useId();

  async function send() {
    if (!confirmed) return;
    setState({ kind: "sending" });
    try {
      const res = await mutationFetch(`/api/visit-photos/${encodeURIComponent(photoId)}/consent-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipientConfirmed: true, statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean; error?: unknown } | null;
      if (res.ok && body?.success) {
        setState({ kind: "sent" });
        return;
      }
      setState({ kind: "error", message: typeof body?.error === "string" ? body.error : ERROR_TEXT });
    } catch {
      setState({ kind: "error", message: ERROR_TEXT });
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="photo-consent-request">
      {/* Cały wiersz jest etykietą (cel dotyku ≥ 44 px), wzór: legal-acceptance-fields. */}
      <label htmlFor={checkboxId} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm leading-snug">
        <Checkbox
          id={checkboxId}
          checked={confirmed}
          onCheckedChange={(value) => setConfirmed(value === true)}
          disabled={state.kind === "sending"}
          className="h-5 w-5"
        />
        <span>{RECIPIENT_CONFIRMATION_TEXT}</span>
      </label>
      <Button
        variant="outline"
        size="sm"
        onClick={send}
        disabled={!confirmed || state.kind === "sending"}
        aria-busy={state.kind === "sending"}
      >
        {state.kind === "sending" ? (
          <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Mail className="mr-1 h-4 w-4" aria-hidden="true" />
        )}
        {state.kind === "sent" ? "Wyślij ponownie" : "Poproś o zgodę e-mailem"}
      </Button>
      {state.kind === "sent" && (
        <p className="text-sm" role="status">
          Wysłano link na adres e-mail z karty klientki. Poprzedni link przestał działać.
        </p>
      )}
      {state.kind === "error" && (
        <p className="text-destructive text-sm" role="alert">
          {state.message}
        </p>
      )}
    </div>
  );
}
