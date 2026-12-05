"use client";

import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  ALL_DUPLICATES_TEXT,
  ALLERGIES_LATER_TEXT,
  NONE_SAVED_TEXT,
  REPLAYED_TEXT,
  addedHeading,
  rejectedRowText,
  replayedRevertedText,
  rowLabel,
} from "@/lib/client-import/review-texts";
import type { ImportResult } from "@/lib/client-import/submit";
import { RevertImportControl } from "./ImportHistory";
import { ImportInviteKit } from "./ImportInviteKit";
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
 * Czy krok 6 pokazuje sekcję „Zaproś klientki”: dodano co najmniej jedną
 * klientkę, a paczka nie była cofnięta (powtórka cofniętej paczki to ekran
 * stanu). Ten sam warunek ukrywa sekcję zaproszeń na stronie importu, żeby na
 * ekranie nigdy nie było dwóch kodów QR. Cofnięcie paczki już po pokazaniu
 * sekcji jej nie chowa: link, kod i teksty nie zależą od paczki.
 */
export function isInviteKitShown(result: ImportResult): boolean {
  return result.added > 0 && !result.revertedAt;
}

/**
 * Krok 6 — wynik zapisu (spec sekcja 3, krok 6). Liczby wyłącznie z odpowiedzi
 * serwera, nie z podglądu (recenzja #691, Leo, pyt. 3). Numery odrzuconych
 * wierszy serwer podaje jako pozycje w żądaniu — tu wracają do numerów pliku.
 *
 * Powtórka (`replayed`): serwer zwraca liczby tamtego zapisu bez szczegółów
 * (`duplicateByName`, `notesSkipped` = null). Powtórka paczki już cofniętej
 * (`revertedAt`) nie mówi „dodano N” — mówi, że paczka była cofnięta.
 * Powtórka niecofniętej paczki też ma „Cofnij ten import” (spec krok 6; recenzja
 * #693, Mila U-4), bez daty końca okna: odpowiedź powtórki nie niesie chwili
 * pierwszego zapisu, a okno 7 dni i tak sprawdza serwer (`REVERT_EXPIRED`).
 *
 * Wiersze z zerem są ukryte; gdy wszystkie są zerami, zostaje sam nagłówek
 * (recenzja #693, Mila U-5). Przy zerze dodanych bez zielonej ikony sukcesu (U-3).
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

  const skipped = result.replayed ? 0 : skippedInPreview(result, rowsTotal);
  const sent = result.added + result.duplicates + result.rejected;
  const allDuplicates = result.added === 0 && result.duplicates > 0 && result.duplicates === sent;
  const noneSaved = result.added === 0 && !allDuplicates && result.rejectedRows.length > 0;
  // Powtórka z samymi duplikatami: jedno zdanie (ALL_DUPLICATES_TEXT jest prawdziwe, REPLAYED_TEXT nie dodaje nic nowego).
  const showReplayed = result.replayed && !allDuplicates;
  const notesSkipped = result.notesSkipped ?? 0;
  const hasDetails = result.duplicates > 0 || result.rejected > 0 || notesSkipped > 0 || skipped > 0;

  return (
    <section aria-labelledby="import-result-heading" className="flex flex-col gap-4" data-testid="import-result">
      <h2 id="import-result-heading" className="text-lg font-semibold">
        <ImportStepCounter position={position} />
        <span className="flex items-center gap-2">
          {result.added > 0 && (
            <CheckCircle2
              className="h-5 w-5 shrink-0 text-success"
              aria-hidden="true"
              data-testid="import-result-success-icon"
            />
          )}
          <span data-testid="import-result-added">{addedHeading(result.added)}</span>
        </span>
      </h2>
      {showReplayed && (
        <p className="text-sm" data-testid="import-result-replayed">
          {REPLAYED_TEXT}
        </p>
      )}
      {allDuplicates && (
        <p className="text-sm" data-testid="import-result-all-duplicates">
          {ALL_DUPLICATES_TEXT}
        </p>
      )}
      {noneSaved && (
        <p className="text-sm" data-testid="import-result-none-saved">
          {NONE_SAVED_TEXT}
        </p>
      )}

      {hasDetails && (
        <Card>
          <CardContent className="flex flex-col gap-2 py-4 text-sm">
            {result.duplicates > 0 && (
              <p data-testid="import-result-duplicates">Pominięte jako duplikaty: {result.duplicates}</p>
            )}
            {result.duplicateByName !== null && result.duplicateByName > 0 && (
              <p data-testid="import-result-by-name">
                W tym bez telefonu i e-maila, rozpoznane po imieniu i nazwisku: {result.duplicateByName}
              </p>
            )}
            {result.rejected > 0 && (
              <p data-testid="import-result-rejected">Odrzucone przy zapisie: {result.rejected}</p>
            )}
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
            {skipped > 0 && <p data-testid="import-result-skipped">Pominięte w podglądzie: {skipped}</p>}
          </CardContent>
        </Card>
      )}

      <p className="text-sm">{ALLERGIES_LATER_TEXT}</p>

      {result.added > 0 && (
        <RevertImportControl
          importId={result.importId}
          added={result.added}
          until={result.replayed ? null : revertableUntil}
          onChanged={() => onReverted?.()}
        />
      )}

      {isInviteKitShown(result) && <ImportInviteKit variant="result" />}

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
