import { stepCounterText, type ImportSourceKind } from "@/lib/client-import/texts";

export type ImportStepName = "source" | "input" | "mapping" | "preview" | "confirm" | "result";

export interface ImportStepPosition {
  current: number;
  total: number;
}

const STEPS: readonly ImportStepName[] = ["source", "input", "mapping", "preview", "confirm", "result"];

/**
 * Numer kroku i liczba kroków (recenzja #690, Mila pkt 2). Liczone ze źródła
 * wybranego w kroku 1, nie z typu wczytanego pliku: przy „Kontakty z telefonu”
 * krok dopasowania kolumn znika, więc od początku jest „z 5”. Przed wyborem
 * źródła (krok 1) — „z 6”.
 */
export function importStepPosition(step: ImportStepName, source: ImportSourceKind | null): ImportStepPosition {
  const steps = source === "contacts" ? STEPS.filter((s) => s !== "mapping") : STEPS;
  const index = steps.indexOf(step);
  return { current: index + 1, total: steps.length };
}

/**
 * „Krok X z N” jako pierwsza linia nagłówka h2 kroku: ClientImportFlow
 * przenosi fokus na h2, więc czytnik ogłasza numer po zmianie kroku. Spacja
 * za blokiem oddziela numer od tytułu w nazwie nagłówka. Ekrany stanu
 * (sprawdzanie umowy, „Napisz do nas”, błędy) go nie pokazują.
 */
export function ImportStepCounter({ position }: { position?: ImportStepPosition | undefined }) {
  if (!position) return null;
  return (
    <>
      <span className="block text-sm font-normal text-muted-foreground" data-testid="import-step-counter">
        {stepCounterText(position.current, position.total)}
      </span>{" "}
    </>
  );
}
