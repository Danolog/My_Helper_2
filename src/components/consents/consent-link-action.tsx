"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mutationFetch } from "@/lib/api-client";

type State =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "done"; heading: string | null; message: string }
  | { kind: "error"; message: string };

interface ConsentLinkActionProps {
  /** Trasa POST (`/api/consents/unsubscribe`, `/api/consents/confirm`, `/api/w/consent`). */
  endpoint: string;
  /** Token z adresu strony; idzie wyłącznie w treści POST. */
  token: string;
  /** Zdanie nad przyciskiem. */
  prompt: string;
  buttonText: string;
  /** Tekst, gdy trasa nie zwróciła własnego (np. odpowiedź proxy). */
  errorText: string;
  testId: string;
}

/**
 * Jeden przycisk publicznego linku zgody: zmiana stanu tylko po kliknięciu
 * (POST z tokenem w treści i nagłówkiem CSRF z `mutationFetch`), nigdy przy
 * otwarciu strony. Bez pytań dodatkowych. Po sukcesie tekst z trasy.
 */
export function ConsentLinkAction({ endpoint, token, prompt, buttonText, errorText, testId }: ConsentLinkActionProps) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit() {
    setState({ kind: "sending" });
    try {
      const res = await mutationFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = (await res.json().catch(() => null)) as
        | { success?: boolean; heading?: string; message?: string; error?: unknown }
        | null;
      if (res.ok && body?.success && typeof body.message === "string") {
        setState({ kind: "done", heading: typeof body.heading === "string" ? body.heading : null, message: body.message });
        return;
      }
      setState({ kind: "error", message: typeof body?.error === "string" ? body.error : errorText });
    } catch {
      setState({ kind: "error", message: errorText });
    }
  }

  if (state.kind === "done") {
    return (
      <div className="flex flex-col gap-2" role="status" data-testid={`${testId}-done`}>
        {state.heading && <h2 className="text-xl font-semibold">{state.heading}</h2>}
        <p className="rounded-lg border p-4 text-base" data-testid={`${testId}-message`}>
          {state.message}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      <p className="text-base">{prompt}</p>
      {state.kind === "error" && (
        <p className="text-destructive" role="alert">
          {state.message}
        </p>
      )}
      <Button onClick={submit} disabled={state.kind === "sending"} aria-busy={state.kind === "sending"}>
        {state.kind === "sending" && <Loader2 className="mr-1 h-4 w-4 animate-spin" aria-hidden="true" />}
        {buttonText}
      </Button>
    </div>
  );
}
