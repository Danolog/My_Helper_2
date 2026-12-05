/**
 * Porównanie e-maili przy dopasowaniu karty klienta do kontaktu z formularza:
 * bez spacji na brzegach, małe litery; pusty albo brak = null (nie pasuje do
 * niczego). Ta sama postać, którą baza porównuje w blokadzie rezerwacji online.
 */
export function clientMatchEmailKey(email: string | null | undefined): string | null {
  const key = email?.trim().toLowerCase();
  return key ? key : null;
}
