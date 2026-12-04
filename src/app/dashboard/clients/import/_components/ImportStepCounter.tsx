import { stepCounterText, type ImportSourceKind } from "@/lib/client-import/texts";

export type ImportStepName = "source" | "input" | "mapping" | "preview" | "confirm" | "result";

export interface ImportStepPosition {
  current: number;
  total: number;
}

const STEPS: readonly ImportStepName[] = ["source", "input", "mapping", "preview", "confirm", "result"];

/**
 * Numer kroku i liczba kroków (recenzje #690 i #698, Mila). Kroki 1–2 liczymy
 * ze źródła wybranego w kroku 1: przy „Kontakty z telefonu” jest „z 5”, przed
 * wyborem źródła „z 6”. Od kroku 3 liczymy z faktycznie wczytanego pliku
 * (`hasMapping`: vCard = bez dopasowania kolumn = 5 kroków, reszta = 6), bo
 * `accept` w polu pliku nie gwarantuje typu. Krok spoza drogi (dopasowanie
 * kolumn bez dopasowania) zwraca undefined: brak licznika, nigdy „Krok 0”
 * ani wyjątek w renderze (recenzja #698, B-2).
 */
export function importStepPosition(
  step: ImportStepName,
  source: ImportSourceKind | null,
  hasMapping?: boolean
): ImportStepPosition | undefined {
  const mapped = hasMapping ?? source !== "contacts";
  const steps = mapped ? STEPS : STEPS.filter((s) => s !== "mapping");
  const index = steps.indexOf(step);
  if (index < 0) return undefined;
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
