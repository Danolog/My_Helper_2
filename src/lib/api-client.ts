/**
 * Client-side fetch wrapper that auto-includes the CSRF token header
 * for mutation requests (POST, PUT, PATCH, DELETE).
 *
 * Usage: replace `fetch(url, { method: "POST", ... })` with
 *        `mutationFetch(url, { method: "POST", ... })`
 */

import { toast } from "sonner";
import { SALON_READ_ONLY_CODE, isSalonReadOnlyBody } from "@/lib/salon-read-only";

const CSRF_TOKEN_COOKIE = "csrf-token";
const CSRF_HEADER = "x-csrf-token";

function getCsrfToken(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${CSRF_TOKEN_COOKIE}=([^;]*)`)
  );
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

export async function mutationFetch(
  url: string | URL | Request,
  options: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (!headers.has(CSRF_HEADER)) {
    const token = getCsrfToken();
    if (token) {
      headers.set(CSRF_HEADER, token);
    }
  }
  const response = await fetch(url, { ...options, headers });
  if (response.status === 403) await notifySalonReadOnly(response);
  return response;
}

/**
 * Odmowa 403 `SALON_READ_ONLY` (panel tylko do odczytu, decyzja D2): jeden
 * komunikat serwera w toaście, niezależnie od tego, czy wołający pokazuje
 * `error` z odpowiedzi — część formularzy pokazuje tylko ogólny błąd zapisu.
 * Czyta kopię odpowiedzi, więc wołający dalej może zrobić `res.json()`.
 * Stały `id` toastu: kilka odmów naraz to jeden toast.
 */
async function notifySalonReadOnly(response: Response): Promise<void> {
  try {
    const body: unknown = await response.clone().json();
    if (isSalonReadOnlyBody(body)) {
      toast.error(body.error, { id: SALON_READ_ONLY_CODE });
    }
  } catch {
    // Treść nie-JSON albo już przeczytana: zwykła odmowa 403, bez toastu.
  }
}
