"use client";

import { useId, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { ImportFileTable, ImportTable } from "@/lib/client-import/readers";
import { readErrorText, SOURCE_TEXTS, type ImportSourceKind } from "@/lib/client-import/texts";
import { ImportStepCounter, type ImportStepPosition } from "./ImportStepCounter";

/** Tabela z czytnika razem z tym, skąd przyszła. */
export interface LoadedTable extends ImportTable {
  source: "csv" | "xlsx" | "vcf" | "paste";
  /** Numer pierwszego wiersza danych w pliku (2 z nagłówkiem, 1 bez; vCard: 1 = pierwszy kontakt). */
  firstRowNumber: number;
  /** Tylko XLSX z kilkoma arkuszami. */
  sheetNames?: string[];
  sheetIndex?: number;
}

const FILE_ACCEPT: Record<Exclude<ImportSourceKind, "paste">, string> = {
  booksy: ".csv,.xlsx,.xls,.txt,.tsv,text/csv",
  sheet: ".csv,.xlsx,.xls,.txt,.tsv,text/csv",
  contacts: ".vcf,.vcard,text/vcard,text/x-vcard",
};

/**
 * Czytniki ładujemy dopiero tu, po wyborze pliku albo wklejeniu (E-1):
 * papaparse i exceljs nie trafiają do paczki innych stron panelu. To jedyne
 * miejsce w `src`, które importuje `@/lib/client-import/readers`
 * (pilnuje `__tests__/lint/client-import-readers-dynamic.test.ts`).
 */
function loadReaders() {
  return import("@/lib/client-import/readers");
}

/** Wklejony tekst; trzyma go ClientImportFlow, żeby przetrwał powrót z kroku 3 (recenzja #690, Mila uwaga 1). */
export interface PasteDraft {
  text: string;
  hasHeader: boolean;
}

export const EMPTY_PASTE: PasteDraft = { text: "", hasHeader: false };

export async function readFileTable(file: File, sheetIndex?: number): Promise<LoadedTable> {
  const { readImportFile } = await loadReaders();
  const table: ImportFileTable = await readImportFile(
    file,
    sheetIndex === undefined ? {} : { sheetIndex }
  );
  // CSV i XLSX mają wiersz nagłówka; vCard nie, więc pierwszy kontakt to 1 (recenzja #690, Leo N-2).
  return { ...table, firstRowNumber: table.source === "vcf" ? 1 : 2 };
}

/**
 * Krok 2 „Wybierz plik albo wklej” (spec sekcja 3). Plik czyta wyłącznie
 * przeglądarka i nic nie wychodzi na serwer. Błąd czytnika pokazujemy tekstem
 * dla kodu — bez wartości z pliku.
 */
export function ImportInputStep({
  source,
  onLoaded,
  onFileChosen,
  paste,
  onPasteChange,
  position,
}: {
  source: ImportSourceKind;
  onLoaded: (table: LoadedTable) => void;
  /** Plik zostaje w stanie ekranu (wybór arkusza XLSX czyta go jeszcze raz). */
  onFileChosen?: (file: File) => void;
  /** „Wklej”: tekst i „Pierwsza linia to nagłówki” w stanie rodzica (wymagane: bez nich pole byłoby martwe). */
  paste: PasteDraft;
  onPasteChange: (paste: PasteDraft) => void;
  position?: ImportStepPosition | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { text: pasted, hasHeader } = paste;
  const fileInput = useRef<HTMLInputElement>(null);
  const ids = useId();
  const errorId = `${ids}-error`;
  const pasteId = `${ids}-paste`;
  const pasteHintId = `${ids}-paste-hint`;
  const headerId = `${ids}-has-header`;

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const table = await readFileTable(file);
      onFileChosen?.(file);
      onLoaded(table);
    } catch (e) {
      setError(readErrorText(e, "file"));
    } finally {
      setBusy(false);
      // Ten sam plik wybrany jeszcze raz (po poprawce) też wywoła onChange.
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function handlePaste() {
    setBusy(true);
    setError(null);
    try {
      const { readPastedText } = await loadReaders();
      const table = readPastedText(pasted, { hasHeader });
      onLoaded({ ...table, source: "paste", firstRowNumber: hasHeader ? 2 : 1 });
    } catch (e) {
      setError(readErrorText(e, "paste"));
    } finally {
      setBusy(false);
    }
  }

  const errorBox = error && (
    <p id={errorId} role="alert" className="text-sm text-destructive" data-testid="import-read-error">
      {error}
    </p>
  );

  if (source === "paste") {
    return (
      <section aria-labelledby={`${ids}-heading`} className="flex flex-col gap-4">
        <h2 id={`${ids}-heading`} className="text-lg font-semibold">
          <ImportStepCounter position={position} />
          {SOURCE_TEXTS.paste.inputHeading}
        </h2>
        <div className="flex flex-col gap-2">
          <Label htmlFor={pasteId}>Lista klientek</Label>
          <p id={pasteHintId} className="text-sm text-muted-foreground">
            {SOURCE_TEXTS.paste.howTo}
          </p>
          <Textarea
            id={pasteId}
            data-testid="import-paste-input"
            rows={10}
            value={pasted}
            onChange={(e) => onPasteChange({ text: e.target.value, hasHeader })}
            aria-describedby={error ? `${pasteHintId} ${errorId}` : pasteHintId}
            aria-invalid={error ? true : undefined}
            className="min-h-48 text-base"
          />
        </div>
        <div className="flex min-h-11 items-center gap-3">
          <Checkbox
            id={headerId}
            checked={hasHeader}
            onCheckedChange={(v) => onPasteChange({ text: pasted, hasHeader: v === true })}
            data-testid="import-paste-has-header"
          />
          <Label htmlFor={headerId}>Pierwsza linia to nagłówki kolumn</Label>
        </div>
        {errorBox}
        <Button
          className="min-h-11 w-full sm:w-auto sm:self-start"
          disabled={busy || pasted.trim() === ""}
          onClick={() => void handlePaste()}
          data-testid="import-paste-submit"
        >
          {busy && <Spinner size="sm" className="text-primary-foreground" />}
          Dalej: dopasuj kolumny
        </Button>
      </section>
    );
  }

  return (
    <section aria-labelledby={`${ids}-heading`} className="flex flex-col gap-4">
      <h2 id={`${ids}-heading`} className="text-lg font-semibold">
        <ImportStepCounter position={position} />
        {SOURCE_TEXTS[source].inputHeading}
      </h2>
      <p className="text-sm text-muted-foreground">{SOURCE_TEXTS[source].howTo}</p>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept={FILE_ACCEPT[source]}
        data-testid="import-file-input"
        onChange={(e) => void handleFile(e.target.files?.[0])}
      />
      <Button
        className="min-h-11 w-full sm:w-auto sm:self-start"
        disabled={busy}
        aria-describedby={error ? errorId : undefined}
        onClick={() => fileInput.current?.click()}
        data-testid="import-file-button"
      >
        {busy ? <Spinner size="sm" className="text-primary-foreground" /> : <FileUp aria-hidden="true" />}
        Wybierz plik
      </Button>
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          Wczytujemy plik…
        </p>
      )}
      {errorBox}
    </section>
  );
}
