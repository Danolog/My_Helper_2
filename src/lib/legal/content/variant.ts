/**
 * Wersja dokumentu prawnego powstała z innej wersji przez wymianę fragmentów.
 *
 * Każdy zamieniany fragment musi wystąpić w tekście dokładnie raz. Inaczej moduł
 * rzuca błąd przy wczytaniu, więc zmiana tekstu bazowego, która rozjedzie się
 * z listą zamian, nie przejdzie testów. Wtedy poprawia się fragment w liście
 * zamian albo tekst bazowy; zamian nie osłabia się (krótszy fragment, usunięta
 * zamiana), żeby test przeszedł.
 */
export type LegalTextChange = readonly [from: string, to: string];

export function withLegalChanges(base: string, changes: readonly LegalTextChange[]): string {
  let text = base;
  for (const [from, to] of changes) {
    const first = text.indexOf(from);
    if (first < 0 || text.indexOf(from, first + 1) >= 0) {
      throw new Error(`Fragment do zamiany musi wystąpić dokładnie raz: "${from.slice(0, 60)}"`);
    }
    text = text.slice(0, first) + to + text.slice(first + from.length);
  }
  return text;
}
