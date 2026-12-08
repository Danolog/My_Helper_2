"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { mutationFetch } from "@/lib/api-client";
import { CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "@/lib/consents/constants";
import {
  UNSUBSCRIBE_BUTTON_TEXT,
  UNSUBSCRIBE_INVALID_TEXT,
  UNSUBSCRIBED_HEADING,
  unsubscribePromptText,
  unsubscribedText,
} from "@/lib/consents/texts";
import { ConsentLinkAction } from "./consent-link-action";

/** Ścieżka strony bez fragmentu — po odczycie tokenu pasek adresu i historia nie trzymają linku. */
const PAGE_PATH = "/wypisz";
const ENDPOINT = "/api/consents/unsubscribe";

const ERROR_TEXT = "Nie udało się teraz otworzyć wypisania. Spróbuj ponownie za chwilę.";
const SEND_ERROR_TEXT = "Nie udało się teraz wypisać. Spróbuj ponownie za chwilę.";

type View =
  | { kind: "loading" }
  | { kind: "message"; heading: string | null; text: string }
  | { kind: "active"; salonName: string; token: string };

type ApiBody = { success?: boolean; error?: unknown; data?: { status?: unknown; salonName?: unknown } } | null;

/** Odczyt tokenu z fragmentu i natychmiastowe wyczyszczenie adresu (token nie zostaje w historii). */
function takeTokenFromFragment(): string | null {
  const raw = window.location.hash.replace(/^#/, "");
  if (raw) window.history.replaceState(null, "", PAGE_PATH);
  return CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(raw) ? raw : null;
}

/** Stan linku z trasy (akcja `open`, nic nie zmienia) → widok strony. */
async function openLink(token: string): Promise<View> {
  const res = await mutationFetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "open", token }),
  });
  const body = (await res.json().catch(() => null)) as ApiBody;
  const salonName = typeof body?.data?.salonName === "string" ? body.data.salonName : null;
  if (res.ok && body?.success && salonName !== null) {
    if (body.data?.status === "active") return { kind: "active", salonName, token };
    if (body.data?.status === "withdrawn") {
      return { kind: "message", heading: UNSUBSCRIBED_HEADING, text: unsubscribedText(salonName) };
    }
  }
  if (res.status === 404) return { kind: "message", heading: null, text: UNSUBSCRIBE_INVALID_TEXT };
  // 429 i 400 mają własny tekst trasy; reszta (500, odpowiedź proxy) — prośba o ponowienie.
  const routeText = res.status === 429 && typeof body?.error === "string" ? body.error : null;
  return { kind: "message", heading: null, text: routeText ?? ERROR_TEXT };
}

/**
 * Strona `/wypisz#<token>` po stronie przeglądarki: token z fragmentu (zaraz usuwany
 * z adresu), stan z `POST /api/consents/unsubscribe` (`open`), wypisanie dopiero po
 * kliknięciu przycisku (`ConsentLinkAction`, token w treści POST). Zgoda już wycofana:
 * od razu tekst po wypisaniu. Zły albo nieznany token: jeden tekst bez nazwy salonu.
 * Strona pokazuje tylko nazwę salonu, nigdy danych klienta.
 */
export function UnsubscribeLinkPage() {
  const [view, setView] = useState<View>({ kind: "loading" });

  useEffect(() => {
    const token = takeTokenFromFragment();
    let cancelled = false;
    // Zły fragment: bez żądania; ten sam tekst co odpowiedź trasy na nieznany token.
    const opened: Promise<View> = token
      ? openLink(token)
      : Promise.resolve({ kind: "message", heading: null, text: UNSUBSCRIBE_INVALID_TEXT });
    opened
      .then((next) => {
        if (!cancelled) setView(next);
      })
      .catch(() => {
        if (!cancelled) setView({ kind: "message", heading: null, text: ERROR_TEXT });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">{view.kind === "message" && view.heading ? view.heading : "Wypisanie"}</h1>
      {view.kind === "loading" && <Loader2 className="h-6 w-6 animate-spin" role="status" aria-label="Wczytywanie" />}
      {view.kind === "message" && (
        <p className="rounded-lg border p-4 text-base" role="status" data-testid="unsubscribe-message">
          {view.text}
        </p>
      )}
      {view.kind === "active" && (
        <ConsentLinkAction
          endpoint={ENDPOINT}
          token={view.token}
          prompt={unsubscribePromptText(view.salonName)}
          buttonText={UNSUBSCRIBE_BUTTON_TEXT}
          errorText={SEND_ERROR_TEXT}
          testId="unsubscribe-action"
        />
      )}
    </main>
  );
}
