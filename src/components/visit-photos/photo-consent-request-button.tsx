"use client";

import { useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mutationFetch } from "@/lib/api-client";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string };

const ERROR_TEXT = "Nie udało się wysłać prośby o zgodę. Spróbuj ponownie za chwilę.";

interface PhotoConsentRequestButtonProps {
  photoId: string;
}

/**
 * „Poproś o zgodę e-mailem” przy zdjęciu pracy (autopilot A4b): jedno kliknięcie wysyła link
 * decyzji na adres e-mail z karty klientki (`POST /api/visit-photos/[id]/consent-link`, nagłówek
 * CSRF z `mutationFetch`). Wzór: `ConsentLinkAction` — stan tylko po kliknięciu, tekst błędu
 * z trasy (np. karta bez adresu). Link nie wraca do panelu: personel go nie widzi.
 * Miejsce w karcie „Zdjęcia pracy” wizyty (A4a).
 */
export function PhotoConsentRequestButton({ photoId }: PhotoConsentRequestButtonProps) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function send() {
    setState({ kind: "sending" });
    try {
      const res = await mutationFetch(`/api/visit-photos/${encodeURIComponent(photoId)}/consent-link`, { method: "POST" });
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
      <Button variant="outline" size="sm" onClick={send} disabled={state.kind === "sending"} aria-busy={state.kind === "sending"}>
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
