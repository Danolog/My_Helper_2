"use client";

import { useCallback, useEffect, useState } from "react";
import type { ExistingClientKeys } from "@/lib/client-import/normalize";
import { fetchImportKeys } from "@/lib/client-import/submit";

/**
 * Stan bramek importu i klucze kartoteki dla ekranu importu (spec sekcja 3,
 * krok 1, i sekcja 5).
 *
 * To tylko podpowiedź dla interfejsu: prawdą jest serwer — trasy importu
 * odpowiadają 403 niezależnie od tego, co pokazał ekran. Źródłem jest
 * `GET /api/clients/import/keys` (sekcja 10); odpowiedź 200 niesie od razu
 * klucze do podglądu (krok 4), więc nie pytamy drugi raz:
 * - 200 → `accepted` + klucze (tylko znormalizowane telefony i e-maile);
 * - 403 z kodem `DPA_REQUIRED` → `required` (akceptacja umowy na ekranie, #840/#841;
 *   po zapisie `refresh` pyta ponownie i 200 odblokowuje import);
 * - 403 z kodem `SALON_READ_ONLY` → `readOnly` (panel tylko do odczytu, to nie błąd sieci);
 * - każda inna odpowiedź albo błąd sieci → `error` (kafelki ukryte, ponów).
 * Klucze żyją tylko w stanie komponentu (bez szkiców, bez logów).
 *
 * `retry` (ponowienie po błędzie) pokazuje „sprawdzanie” od nowa. `refresh`
 * (po zapisie albo cofnięciu paczki) zostawia dotychczasowe klucze do czasu
 * odpowiedzi, żeby otwarty podgląd nie liczył chwilowo pustej kartoteki;
 * przy błędzie odświeżenia stan to `error` bez kluczy, a podgląd pokazuje
 * błąd zamiast liczb (recenzja #693, Leo N-6).
 */
export type ImportDpaStatus = "checking" | "accepted" | "required" | "readOnly" | "error";

export function useImportDpaStatus(): {
  status: ImportDpaStatus;
  keys: ExistingClientKeys | null;
  /** Przy `required`: akceptacja dotyczy starszej wersji umowy (tekst o zmianie umowy). */
  dpaOutdated: boolean;
  retry: () => void;
  refresh: () => void;
} {
  const [state, setState] = useState<{ status: ImportDpaStatus; keys: ExistingClientKeys | null; dpaOutdated: boolean }>({
    status: "checking",
    keys: null,
    dpaOutdated: false,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchImportKeys(controller.signal)
      .then((outcome) => {
        if (controller.signal.aborted) return;
        if (outcome.kind === "ok") setState({ status: "accepted", keys: outcome.keys, dpaOutdated: false });
        else if (outcome.kind === "dpaRequired") setState({ status: "required", keys: null, dpaOutdated: outcome.outdated });
        else if (outcome.kind === "readOnly") setState({ status: "readOnly", keys: null, dpaOutdated: false });
        else setState({ status: "error", keys: null, dpaOutdated: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error", keys: null, dpaOutdated: false });
      });
    return () => controller.abort();
  }, [attempt]);

  const retry = useCallback(() => {
    setState({ status: "checking", keys: null, dpaOutdated: false });
    setAttempt((n) => n + 1);
  }, []);
  const refresh = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  return { status: state.status, keys: state.keys, dpaOutdated: state.dpaOutdated, retry, refresh };
}
