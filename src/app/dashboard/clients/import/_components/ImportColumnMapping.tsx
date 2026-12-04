"use client";

import { useId, useMemo } from "react";
import { ArrowLeftRight, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import type { ColumnMapping, ImportField } from "@/lib/client-import/columns";
import {
  blockingColumn,
  canSwapNames,
  columnSamples,
  FIELD_OPTIONS,
  hasNameColumn,
  MAPPING_PREVIEW_ROWS,
  mapRows,
} from "@/lib/client-import/mapping";
import { classifyImportRows } from "@/lib/client-import/rows";
import {
  COLUMN_REASON_HINTS,
  FIELD_LABELS,
  HEALTH_COLUMN_TEXT,
  NAME_COLUMN_REQUIRED_TEXT,
  NOTES_SELECTED_HINT,
  SKIP_LABEL,
  takenFieldOptionLabel,
} from "@/lib/client-import/texts";
import type { LoadedTable } from "./ImportInputStep";
import { ImportStepCounter, type ImportStepPosition } from "./ImportStepCounter";

const SELECT_CLASS =
  "flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

function columnTitle(m: ColumnMapping): string {
  return m.header.trim() === "" ? `Kolumna ${m.index + 1}` : m.header;
}

function hintFor(m: ColumnMapping): string | null {
  if (m.locked) return HEALTH_COLUMN_TEXT;
  if (m.field === "notes") return NOTES_SELECTED_HINT;
  if (m.field !== null) return null;
  return COLUMN_REASON_HINTS[m.reason] ?? null;
}

function ColumnCard({
  column,
  mapping,
  samples,
  onChange,
}: {
  column: ColumnMapping;
  mapping: ReadonlyArray<ColumnMapping>;
  samples: string[];
  onChange: (field: ImportField | null) => void;
}) {
  const ids = useId();
  const selectId = `${ids}-field`;
  const hintId = `${ids}-hint`;
  const title = columnTitle(column);
  const hint = hintFor(column);

  return (
    <Card data-testid={`import-column-${column.index}`}>
      <CardContent className="flex flex-col gap-3 py-4">
        <div className="min-w-0">
          <h3 className="break-words font-semibold">{title}</h3>
          {/* Kolumna zdrowotna: bez przykładów — ekran w recepcji nie pokazuje danych o zdrowiu (recenzja #690, Leo N-1). */}
          {column.locked ? null : samples.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-sm text-muted-foreground" aria-label={`Przykłady z kolumny ${title}`}>
              {samples.map((s, i) => (
                <li key={i} className="break-words">
                  {s}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">Kolumna jest pusta.</p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={selectId}>Co jest w kolumnie „{title}”?</Label>
          <select
            id={selectId}
            className={SELECT_CLASS}
            value={column.locked ? "" : (column.field ?? "")}
            disabled={column.locked}
            aria-describedby={hint ? hintId : undefined}
            data-testid={`import-column-select-${column.index}`}
            onChange={(e) => onChange(e.target.value === "" ? null : (e.target.value as ImportField))}
          >
            {FIELD_OPTIONS.map((field) => {
              const blocker = column.locked ? null : blockingColumn(mapping, column.index, field);
              return (
                <option key={field} value={field} disabled={column.locked || blocker !== null}>
                  {blocker ? takenFieldOptionLabel(field, columnTitle(blocker)) : FIELD_LABELS[field]}
                </option>
              );
            })}
            <option value="">{SKIP_LABEL}</option>
          </select>
          {hint && (
            <p id={hintId} className="flex gap-1.5 text-sm text-muted-foreground" data-testid={`import-column-hint-${column.index}`}>
              {column.locked && <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
              <span>{hint}</span>
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Krok 3 „Dopasuj kolumny” (spec sekcja 3): karta na kolumnę z nagłówkiem,
 * dwiema przykładowymi wartościami (poza kolumną zdrowotną) i wyborem pola. Pod spodem trzy pierwsze
 * klientki tak, jak zostaną zapisane, i „Zamień imię z nazwiskiem”.
 */
export function ImportColumnMapping({
  table,
  mapping,
  swapNames,
  onMappingChange,
  onSwapNamesChange,
  onSheetChange,
  onContinue,
  sheetLoading = false,
  position,
}: {
  table: LoadedTable;
  mapping: ColumnMapping[];
  swapNames: boolean;
  onMappingChange: (index: number, field: ImportField | null) => void;
  onSwapNamesChange: (swap: boolean) => void;
  onSheetChange?: (sheetIndex: number) => void;
  onContinue: () => void;
  sheetLoading?: boolean;
  position?: ImportStepPosition | undefined;
}) {
  const ids = useId();
  const nameOk = hasNameColumn(mapping);

  const preview = useMemo(() => {
    const rows = mapRows(table.rows.slice(0, MAPPING_PREVIEW_ROWS), mapping, {
      firstRowNumber: table.firstRowNumber,
      swapNames,
    });
    return classifyImportRows(rows).rows;
  }, [table, mapping, swapNames]);

  return (
    <section aria-labelledby={`${ids}-heading`} className="flex flex-col gap-4">
      <h2 id={`${ids}-heading`} className="text-lg font-semibold">
        <ImportStepCounter position={position} />
        Dopasuj kolumny
      </h2>
      <p className="text-sm text-muted-foreground">
        Rozpoznane kolumny są już ustawione. Sprawdź je i popraw, jeśli trzeba.
      </p>

      {table.sheetNames && table.sheetNames.length > 1 && onSheetChange && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-sheet`}>Arkusz</Label>
          <select
            id={`${ids}-sheet`}
            className={SELECT_CLASS}
            value={table.sheetIndex ?? 0}
            disabled={sheetLoading}
            data-testid="import-sheet-select"
            onChange={(e) => onSheetChange(Number(e.target.value))}
          >
            {table.sheetNames.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {mapping.map((column) => (
          <ColumnCard
            key={column.index}
            column={column}
            mapping={mapping}
            samples={column.locked ? [] : columnSamples(table.rows, column.index)}
            onChange={(field) => onMappingChange(column.index, field)}
          />
        ))}
      </div>

      <section aria-labelledby={`${ids}-preview`} className="flex flex-col gap-3">
        <h3 id={`${ids}-preview`} className="font-semibold">
          Tak zapiszemy pierwsze klientki
        </h3>
        <ul className="flex flex-col gap-2" data-testid="import-mapping-preview">
          {preview.map((row) => (
            <li key={row.rowNumber} className="rounded-md border px-3 py-2 text-sm">
              {row.client ? (
                <>
                  <p className="break-words font-medium">
                    {row.client.firstName} {row.client.lastName}
                  </p>
                  {(row.client.phone || row.client.email) && (
                    <p className="break-words text-muted-foreground">
                      {[row.client.phone, row.client.email].filter(Boolean).join(" · ")}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">Wiersz {row.rowNumber}: do poprawy</p>
              )}
            </li>
          ))}
        </ul>
        {canSwapNames(mapping) && (
          <Button
            variant="outline"
            className="min-h-11 w-full sm:w-auto sm:self-start"
            aria-pressed={swapNames}
            data-testid="import-swap-names"
            onClick={() => onSwapNamesChange(!swapNames)}
          >
            <ArrowLeftRight aria-hidden="true" />
            Zamień imię z nazwiskiem
          </Button>
        )}
      </section>

      {!nameOk && (
        <p
          id={`${ids}-name-required`}
          role="status"
          aria-live="polite"
          className="text-sm text-destructive"
          data-testid="import-name-required"
        >
          {NAME_COLUMN_REQUIRED_TEXT}
        </p>
      )}
      <Button
        className="min-h-11 w-full sm:w-auto sm:self-start"
        disabled={!nameOk}
        aria-describedby={nameOk ? undefined : `${ids}-name-required`}
        data-testid="import-mapping-continue"
        onClick={onContinue}
      >
        Dalej: podgląd
      </Button>
    </section>
  );
}
