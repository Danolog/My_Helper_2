"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { RawImportRow } from "@/lib/client-import/columns";
import type { ImportDraft } from "@/lib/client-import/mapping";
import { foldForMatch, type ExistingClientKeys } from "@/lib/client-import/normalize";
import {
  DUPLICATE_EXISTING_TEXT,
  PREVIEW_EMPTY_GROUP_TEXT,
  PREVIEW_GROUP_HINTS,
  PREVIEW_GROUP_LABELS,
  PREVIEW_GROUP_ORDER,
  ROW_ERROR_TEXTS,
  ROW_WARNING_TEXTS,
  VCARD_SELECT_HINT,
  duplicateInFileText,
  duplicatesHeadingText,
  rowLabel,
  type PreviewGroup,
} from "@/lib/client-import/review-texts";
import {
  classifyImportRows,
  type ClassifiedImport,
  type ImportClient,
  type ImportRowResult,
} from "@/lib/client-import/rows";
import { ImportStepCounter, type ImportStepPosition } from "./ImportStepCounter";

/** Ile wierszy grupy pokazujemy naraz (2000 kart na telefonie to za dużo). */
export const PREVIEW_PAGE_SIZE = 50;

export function previewGroupOf(row: ImportRowResult): PreviewGroup {
  if (row.status === "invalid") return "invalid";
  if (row.status !== "ready") return "duplicate";
  return row.warnings.length > 0 ? "warning" : "ready";
}

/** Klasyfikacja podglądu: te same funkcje i klucze co na serwerze (sekcja 5). */
export function classifyDraft(draft: ImportDraft, keys: ExistingClientKeys | null): ClassifiedImport {
  return classifyImportRows(draft.rows, {
    ...(keys ? { existing: keys } : {}),
    includeNotes: draft.notesMapped,
  });
}

/**
 * Wiersze do wysłania: tylko „Gotowe” i „Z uwagą”; przy kontaktach z telefonu
 * (`selected` ≠ null) tylko zaznaczone. `rowNumbers[i]` to numer wiersza pliku
 * dla `clients[i]` — serwer numeruje pozycje żądania od 1.
 */
export function sendableRows(
  classified: ClassifiedImport,
  selected: ReadonlySet<number> | null
): { clients: ImportClient[]; rowNumbers: number[] } {
  const clients: ImportClient[] = [];
  const rowNumbers: number[] = [];
  for (const row of classified.rows) {
    if (row.status !== "ready" || !row.client) continue;
    if (selected && !selected.has(row.rowNumber)) continue;
    clients.push(row.client);
    rowNumbers.push(row.rowNumber);
  }
  return { clients, rowNumbers };
}

function rawName(raw: RawImportRow | undefined): string {
  if (!raw) return "";
  const split = [raw.firstName, raw.lastName].filter((s) => s && s.trim() !== "").join(" ");
  return (split || raw.fullName || "").replace(/\s+/g, " ").trim();
}

function rowName(row: ImportRowResult, raw: RawImportRow | undefined): string {
  if (row.client) return `${row.client.firstName} ${row.client.lastName}`.trim();
  return rawName(raw) || "(bez imienia)";
}

function rowReasons(row: ImportRowResult): string[] {
  if (row.status === "invalid") return row.errors.map((e) => ROW_ERROR_TEXTS[e]);
  if (row.status === "duplicateExisting") return [DUPLICATE_EXISTING_TEXT];
  if (row.status === "duplicateInFile") return [duplicateInFileText(row.duplicateOfRow)];
  return row.warnings.map((w) => ROW_WARNING_TEXTS[w]);
}

/**
 * Pierwsza niepusta grupa w kolejności `PREVIEW_GROUP_ORDER`: lista bez nazwisk
 * (Gotowe = 0, wszystko w „Z uwagą”) nie otwiera się na pustej zakładce
 * (recenzja #693, Mila U-7). Wszystkie puste → „Gotowe”.
 */
export function firstNonEmptyGroup(counts: Record<PreviewGroup, number>): PreviewGroup {
  return PREVIEW_GROUP_ORDER.find((g) => counts[g] > 0) ?? "ready";
}

/** Wyszukiwanie bez wielkości liter i polskich znaków („lukasz” znajdzie „Łukasz”). */
function normalizeSearch(s: string): string {
  return foldForMatch(s).replace(/\s+/g, " ").trim();
}

/**
 * Krok 4 „Podgląd i sprawdzenie” (spec sekcja 3 i 5): cztery liczby (Gotowe,
 * Z uwagą, Duplikaty, Do poprawy), pod spodem lista wybranej grupy — karta
 * na klientkę, numer wiersza i powód słowami. Do importu idą tylko Gotowe
 * i Z uwagą. Przy kontaktach z telefonu wszystko jest odznaczone,
 * z wyszukiwarką i „Zaznacz wszystkie”.
 *
 * Duplikaty z kartoteką liczy podgląd z kluczy `GET …/import/keys`; prawdą
 * jest serwer, który sprawdza je jeszcze raz w transakcji zapisu.
 */
export function ImportPreviewStep({
  draft,
  classified,
  selected,
  onSelectedChange,
  onContinue,
  onBack,
  onRestart,
  position,
}: {
  draft: ImportDraft;
  classified: ClassifiedImport;
  /** null = wszystkie Gotowe i Z uwagą (pliki, wklejanie); zbiór = wybór kontaktów. */
  selected: ReadonlySet<number> | null;
  onSelectedChange: (next: ReadonlySet<number>) => void;
  onContinue: () => void;
  onBack: (() => void) | null;
  onRestart: () => void;
  position?: ImportStepPosition | undefined;
}) {
  const counts = useMemo(() => {
    const c: Record<PreviewGroup, number> = { ready: 0, warning: 0, duplicate: 0, invalid: 0 };
    for (const row of classified.rows) c[previewGroupOf(row)] += 1;
    return c;
  }, [classified]);

  // Zakładka startowa wynika z liczb, więc przelicza się, gdy lista się zmieni przy otwartym podglądzie
  // (np. odświeżone klucze); wybór użytkownika ma pierwszeństwo (recenzja #699, Leo N-1).
  const [chosenGroup, setChosenGroup] = useState<PreviewGroup | null>(null);
  const group = chosenGroup ?? firstNonEmptyGroup(counts);
  const [limit, setLimit] = useState(PREVIEW_PAGE_SIZE);
  const [query, setQuery] = useState("");
  const selecting = selected !== null;

  const rawByNumber = useMemo(() => new Map(draft.rows.map((r) => [r.rowNumber, r])), [draft.rows]);

  const needle = normalizeSearch(query);
  const matches = (row: ImportRowResult) =>
    needle === "" || normalizeSearch(rowName(row, rawByNumber.get(row.rowNumber))).includes(needle);

  const groupRows = classified.rows.filter((r) => previewGroupOf(r) === group && matches(r));
  const shown = groupRows.slice(0, limit);
  const groupHeading =
    group === "duplicate"
      ? duplicatesHeadingText(
          groupRows.filter((r) => r.status === "duplicateExisting").length,
          groupRows.filter((r) => r.status === "duplicateInFile").length
        )
      : `${PREVIEW_GROUP_LABELS[group]}: ${groupRows.length}`;
  const toSend = sendableRows(classified, selected).clients.length;

  function toggle(rowNumber: number, on: boolean) {
    if (!selected) return;
    const next = new Set(selected);
    if (on) next.add(rowNumber);
    else next.delete(rowNumber);
    onSelectedChange(next);
  }

  /** „Zaznacz wszystkie” / „Odznacz wszystkie” — dla kontaktów pasujących do wyszukiwania. */
  function selectMatching(on: boolean) {
    if (!selected) return;
    const next = new Set(selected);
    for (const row of classified.rows) {
      if (row.status !== "ready" || !matches(row)) continue;
      if (on) next.add(row.rowNumber);
      else next.delete(row.rowNumber);
    }
    onSelectedChange(next);
  }

  return (
    <section aria-labelledby="import-preview-heading" className="flex flex-col gap-4" data-testid="import-preview">
      <h2 id="import-preview-heading" className="text-lg font-semibold">
        <ImportStepCounter position={position} />
        Sprawdź listę
      </h2>
      <p className="text-sm text-muted-foreground" data-testid="import-preview-total">
        Wczytane wiersze: {draft.rows.length}
      </p>

      <div className="grid grid-cols-2 gap-2" role="group" aria-label="Grupy podglądu">
        {PREVIEW_GROUP_ORDER.map((g) => (
          <Button
            key={g}
            type="button"
            variant={group === g ? "default" : "outline"}
            className="h-auto min-h-11 flex-col items-start gap-0 py-2 text-left"
            aria-pressed={group === g}
            data-testid={`import-preview-tab-${g}`}
            onClick={() => {
              setChosenGroup(g);
              setLimit(PREVIEW_PAGE_SIZE);
            }}
          >
            <span className="text-lg font-semibold" data-testid={`import-preview-count-${g}`}>
              {counts[g]}
            </span>
            <span className="text-sm">{PREVIEW_GROUP_LABELS[g]}</span>
          </Button>
        ))}
      </div>

      {selecting && (
        <Card>
          <CardContent className="flex flex-col gap-3 py-4">
            <p className="text-sm">{VCARD_SELECT_HINT}</p>
            <div className="flex flex-col gap-1">
              <Label htmlFor="import-preview-search">Szukaj kontaktu</Label>
              <Input
                id="import-preview-search"
                type="search"
                className="min-h-11 text-base"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(PREVIEW_PAGE_SIZE);
                }}
                data-testid="import-preview-search"
              />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                data-testid="import-preview-select-all"
                onClick={() => selectMatching(true)}
              >
                Zaznacz wszystkie
              </Button>
              <Button type="button" variant="ghost" className="min-h-11" onClick={() => selectMatching(false)}>
                Odznacz wszystkie
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="font-semibold" data-testid="import-preview-group-heading">
          {groupHeading}
        </h3>
        <p className="text-sm text-muted-foreground" data-testid="import-preview-group-hint">
          {counts[group] === 0 ? PREVIEW_EMPTY_GROUP_TEXT : PREVIEW_GROUP_HINTS[group]}
        </p>
        {groupRows.length > 0 && (
          <ul className="flex flex-col gap-2" data-testid="import-preview-list">
            {shown.map((row) => {
              const name = rowName(row, rawByNumber.get(row.rowNumber));
              const reasons = rowReasons(row);
              const contact = row.client ? (row.client.phone ?? row.client.email) : null;
              const checkable = selecting && row.status === "ready";
              const checkId = `import-preview-check-${row.rowNumber}`;
              return (
                <li key={row.rowNumber} data-testid={`import-preview-row-${row.rowNumber}`}>
                  <Card>
                    <CardContent className="flex items-start gap-3 py-3">
                      {checkable && (
                        <Checkbox
                          id={checkId}
                          className="mt-1"
                          checked={selected?.has(row.rowNumber) ?? false}
                          onCheckedChange={(v) => toggle(row.rowNumber, v === true)}
                          data-testid={checkId}
                        />
                      )}
                      <div className="flex min-w-0 flex-col gap-1">
                        {checkable ? (
                          <Label htmlFor={checkId} className="break-words font-medium">
                            {name}
                          </Label>
                        ) : (
                          <span className="break-words font-medium">{name}</span>
                        )}
                        <span className="break-words text-sm text-muted-foreground">
                          {rowLabel(row.rowNumber)}
                          {contact ? ` · ${contact}` : ""}
                        </span>
                        {reasons.length > 0 && <span className="text-sm">{reasons.join(", ")}</span>}
                      </div>
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
        {groupRows.length > shown.length && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11 self-start"
            onClick={() => setLimit((n) => n + PREVIEW_PAGE_SIZE)}
          >
            Pokaż kolejne
          </Button>
        )}
      </div>

      <p role="status" className="text-sm font-medium" data-testid="import-preview-to-send">
        {toSend === 0
          ? selecting
            ? "Zaznacz klientki, które chcesz dodać."
            : "Nie ma klientek do dodania. Popraw plik i wczytaj go jeszcze raz."
          : `Do dodania: ${toSend}`}
      </p>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button className="min-h-11" disabled={toSend === 0} data-testid="import-preview-continue" onClick={onContinue}>
          Dalej: potwierdzenie
        </Button>
        {onBack && (
          <Button variant="outline" className="min-h-11" data-testid="import-back-to-mapping" onClick={onBack}>
            Wróć do dopasowania kolumn
          </Button>
        )}
        <Button variant="ghost" className="min-h-11" onClick={onRestart}>
          Zacznij od nowa
        </Button>
      </div>
    </section>
  );
}
