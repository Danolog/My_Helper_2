"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Stan umowy powierzenia dla ekranu importu (spec sekcja 3, krok 1).
 *
 * To tylko podpowiedź dla interfejsu: zapisu akceptacji przeglądarka nie zna,
 * a prawdą jest serwer — trasy importu (PR-4) odpowiadają 403 `DPA_REQUIRED`
 * niezależnie od tego, co pokazał ekran. Źródłem jest
 * `GET /api/clients/import/keys` (sekcja 10), który podgląd i tak pobiera:
 * - 200 → `accepted`;
 * - 403 z kodem `DPA_REQUIRED` → `required` („Napisz do nas”);
 * - każda inna odpowiedź albo błąd sieci → `error` (kafelki ukryte, ponów).
 * Treści odpowiedzi nie trzymamy — klucze pobierze krok podglądu.
 */
export type ImportDpaStatus = "checking" | "accepted" | "required" | "error";

export const IMPORT_KEYS_URL = "/api/clients/import/keys";
export const DPA_REQUIRED_CODE = "DPA_REQUIRED";

async function fetchStatus(signal: AbortSignal): Promise<Exclude<ImportDpaStatus, "checking">> {
  const res = await fetch(IMPORT_KEYS_URL, { signal, cache: "no-store" });
  if (res.ok) return "accepted";
  if (res.status === 403) {
    const body: unknown = await res.json().catch(() => null);
    const code =
      typeof body === "object" && body !== null && "code" in body
        ? (body as { code: unknown }).code
        : undefined;
    if (code === DPA_REQUIRED_CODE) return "required";
  }
  return "error";
}

export function useImportDpaStatus(): { status: ImportDpaStatus; retry: () => void } {
  const [status, setStatus] = useState<ImportDpaStatus>("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchStatus(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setStatus(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("error");
      });
    return () => controller.abort();
  }, [attempt]);

  const retry = useCallback(() => {
    setStatus("checking");
    setAttempt((n) => n + 1);
  }, []);
  return { status, retry };
}
