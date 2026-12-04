"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { ColumnMapping, ImportField } from "@/lib/client-import/columns";
import {
  detectColumnsWithSample,
  hasNotesColumn,
  mapRows,
  setColumnField,
  type ImportDraft,
} from "@/lib/client-import/mapping";
import { readErrorText, type ImportSourceKind } from "@/lib/client-import/texts";
import type { ImportDpaStatus } from "../_hooks/use-import-dpa-status";
import { ImportColumnMapping } from "./ImportColumnMapping";
import { ImportInputStep, readFileTable, type LoadedTable } from "./ImportInputStep";
import { ImportSourceStep } from "./ImportSourceStep";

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
      step: "ready";
      draft: ImportDraft;
      /** Stan kroku 3 do powrotu; null przy vCard (bez dopasowania kolumn). */
      back: Extract<FlowState, { step: "mapping" }> | null;
    };

function toDraft(table: LoadedTable, mapping: ColumnMapping[], swapNames: boolean): ImportDraft {
  return {
    source: table.source,
    rows: mapRows(table.rows, mapping, { firstRowNumber: table.firstRowNumber, swapNames }),
    notesMapped: hasNotesColumn(mapping),
  };
}

/**
 * Import listy klientek, kroki 1–3 (spec „Przeprowadzka”, sekcja 3): źródło,
 * plik albo wklejenie, dopasowanie kolumn. Kończy się stanem „gotowe do
 * podglądu” z danymi w stanie komponentu (`onReady`); podgląd, oświadczenia
 * i zapis to kroki 4–6 (PR-7). Plik ani wiersze nie trafiają do szkiców
 * formularzy ani do logów (sekcja 9, warunek 5).
 */
export function ClientImportFlow({
  dpaStatus,
  onRetryDpa,
  onReady,
}: {
  dpaStatus: ImportDpaStatus;
  onRetryDpa: () => void;
  onReady?: (draft: ImportDraft) => void;
}) {
  const [state, setState] = useState<FlowState>({ step: "source" });
  const [file, setFile] = useState<File | null>(null);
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

  function finish(draft: ImportDraft, back: Extract<FlowState, { step: "mapping" }> | null) {
    setState({ step: "ready", draft, back });
    onReady?.(draft);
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

  function restart() {
    setFile(null);
    setSheetError(null);
    setState({ step: "source" });
  }

  return (
    <div ref={stepRef} className="flex flex-col gap-4" data-testid={`import-step-${state.step}`}>
      {state.step === "source" && (
        <ImportSourceStep
          dpaStatus={dpaStatus}
          onRetry={onRetryDpa}
          onSelect={(source) => setState({ step: "input", source })}
        />
      )}

      {state.step === "input" && (
        <>
          <ImportInputStep
            source={state.source}
            onFileChosen={setFile}
            onLoaded={(table) => handleLoaded(state.source, table)}
          />
          <Button variant="ghost" className="min-h-11 self-start" onClick={restart}>
            Wróć do wyboru źródła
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
            Wybierz inny plik
          </Button>
        </>
      )}

      {state.step === "ready" && (
        <Card data-testid="import-ready">
          <CardContent className="flex flex-col gap-4 py-6">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              Lista gotowa do sprawdzenia
            </h2>
            <p className="text-sm" data-testid="import-ready-count">
              Wczytane wiersze: {state.draft.rows.length}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              {state.back && (
                <Button
                  variant="outline"
                  className="min-h-11"
                  data-testid="import-back-to-mapping"
                  onClick={() => state.back && setState(state.back)}
                >
                  Wróć do dopasowania kolumn
                </Button>
              )}
              <Button variant="ghost" className="min-h-11" onClick={restart}>
                Zacznij od nowa
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
