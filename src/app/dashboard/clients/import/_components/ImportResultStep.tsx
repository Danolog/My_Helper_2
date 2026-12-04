"use client";

import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  ALLERGIES_LATER_TEXT,
  REPLAYED_TEXT,
  addedHeading,
  rejectedRowText,
  replayedRevertedText,
  rowLabel,
} from "@/lib/client-import/review-texts";
import type { ImportResult } from "@/lib/client-import/submit";
import { RevertImportControl } from "./ImportHistory";
import { ImportStepCounter, type ImportStepPosition } from "./ImportStepCounter";

/**
 * „Pominięte w podglądzie”: wiersze pliku, których ekran nie wysłał (Do poprawy,
 * duplikaty z podglądu, odznaczone kontakty). Serwer liczy `rowsTotal` jako
 * wszystkie wiersze pliku, a dodane, duplikaty i odrzucone tylko z wysłanych.
 */
export function skippedInPreview(result: ImportResult, rowsTotal: number): number {
  return Math.max(0, rowsTotal - (result.added + result.duplicates + result.rejected));
}

/**
 * Krok 6 — wynik zapisu (spec sekcja 3, krok 6). Liczby wyłącznie z odpowiedzi
 * serwera, nie z podglądu (recenzja #691, Leo, pyt. 3). Numery odrzuconych
 * wierszy serwer podaje jako pozycje w żądaniu — tu wracają do numerów pliku.
 *
 * Powtórka (`replayed`): serwer zwraca liczby tamtego zapisu bez szczegółów
 * (`duplicateByName`, `notesSkipped` = null). Powtórka paczki już cofniętej
 * (`revertedAt`) nie mówi „dodano N” — mówi, że paczka była cofnięta.
 */
export function ImportResultStep({
  result,
  rowsTotal,
  rowNumbers,
  revertableUntil,
  onRestart,
  onReverted,
  position,
}: {
  result: ImportResult;
  /** Orientacyjny koniec okna cofnięcia (chwila zapisu + 7 dni); prawdą jest serwer. */
  revertableUntil: string;
  rowsTotal: number;
  rowNumbers: readonly number[];
  onRestart: () => void;
  onReverted?: () => void;
  position?: ImportStepPosition | undefined;
}) {
  if (result.replayed && result.revertedAt) {
    return (
      <section aria-labelledby="import-result-heading" className="flex flex-col gap-4" data-testid="import-result">
        {/* Ekran stanu, nie wynik kroku 6: bez numeru (recenzja #698, Mila pyt. 4). */}
        <h2 id="import-result-heading" className="text-lg font-semibold">
          Ten import był już cofnięty
        </h2>
        <p className="text-base" data-testid="import-result-replayed-reverted">
          {replayedRevertedText(result.revertedAt)}
        </p>
        <Button className="min-h-11 self-start" onClick={onRestart}>
          Zacznij od nowa
        </Button>
      </section>
    );
  }

  const skipped = skippedInPreview(result, rowsTotal);

  return (
    <section aria-labelledby="import-result-heading" className="flex flex-col gap-4" data-testid="import-result">
      <h2 id="import-result-heading" className="text-lg font-semibold">
        <ImportStepCounter position={position} />
        <span className="flex items-center gap-2">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          <span data-testid="import-result-added">{addedHeading(result.added)}</span>
        </span>
      </h2>
      {result.replayed && (
        <p className="text-sm" data-testid="import-result-replayed">
          {REPLAYED_TEXT}
        </p>
      )}

      <Card>
        <CardContent className="flex flex-col gap-2 py-4 text-sm">
          {result.replayed && <p>Dodane w tamtym zapisie: {result.added}</p>}
          <p data-testid="import-result-duplicates">Pominięte jako duplikaty: {result.duplicates}</p>
          {result.duplicateByName !== null && result.duplicateByName > 0 && (
            <p data-testid="import-result-by-name">
              W tym bez telefonu i e-maila, rozpoznane po imieniu i nazwisku: {result.duplicateByName}
            </p>
          )}
          <p data-testid="import-result-rejected">Odrzucone przy zapisie: {result.rejected}</p>
          {result.rejectedRows.length > 0 && (
            <ul className="list-disc pl-5" data-testid="import-result-rejected-rows">
              {result.rejectedRows.map((r) => {
                const fileRow = rowNumbers[r.row - 1];
                return (
                  <li key={r.row}>
                    {fileRow !== undefined ? `${rowLabel(fileRow)}: ` : ""}
                    {rejectedRowText(r.code)}
                  </li>
                );
              })}
            </ul>
          )}
          {result.notesSkipped !== null && result.notesSkipped > 0 && (
            <p data-testid="import-result-notes-skipped">
              Notatki pominięte, bo mogą zawierać informację o zdrowiu: {result.notesSkipped}
            </p>
          )}
          {!result.replayed && (
            <p data-testid="import-result-skipped">Pominięte w podglądzie: {skipped}</p>
          )}
        </CardContent>
      </Card>

      <p className="text-sm">{ALLERGIES_LATER_TEXT}</p>

      {!result.replayed && result.added > 0 && (
        <RevertImportControl
          importId={result.importId}
          added={result.added}
          until={revertableUntil}
          onChanged={() => onReverted?.()}
        />
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button asChild className="min-h-11">
          <Link href="/dashboard/clients">Przejdź do kartoteki</Link>
        </Button>
        <Button variant="outline" className="min-h-11" onClick={onRestart}>
          Przenieś kolejną listę
        </Button>
      </div>
    </section>
  );
}
