"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { mutationFetch } from "@/lib/api-client";

type State =
  | { kind: "idle" }
  | { kind: "confirm" }
  | { kind: "sending" }
  | { kind: "done"; message: string; depositNote: string | null }
  | { kind: "error"; message: string };

const GENERIC_ERROR = "Nie udało się odwołać wizyty. Spróbuj ponownie albo zadzwoń do salonu.";

/**
 * Przycisk „Odwołaj wizytę” z potwierdzeniem. Token idzie wyłącznie w treści
 * POST `/api/w/cancel`, nigdy w adresie żądania.
 */
export function CancelVisit({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function cancel() {
    setState({ kind: "sending" });
    try {
      const res = await mutationFetch("/api/w/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = (await res.json().catch(() => null)) as
        | { success?: boolean; message?: string; error?: string; depositNote?: string }
        | null;
      if (res.ok && body?.success) {
        setState({ kind: "done", message: body.message ?? "Wizyta została odwołana.", depositNote: body.depositNote ?? null });
        return;
      }
      setState({ kind: "error", message: body?.error ?? GENERIC_ERROR });
    } catch {
      setState({ kind: "error", message: GENERIC_ERROR });
    }
  }

  if (state.kind === "done") {
    return (
      <div className="rounded-lg border p-4" role="status">
        <p>{state.message}</p>
        {state.depositNote && <p className="mt-2">{state.depositNote}</p>}
      </div>
    );
  }

  if (state.kind === "confirm" || state.kind === "sending") {
    return (
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <p>Na pewno odwołać tę wizytę? Tego nie da się cofnąć przez link.</p>
        <div className="flex gap-2">
          <Button variant="destructive" onClick={cancel} disabled={state.kind === "sending"}>
            {state.kind === "sending" ? "Odwołuję…" : "Tak, odwołaj"}
          </Button>
          <Button variant="outline" onClick={() => setState({ kind: "idle" })} disabled={state.kind === "sending"}>
            Nie
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {state.kind === "error" && (
        <p className="text-destructive" role="alert">
          {state.message}
        </p>
      )}
      <Button variant="outline" onClick={() => setState({ kind: "confirm" })}>
        Odwołaj wizytę
      </Button>
    </div>
  );
}
