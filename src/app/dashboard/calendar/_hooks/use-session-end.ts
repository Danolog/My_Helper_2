"use client";

import { useEffect, useRef } from "react";
import { getSession, useSession } from "@/lib/auth-client";

/** Zapas po terminie wygaśnięcia, zanim zapytamy serwer (zegary klienta i serwera). */
export const SESSION_END_GRACE_MS = 5_000;

/** Najdłuższe opóźnienie, jakie przyjmuje setTimeout (dłuższe odpala się od razu). */
export const SESSION_END_MAX_DELAY_MS = 2 ** 31 - 1;

/** Ponowne sprawdzenie, gdy serwer nie odpowiedział albo nie podał terminu. */
export const SESSION_END_RETRY_MS = 60_000;

function toMs(value: unknown): number | null {
  if (value == null) return null;
  const ms = new Date(value as string | number | Date).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Woła `onEnd`, gdy sesja panelu się kończy: wylogowanie (także w innej karcie)
 * albo wygaśnięcie po 15 minutach bezczynności (src/lib/auth.ts).
 *
 * Wylogowanie zmienia sesję w `useSession()` na brak. Wygaśnięcia klient sam nie
 * widzi (ekran recepcji stoi bez fokusu i bez zapytań), więc w terminie
 * `expiresAt` sesji pytamy serwer z `disableRefresh`: samo sprawdzenie nie
 * przedłuża sesji. Brak sesji → `onEnd` i odświeżenie `useSession()` (strona
 * pokazuje „Wymagane logowanie”). Sesja przedłużona innym zapytaniem →
 * kolejne sprawdzenie w nowym terminie. Błąd sieci → ponowienie za minutę.
 */
export function useSessionEnd(onEnd: () => void): void {
  const { data, refetch } = useSession();
  const signedIn = Boolean(data?.user);
  const expiresAtMs = signedIn ? toMs(data?.session?.expiresAt) : null;

  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  }, [onEnd]);

  const wasSignedInRef = useRef(false);
  useEffect(() => {
    if (wasSignedInRef.current && !signedIn) onEndRef.current();
    wasSignedInRef.current = signedIn;
  }, [signedIn]);

  useEffect(() => {
    if (expiresAtMs === null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (atMs: number) => {
      const delayMs = Math.max(0, atMs - Date.now()) + SESSION_END_GRACE_MS;
      timer = setTimeout(() => void check(), Math.min(delayMs, SESSION_END_MAX_DELAY_MS));
    };

    const check = async () => {
      let result: Awaited<ReturnType<typeof getSession>> | null = null;
      try {
        result = await getSession({ query: { disableRefresh: true } });
      } catch {
        result = null;
      }
      if (cancelled) return;
      if (result && !result.error && !result.data) {
        onEndRef.current();
        void refetch();
        return;
      }
      const nextMs = toMs(result?.data?.session?.expiresAt);
      schedule(nextMs !== null && nextMs > Date.now() ? nextMs : Date.now() + SESSION_END_RETRY_MS);
    };

    schedule(expiresAtMs);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [expiresAtMs, refetch]);
}
