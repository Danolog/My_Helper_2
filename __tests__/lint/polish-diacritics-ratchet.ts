/**
 * Zapadka strażnika polskich znaków: porównanie bieżących trafień z bazą
 * `polish-diacritics-baseline.json` (plik → {słowo: liczba}).
 *
 * Liczymy per słowo, nie tylko per plik, żeby poprawienie jednego słowa
 * nie „zrobiło miejsca” na nowe inne w tym samym pliku. Baza może tylko
 * maleć: aktualizacja odmawia zapisu, gdy cokolwiek urosło.
 */
import type { DiacriticsHit } from "./polish-diacritics-scanner";

/** Liczba trafień na słowo (małymi literami) w jednym pliku. */
export type WordCounts = Record<string, number>;
/** Ścieżka pliku względem repo → liczby trafień na słowo. */
export type Baseline = Record<string, WordCounts>;

export interface RatchetChange {
  file: string;
  word: string;
  now: number;
  base: number;
}

export interface RatchetDiff {
  /** Słowa z większą liczbą trafień niż w bazie (także nowe pliki i nowe słowa). */
  grown: RatchetChange[];
  /** Słowa z mniejszą liczbą trafień niż w bazie (także usunięte pliki). */
  shrunk: RatchetChange[];
}

const byKey = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key] as T]));

/** Trafienia jednego pliku zliczone per słowo; klucze posortowane. */
export function countWords(hits: readonly DiacriticsHit[]): WordCounts {
  const counts: WordCounts = {};
  for (const { word } of hits) {
    const key = word.toLowerCase();
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return byKey(counts);
}

/** Porównanie bieżących trafień z bazą; wynik posortowany po pliku i słowie. */
export function compareWithBaseline(current: Baseline, baseline: Baseline): RatchetDiff {
  const grown: RatchetChange[] = [];
  const shrunk: RatchetChange[] = [];
  const files = new Set([...Object.keys(current), ...Object.keys(baseline)]);
  for (const file of [...files].sort()) {
    const nowWords = current[file] ?? {};
    const baseWords = baseline[file] ?? {};
    const words = new Set([...Object.keys(nowWords), ...Object.keys(baseWords)]);
    for (const word of [...words].sort()) {
      const now = nowWords[word] ?? 0;
      const base = baseWords[word] ?? 0;
      if (now > base) grown.push({ file, word, now, base });
      else if (now < base) shrunk.push({ file, word, now, base });
    }
  }
  return { grown, shrunk };
}

export const formatChange = ({ file, word, now, base }: RatchetChange): string =>
  `${file}: „${word}” ${now} (baza ${base})`;

/** Treść pliku bazy: pliki i słowa posortowane, `\n` na końcu. */
export function serializeBaseline(baseline: Baseline): string {
  const sorted = Object.fromEntries(Object.keys(baseline).sort().map((file) => [file, byKey(baseline[file] ?? {})]));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

/**
 * Zapisuje bieżący stan jako nową bazę tylko wtedy, gdy nic nie urosło.
 * Wzrost (więcej trafień słowa, nowe słowo, nowy plik) = błąd bez zapisu,
 * bo komenda aktualizacji nie może służyć do „zalegalizowania” nowych błędów.
 */
export function updateBaseline(current: Baseline, baseline: Baseline, write: (content: string) => void): void {
  const { grown } = compareWithBaseline(current, baseline);
  if (grown.length > 0) {
    throw new Error(
      "Baza może tylko maleć — nie zapisano. Popraw teksty na polski z ogonkami (ą ć ę ł ń ó ś ź ż):\n" +
        grown.map(formatChange).join("\n"),
    );
  }
  write(serializeBaseline(current));
}
