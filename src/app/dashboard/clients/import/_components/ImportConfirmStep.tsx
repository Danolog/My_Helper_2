"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { ImportDraft } from "@/lib/client-import/mapping";
import {
  CLIENTS_STATEMENT_TEXT,
  CONSENTS_NOT_TRANSFERRED_TEXT,
  IMPORT_STATEMENT_VERSION,
  ISSUE_CODE_TEXTS,
  ISSUE_FIELD_LABELS,
  NOTES_STATEMENT_TEXT,
  SUBMIT_ERROR_TEXTS,
  addClientsLabel,
  retryAfterText,
  rowLabel,
} from "@/lib/client-import/review-texts";
import type { ImportClient } from "@/lib/client-import/rows";
import {
  postClientImport,
  type ImportIssue,
  type ImportResult,
  type ImportSubmitOutcome,
} from "@/lib/client-import/submit";

type SubmitError = Extract<ImportSubmitOutcome, { kind: "error" }>;

/** Pozycja 400 `INVALID_IMPORT` słowami; numer pozycji żądania → numer wiersza pliku. */
export function issueText(issue: ImportIssue, rowNumbers: readonly number[]): string {
  const what = ISSUE_CODE_TEXTS[issue.code] ?? "nieprawidłowa wartość";
  const field = issue.field ? ISSUE_FIELD_LABELS[issue.field] : undefined;
  const detail = field ? `${field} — ${what}` : what;
  const fileRow = issue.row !== null ? rowNumbers[issue.row - 1] : undefined;
  return fileRow !== undefined ? `${rowLabel(fileRow)}: ${detail}` : detail;
}

function errorText(error: SubmitError): string {
  const base =
    error.error === "SALON_READ_ONLY" && error.serverMessage ? error.serverMessage : SUBMIT_ERROR_TEXTS[error.error];
  const retry =
    error.error === "IMPORT_BUSY" || error.error === "IMPORT_DAILY_LIMIT" ? retryAfterText(error.retryAfterSeconds) : null;
  return retry ? `${base} ${retry}` : base;
}

/**
 * Krok 5 „Potwierdź” i zapis (spec sekcja 3, kroki 5–6; sekcja 10).
 *
 * Oświadczenia brzmią dokładnie jak w spec (R-4); oświadczenie o notatkach
 * tylko przy zmapowanej Notatce i wtedy jest wymagane — bez niego przycisk
 * jest nieaktywny (kryterium 8). Żądanie niesie `IMPORT_STATEMENT_VERSION`
 * (serwer przyjmuje tylko tę wartość) i `notesStatement`.
 *
 * `clientRequestId` dostaje ekran przy wejściu w ten krok i zostaje ten sam
 * przy ponowieniu: powtórka po błędzie sieci albo 409 `IMPORT_BUSY` nie doda
 * klientek drugi raz (serwer zwróci wynik pierwszego zapisu). Przycisk jest
 * nieaktywny od pierwszego kliknięcia do odpowiedzi.
 */
export function ImportConfirmStep({
  draft,
  clients,
  rowNumbers,
  clientRequestId,
  onImported,
  onBack,
  onRestart,
}: {
  draft: ImportDraft;
  clients: readonly ImportClient[];
  rowNumbers: readonly number[];
  clientRequestId: string;
  onImported: (result: ImportResult) => void;
  onBack: () => void;
  onRestart: () => void;
}) {
  const [clientsStatement, setClientsStatement] = useState(false);
  const [notesStatement, setNotesStatement] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<SubmitError | null>(null);
  const inFlight = useRef(false);

  const statementsDone = clientsStatement && (!draft.notesMapped || notesStatement);
  const blocked = error !== null && !error.retryable;

  async function submit() {
    if (inFlight.current || !statementsDone || blocked) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const outcome = await postClientImport({
      clientRequestId,
      source: draft.source,
      rowsTotal: draft.rows.length,
      statementVersion: IMPORT_STATEMENT_VERSION,
      notesStatement: draft.notesMapped && notesStatement,
      clients: draft.notesMapped ? [...clients] : clients.map((c) => ({ ...c, notes: null })),
    });
    inFlight.current = false;
    setSubmitting(false);
    if (outcome.kind === "ok") onImported(outcome.result);
    else setError(outcome);
  }

  return (
    <section aria-labelledby="import-confirm-heading" className="flex flex-col gap-4" data-testid="import-confirm">
      <h2 id="import-confirm-heading" className="text-lg font-semibold">
        Potwierdź przed dodaniem
      </h2>

      <Card>
        <CardContent className="flex flex-col gap-4 py-4">
          <div className="flex items-start gap-3">
            <Checkbox
              id="import-statement-clients"
              className="mt-1"
              checked={clientsStatement}
              onCheckedChange={(v) => setClientsStatement(v === true)}
              data-testid="import-statement-clients"
            />
            <Label htmlFor="import-statement-clients" className="text-base font-normal leading-snug">
              {CLIENTS_STATEMENT_TEXT}
            </Label>
          </div>
          {draft.notesMapped && (
            <div className="flex items-start gap-3">
              <Checkbox
                id="import-statement-notes"
                className="mt-1"
                checked={notesStatement}
                onCheckedChange={(v) => setNotesStatement(v === true)}
                data-testid="import-statement-notes"
              />
              <Label htmlFor="import-statement-notes" className="text-base font-normal leading-snug">
                {NOTES_STATEMENT_TEXT}
              </Label>
            </div>
          )}
          <p className="text-sm text-muted-foreground" data-testid="import-consents-text">
            {CONSENTS_NOT_TRANSFERRED_TEXT}
          </p>
        </CardContent>
      </Card>

      {error && (
        <div role="alert" className="flex flex-col gap-2 text-sm text-destructive" data-testid="import-submit-error">
          <p>{errorText(error)}</p>
          {error.issues.length > 0 && (
            <ul className="list-disc pl-5" data-testid="import-submit-issues">
              {error.issues.map((issue, i) => (
                <li key={i}>{issueText(issue, rowNumbers)}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          className="min-h-11"
          disabled={!statementsDone || submitting || blocked}
          aria-busy={submitting}
          data-testid="import-submit"
          onClick={() => void submit()}
        >
          {submitting ? "Dodajemy…" : addClientsLabel(clients.length)}
        </Button>
        <Button variant="outline" className="min-h-11" disabled={submitting} onClick={onBack}>
          Wróć do podglądu
        </Button>
        {blocked && (
          <Button variant="ghost" className="min-h-11" onClick={onRestart}>
            Zacznij od nowa
          </Button>
        )}
      </div>
    </section>
  );
}
