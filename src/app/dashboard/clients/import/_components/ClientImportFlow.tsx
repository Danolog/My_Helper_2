"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ColumnMapping, ImportField } from "@/lib/client-import/columns";
import {
  detectColumnsWithSample,
  hasNotesColumn,
  mapRows,
  setColumnField,
  type ImportDraft,
} from "@/lib/client-import/mapping";
import type { ExistingClientKeys } from "@/lib/client-import/normalize";
import { KEYS_BLOCKED_HEADING, KEYS_CHECKING_TEXT, KEYS_ERROR_TEXT } from "@/lib/client-import/review-texts";
import type { ImportClient } from "@/lib/client-import/rows";
import type { ImportResult } from "@/lib/client-import/submit";
import {
  DPA_CHANGED_TEXT,
  DPA_REQUIRED_TEXT,
  IMPORT_READ_ONLY_TEXT,
  readErrorText,
  type ImportSourceKind,
} from "@/lib/client-import/texts";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import type { ImportDpaStatus } from "../_hooks/use-import-dpa-status";
import { ImportColumnMapping } from "./ImportColumnMapping";
import { ImportConfirmStep } from "./ImportConfirmStep";
import {
  EMPTY_PASTE,
  ImportInputStep,
  readFileTable,
  type LoadedTable,
  type PasteDraft,
} from "./ImportInputStep";
import { ImportPreviewStep, classifyDraft, sendableRows } from "./ImportPreviewStep";
import { ImportResultStep, isInviteKitShown } from "./ImportResultStep";
import { ImportSourceStep } from "./ImportSourceStep";
import { importStepPosition } from "./ImportStepCounter";

/** Okno cofnięcia importu w dniach (serwer: `IMPORT_REVERT_WINDOW_DAYS`). */
const REVERT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type FlowState =
  | { step: "source" }
  | { step: "input"; source: ImportSourceKind }
  | {
      step: "mapping";
      source: ImportSourceKind;
      table: LoadedTable;
      mapping: ColumnMapping[];
      swapNames: boolean;
    }
  | {
      step: "preview";
      draft: ImportDraft;
      /** Stan kroku 3 do powrotu; null przy vCard (bez dopasowania kolumn). */
      back: Extract<FlowState, { step: "mapping" }> | null;
      /** Wybór kontaktów (vCard: na start pusty); null = wszystkie Gotowe i Z uwagą. */
      selected: ReadonlySet<number> | null;
    }
  | {
      step: "confirm";
      preview: Extract<FlowState, { step: "preview" }>;
      clients: ImportClient[];
      rowNumbers: number[];
      /** Raz na wejście w ten krok; ten sam przy ponowieniu (idempotencja serwera). */
      clientRequestId: string;
    }
  | {
      step: "result";
      /** Czy droga miała krok dopasowania kolumn (vCard: nie) — liczba kroków we wskaźniku. */
      hasMapping: boolean;
      result: ImportResult;
      rowsTotal: number;
      rowNumbers: number[];
      revertableUntil: string;
    };

function toDraft(table: LoadedTable, mapping: ColumnMapping[], swapNames: boolean): ImportDraft {
  return {
    source: table.source,
    rows: mapRows(table.rows, mapping, { firstRowNumber: table.firstRowNumber, swapNames }),
    notesMapped: hasNotesColumn(mapping),
  };
}

/**
 * Import listy klientek (spec „Przeprowadzka”, sekcja 3): 1. źródło,
 * 2. plik albo wklejenie, 3. dopasowanie kolumn, 4. podgląd w czterech
 * grupach, 5. oświadczenia, 6. zapis i wynik. Plik ani wiersze nie trafiają
 * do szkiców formularzy ani do logów (sekcja 9, warunek 5) — tylko do stanu
 * komponentu i, po oświadczeniach, jako JSON z pięcioma polami do serwera.
 */
export function ClientImportFlow({
  dpaStatus,
  dpaOutdated = false,
  existingKeys = null,
  onRetryDpa,
  onReady,
  onImportChanged,
  onInviteShownChange,
}: {
  dpaStatus: ImportDpaStatus;
  /** Akceptacja starszej wersji umowy (przy `required`): tekst o zmianie umowy. */
  dpaOutdated?: boolean;
  /** Klucze kartoteki z `GET …/import/keys` (duplikaty w podglądzie); null = pusta. */
  existingKeys?: ExistingClientKeys | null;
  onRetryDpa: () => void;
  /** Koniec kroku 3: dane gotowe do podglądu. */
  onReady?: (draft: ImportDraft) => void;
  /** Zapis albo cofnięcie paczki (np. odświeżenie historii importów). */
  onImportChanged?: () => void;
  /**
   * Czy krok 6 pokazuje sekcję „Zaproś klientki” — strona importu chowa wtedy
   * swoją zwiniętą sekcję zaproszeń (jeden kod QR na ekranie). Wołane przy
   * każdej zmianie, także `false` po wyjściu z kroku 6. Podaj stabilną funkcję
   * (np. setter z `useState` albo `useCallback`): jest w zależnościach efektu,
   * więc funkcja tworzona przy każdym renderze dostawałaby tę samą wartość
   * po każdym renderze.
   */
  onInviteShownChange?: (shown: boolean) => void;
}) {
  const [state, setState] = useState<FlowState>({ step: "source" });
  const [file, setFile] = useState<File | null>(null);
  // Wklejony tekst żyje w stanie ekranu, nie w ImportInputStep: „Popraw wklejoną listę”
  // z kroku 3 go nie gubi (recenzja #690, Mila uwaga 1). Bez szkiców formularzy (sekcja 9, warunek 5).
  const [paste, setPaste] = useState<PasteDraft>(EMPTY_PASTE);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);

  // Fokus na nagłówek nowego kroku (klawiatura i czytnik ekranu).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const heading = stepRef.current?.querySelector<HTMLElement>("h2");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }, [state.step]);

  // Osobny efekt od fokusu: tamten pomija pierwszy render, ten nie.
  const inviteShown = state.step === "result" && isInviteKitShown(state.result);
  useEffect(() => {
    onInviteShownChange?.(inviteShown);
  }, [inviteShown, onInviteShownChange]);

  function finish(
    draft: ImportDraft,
    back: Extract<FlowState, { step: "mapping" }> | null
  ) {
    // Kontakty z telefonu: wszystkie odznaczone, właścicielka wybiera sama (sekcja 3 i 9).
    setState({
      step: "preview",
      draft,
      back,
      selected: draft.source === "vcf" ? new Set<number>() : null,
    });
    onReady?.(draft);
  }

  const previewDraft = state.step === "preview" ? state.draft : null;
  const classified = useMemo(
    () => (previewDraft ? classifyDraft(previewDraft, existingKeys) : null),
    [previewDraft, existingKeys]
  );

  function goToConfirm(preview: Extract<FlowState, { step: "preview" }>) {
    if (!classified) return;
    const { clients, rowNumbers } = sendableRows(classified, preview.selected);
    if (clients.length === 0) return;
    setState({ step: "confirm", preview, clients, rowNumbers, clientRequestId: crypto.randomUUID() });
  }

  function handleImported(confirm: Extract<FlowState, { step: "confirm" }>, result: ImportResult) {
    setState({
      step: "result",
      hasMapping: confirm.preview.back !== null,
      result,
      rowsTotal: confirm.preview.draft.rows.length,
      rowNumbers: confirm.rowNumbers,
      revertableUntil: new Date(Date.now() + REVERT_WINDOW_MS).toISOString(),
    });
    onImportChanged?.();
  }

  function handleLoaded(source: ImportSourceKind, table: LoadedTable) {
    const mapping = detectColumnsWithSample(table.headers, table.rows);
    // vCard: kolumny są stałe (Imię, Nazwisko, Telefon, E-mail) — krok 3 znika.
    if (table.source === "vcf") {
      finish(toDraft(table, mapping, false), null);
      return;
    }
    setState({ step: "mapping", source, table, mapping, swapNames: false });
  }

  async function handleSheetChange(sheetIndex: number) {
    if (state.step !== "mapping" || !file) return;
    setSheetLoading(true);
    setSheetError(null);
    try {
      const table = await readFileTable(file, sheetIndex);
      handleLoaded(state.source, table);
    } catch (e) {
      setSheetError(readErrorText(e, "file"));
    } finally {
      setSheetLoading(false);
    }
  }

  /** „Wróć” w kroku 2: do kroku 1, wklejony tekst zostaje (recenzja #698, Mila pyt. 3). */
  function backToSource() {
    setFile(null);
    setSheetError(null);
    setState({ step: "source" });
  }

  /** „Zacznij od nowa” i „Przenieś kolejną listę”: czyści też wklejony tekst. */
  function restart() {
    setPaste(EMPTY_PASTE);
    backToSource();
  }

  return (
    <div ref={stepRef} className="flex flex-col gap-4" data-testid={`import-step-${state.step}`}>
      {state.step === "source" && (
        <ImportSourceStep
          dpaStatus={dpaStatus}
          dpaOutdated={dpaOutdated}
          onRetry={onRetryDpa}
          onSelect={(source) => setState({ step: "input", source })}
          position={importStepPosition("source", null)}
        />
      )}

      {state.step === "input" && (
        <>
          <ImportInputStep
            source={state.source}
            onFileChosen={setFile}
            onLoaded={(table) => handleLoaded(state.source, table)}
            paste={paste}
            onPasteChange={setPaste}
            position={importStepPosition("input", state.source)}
          />
          <Button variant="ghost" className="min-h-11 self-start" onClick={backToSource}>
            Wróć
          </Button>
        </>
      )}

      {state.step === "mapping" && (
        <>
          <ImportColumnMapping
            table={state.table}
            mapping={state.mapping}
            swapNames={state.swapNames}
            sheetLoading={sheetLoading}
            onSheetChange={(i) => void handleSheetChange(i)}
            onMappingChange={(index: number, field: ImportField | null) =>
              setState({ ...state, mapping: setColumnField(state.mapping, index, field) })
            }
            onSwapNamesChange={(swapNames) => setState({ ...state, swapNames })}
            onContinue={() => finish(toDraft(state.table, state.mapping, state.swapNames), state)}
            position={importStepPosition("mapping", state.source, true)}
          />
          {sheetError && (
            <p role="alert" className="text-sm text-destructive">
              {sheetError}
            </p>
          )}
          <Button
            variant="ghost"
            className="min-h-11 self-start"
            onClick={() => setState({ step: "input", source: state.source })}
          >
            {state.source === "paste" ? "Popraw wklejoną listę" : "Wybierz inny plik"}
          </Button>
        </>
      )}

      {state.step === "preview" && dpaStatus !== "accepted" && (
        // Klucze kartoteki nie są aktualne (np. odświeżenie po cofnięciu się nie udało):
        // nie liczymy podglądu z pustą kartoteką. Wczytana lista zostaje w stanie.
        // 403 przy odświeżeniu (umowa nieaktywna, tryb tylko do odczytu) to nie błąd
        // sieci: ten sam tekst co w kroku 1, bez ponowienia, które wróciłoby z 403
        // (recenzja #694, Mila R-1 i Leo N-7). Poza sprawdzaniem zawsze jest wyjście.
        <section aria-labelledby="import-preview-keys-heading" className="flex flex-col gap-3">
          <h2 id="import-preview-keys-heading" className="text-lg font-semibold">
            {dpaStatus === "readOnly" || dpaStatus === "required" ? KEYS_BLOCKED_HEADING : "Sprawdź listę"}
          </h2>
          {dpaStatus === "checking" ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="import-preview-keys-checking">
              <Spinner size="sm" />
              {KEYS_CHECKING_TEXT}
            </p>
          ) : (
            <>
              {dpaStatus === "required" && (
                <>
                  <p role="status" className="text-base" data-testid="import-preview-keys-dpa-required">
                    {dpaOutdated ? DPA_CHANGED_TEXT : DPA_REQUIRED_TEXT}
                  </p>
                  <Button asChild className="min-h-11 self-start">
                    <a href={`mailto:${SUPPORT_CONTACT}`}>
                      <Mail aria-hidden="true" />
                      Napisz do nas
                    </a>
                  </Button>
                </>
              )}
              {dpaStatus === "readOnly" && (
                <p role="status" className="text-base" data-testid="import-preview-keys-read-only">
                  {IMPORT_READ_ONLY_TEXT}
                </p>
              )}
              {dpaStatus === "error" && (
                <>
                  <p role="alert" className="text-sm text-destructive" data-testid="import-preview-keys-error">
                    {KEYS_ERROR_TEXT}
                  </p>
                  <Button variant="outline" className="min-h-11 self-start" onClick={onRetryDpa}>
                    Spróbuj ponownie
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                className="min-h-11 self-start"
                onClick={restart}
                data-testid="import-preview-keys-restart"
              >
                Zacznij od nowa
              </Button>
            </>
          )}
        </section>
      )}

      {state.step === "preview" && dpaStatus === "accepted" && classified && (
        <ImportPreviewStep
          draft={state.draft}
          classified={classified}
          selected={state.selected}
          onSelectedChange={(selected) => setState({ ...state, selected })}
          onContinue={() => goToConfirm(state)}
          onBack={state.back ? () => state.back && setState(state.back) : null}
          onRestart={restart}
          position={importStepPosition("preview", null, state.back !== null)}
        />
      )}

      {state.step === "confirm" && (
        <ImportConfirmStep
          draft={state.preview.draft}
          clients={state.clients}
          rowNumbers={state.rowNumbers}
          clientRequestId={state.clientRequestId}
          onImported={(result) => handleImported(state, result)}
          onBack={() => setState(state.preview)}
          onRestart={restart}
          position={importStepPosition("confirm", null, state.preview.back !== null)}
        />
      )}

      {state.step === "result" && (
        <ImportResultStep
          result={state.result}
          rowsTotal={state.rowsTotal}
          rowNumbers={state.rowNumbers}
          revertableUntil={state.revertableUntil}
          onRestart={restart}
          onReverted={() => onImportChanged?.()}
          position={importStepPosition("result", null, state.hasMapping)}
        />
      )}
    </div>
  );
}
