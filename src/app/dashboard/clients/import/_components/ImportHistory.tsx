"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import {
  HISTORY_EMPTY_TEXT,
  HISTORY_ERROR_TEXT,
  IMPORT_SOURCE_LABELS,
  REVERT_ERROR_TEXTS,
  clientsCountAcc,
  formatImportDate,
  retryAfterText,
  revertConfirmText,
  revertDoneText,
} from "@/lib/client-import/review-texts";
import {
  fetchImportHistory,
  revertClientImport,
  type ImportHistoryItem,
  type RevertOutcome,
} from "@/lib/client-import/submit";

/**
 * „Cofnij ten import” z potwierdzeniem (spec sekcja 13). Dokładne liczby
 * (ile usunięto, ile zostaje, bo ma wizyty albo inne dane) zna dopiero serwer
 * — potwierdzenie mówi zasadę, wynik podaje liczby z odpowiedzi.
 * Odmowy 409 (`ALREADY_REVERTED`, `REVERT_EXPIRED`, `IMPORT_BUSY`) po polu `code`.
 */
export function RevertImportControl({
  importId,
  added,
  until,
  onChanged,
}: {
  importId: string;
  added: number;
  /** Koniec okna cofnięcia (data dla salonu); null = nie pokazujemy daty. */
  until: string | null;
  /** Po cofnięciu (z liczbami) albo odmowie, która zmienia stan paczki (null) — odśwież historię. */
  onChanged?: (done: { reverted: number; kept: number } | null) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RevertOutcome | null>(null);
  const inFlight = useRef(false);

  async function revert() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const result = await revertClientImport(importId);
    inFlight.current = false;
    setBusy(false);
    setOutcome(result);
    setConfirming(false);
    if (result.kind === "ok") onChanged?.({ reverted: result.reverted, kept: result.kept });
    else if (result.error === "ALREADY_REVERTED" || result.error === "REVERT_EXPIRED") onChanged?.(null);
  }

  if (outcome?.kind === "ok") {
    return (
      <p role="status" className="text-sm" data-testid={`import-revert-done-${importId}`}>
        {revertDoneText(outcome.reverted, outcome.kept)}
      </p>
    );
  }

  const finalError =
    outcome?.kind === "error" && (outcome.error === "ALREADY_REVERTED" || outcome.error === "REVERT_EXPIRED");

  return (
    <div className="flex flex-col gap-2">
      {outcome?.kind === "error" && (
        <p role="alert" className="text-sm text-destructive" data-testid={`import-revert-error-${importId}`}>
          {REVERT_ERROR_TEXTS[outcome.error]}
          {outcome.error === "IMPORT_BUSY" && retryAfterText(outcome.retryAfterSeconds)
            ? ` ${retryAfterText(outcome.retryAfterSeconds)}`
            : ""}
        </p>
      )}
      {!finalError && !confirming && (
        <Button
          variant="outline"
          className="min-h-11 self-start"
          data-testid={`import-revert-${importId}`}
          onClick={() => setConfirming(true)}
        >
          Cofnij ten import
        </Button>
      )}
      {!finalError && !confirming && until && (
        <p className="text-sm text-muted-foreground">Możesz go cofnąć do {formatImportDate(until)}.</p>
      )}
      {confirming && (
        <div
          role="group"
          aria-labelledby={`import-revert-confirm-${importId}`}
          className="flex flex-col gap-3 rounded-md border p-3"
        >
          <p id={`import-revert-confirm-${importId}`} className="text-sm">
            {revertConfirmText(added)}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              variant="destructive"
              className="min-h-11"
              disabled={busy}
              aria-busy={busy}
              data-testid={`import-revert-confirm-${importId}`}
              onClick={() => void revert()}
            >
              {busy ? "Cofamy…" : "Tak, cofnij import"}
            </Button>
            <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => setConfirming(false)}>
              Anuluj
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Kartoteka → „Historia importów” (spec sekcja 13): data, źródło, liczby,
 * stan cofnięcia; „Cofnij ten import” przez 7 dni. Bez imion i bez nazw plików
 * (serwer ich nie zwraca). Działa także w trybie tylko do odczytu i bez umowy
 * powierzenia — cofnięcie tylko usuwa karty.
 */
export function ImportHistory({
  refreshKey = 0,
  onReverted,
}: {
  refreshKey?: number;
  /** Po cofnięciu z historii (też ALREADY_REVERTED / REVERT_EXPIRED) — strona odświeża klucze kartoteki. */
  onReverted?: () => void;
}) {
  const [items, setItems] = useState<ImportHistoryItem[] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [reload, setReload] = useState(0);
  /** Wynik cofnięcia przy paczce (po odświeżeniu przycisk znika, liczby zostają). */
  const [notices, setNotices] = useState<Record<string, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    fetchImportHistory(controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      setItems(list);
      setState(list ? "ready" : "error");
    });
    return () => controller.abort();
  }, [refreshKey, reload]);

  return (
    <section aria-labelledby="import-history-heading" className="flex flex-col gap-3" data-testid="import-history">
      <h2 id="import-history-heading" className="text-lg font-semibold">
        Historia importów
      </h2>
      {state === "loading" && (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" />
          Wczytujemy historię…
        </div>
      )}
      {state === "error" && (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-sm text-destructive">
            {HISTORY_ERROR_TEXT}
          </p>
          <Button
            variant="outline"
            className="min-h-11 self-start"
            onClick={() => {
              setState("loading");
              setReload((n) => n + 1);
            }}
          >
            Spróbuj ponownie
          </Button>
        </div>
      )}
      {state === "ready" && items && items.length === 0 && (
        <p className="text-sm text-muted-foreground">{HISTORY_EMPTY_TEXT}</p>
      )}
      {state === "ready" && items && items.length > 0 && (
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li key={item.id} data-testid={`import-history-item-${item.id}`}>
              <Card>
                <CardContent className="flex flex-col gap-2 py-4">
                  <p className="font-medium">
                    {formatImportDate(item.createdAt)} · {IMPORT_SOURCE_LABELS[item.source] ?? "Lista"}
                  </p>
                  <p className="text-sm">
                    Dodano: {item.added} · Duplikaty: {item.duplicates} · Odrzucone: {item.rejected}
                  </p>
                  {item.revertedAt && (
                    <p className="text-sm text-muted-foreground" data-testid={`import-history-reverted-${item.id}`}>
                      Cofnięty {formatImportDate(item.revertedAt)}
                      {item.reverted !== null ? `: usunięto ${clientsCountAcc(item.reverted)}.` : "."}
                    </p>
                  )}
                  {notices[item.id] && (
                    <p role="status" className="text-sm" data-testid={`import-history-notice-${item.id}`}>
                      {notices[item.id]}
                    </p>
                  )}
                  {item.canRevert && item.added > 0 && (
                    <RevertImportControl
                      importId={item.id}
                      added={item.added}
                      until={item.revertableUntil}
                      onChanged={(done) => {
                        onReverted?.();
                        if (done) {
                          setNotices((n) => ({ ...n, [item.id]: revertDoneText(done.reverted, done.kept) }));
                        }
                        setReload((n) => n + 1);
                      }}
                    />
                  )}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
