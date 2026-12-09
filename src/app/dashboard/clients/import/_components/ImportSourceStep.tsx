"use client";

import { ClipboardPaste, FileSpreadsheet, Smartphone, Store } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { IMPORT_READ_ONLY_TEXT, SOURCE_TEXTS, type ImportSourceKind } from "@/lib/client-import/texts";
import type { ImportDpaStatus } from "../_hooks/use-import-dpa-status";
import { ImportDpaAcceptance } from "./ImportDpaAcceptance";
import { ImportStepCounter, type ImportStepPosition } from "./ImportStepCounter";

const SOURCE_ORDER: readonly ImportSourceKind[] = ["booksy", "sheet", "contacts", "paste"];

const SOURCE_ICONS: Record<ImportSourceKind, LucideIcon> = {
  booksy: Store,
  sheet: FileSpreadsheet,
  contacts: Smartphone,
  paste: ClipboardPaste,
};

/**
 * Krok 1 „Skąd masz listę?” (spec sekcja 3). Salon bez akceptacji bieżącej wersji
 * umowy powierzenia widzi zamiast kafelków akceptację umowy (#840/#841; wcześniej
 * „Napisz do nas”, W1, E-7). Salon w trybie tylko do odczytu widzi zamiast
 * kafelków wyjaśnienie (403 `SALON_READ_ONLY` to nie błąd sieci).
 */
export function ImportSourceStep({
  dpaStatus,
  dpaOutdated = false,
  onRetry,
  onDpaAccepted,
  onSelect,
  position,
}: {
  dpaStatus: ImportDpaStatus;
  /** Akceptacja starszej wersji umowy: tekst o zmianie umowy zamiast „brak akceptacji”. */
  dpaOutdated?: boolean;
  onRetry: () => void;
  /** Po akceptacji umowy (albo odmowie, która zmienia stan): odświeżenie bramek importu. */
  onDpaAccepted: () => void;
  onSelect: (source: ImportSourceKind) => void;
  /** „Krok 1 z 6” — tylko przy kafelkach, nie na ekranach stanu. */
  position?: ImportStepPosition | undefined;
}) {
  if (dpaStatus === "checking") {
    return (
      <div role="status" className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Spinner size="sm" />
        Sprawdzamy, czy możesz przenieść klientki…
      </div>
    );
  }

  if (dpaStatus === "required") {
    return (
      <Card data-testid="import-dpa-required">
        <CardContent className="flex flex-col gap-4 py-6">
          <ImportDpaAcceptance outdated={dpaOutdated} onAccepted={onDpaAccepted} />
        </CardContent>
      </Card>
    );
  }

  if (dpaStatus === "readOnly") {
    return (
      <Card data-testid="import-read-only">
        <CardContent className="flex flex-col gap-4 py-6">
          <p className="text-base">{IMPORT_READ_ONLY_TEXT}</p>
        </CardContent>
      </Card>
    );
  }

  if (dpaStatus === "error") {
    return (
      <Card data-testid="import-dpa-error">
        <CardContent className="flex flex-col gap-4 py-6">
          <p role="alert" className="text-base">
            Nie udało się sprawdzić, czy możesz przenieść klientki. Spróbuj jeszcze raz za chwilę.
          </p>
          <Button variant="outline" className="min-h-11 self-start" onClick={onRetry}>
            Spróbuj ponownie
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <section aria-labelledby="import-source-heading" className="flex flex-col gap-4">
      <h2 id="import-source-heading" className="text-lg font-semibold">
        <ImportStepCounter position={position} />
        Skąd masz listę?
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {SOURCE_ORDER.map((kind) => {
          const Icon = SOURCE_ICONS[kind];
          const text = SOURCE_TEXTS[kind];
          const descId = `import-source-${kind}-howto`;
          return (
            <li key={kind}>
              <Card className="h-full">
                <CardContent className="flex h-full flex-col gap-3 py-4">
                  <div className="flex items-center gap-2">
                    <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                    <h3 className="font-semibold">{text.title}</h3>
                  </div>
                  <p id={descId} className="text-sm text-muted-foreground">
                    {text.howTo}
                  </p>
                  <Button
                    variant="outline"
                    className="mt-auto min-h-11 w-full"
                    aria-describedby={descId}
                    data-testid={`import-source-${kind}`}
                    onClick={() => onSelect(kind)}
                  >
                    {text.action}
                  </Button>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
