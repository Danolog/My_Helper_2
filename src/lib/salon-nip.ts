/**
 * NIP salonu (sprzedawcy). Salon nie ma kolumny NIP: numer leży w `salons.settingsJson.nip`
 * (bez migracji, jak adres klauzuli salonu), zapisywany przez PUT /api/salons/[id] jednym
 * wyrażeniem jsonb na tym kluczu. Potrzebny do bonów podarunkowych (dane sprzedawcy na bonie,
 * ocena prawna: salon jest stroną umowy), wymagany przy włączeniu modułu bonów.
 *
 * W zapisie zawsze 10 cyfr bez kresek i przedrostka „PL”; numer przechodzi sumę kontrolną
 * (wagi 6, 5, 7, 2, 3, 4, 5, 6, 7; reszta z dzielenia przez 11 = ostatnia cyfra, reszta 10
 * nie występuje w poprawnym numerze). Plik bez zależności serwerowych: czyta go też panel.
 */

export const SALON_NIP_KEY = "nip";
export const SALON_NIP_INVALID_MESSAGE = "Niepoprawny NIP. Wpisz 10 cyfr numeru NIP salonu.";
/** Najdłuższy wpis w polu: 10 cyfr z kreskami, spacjami i przedrostkiem „PL”. */
export const SALON_NIP_INPUT_MAX_LENGTH = 20;

const WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7] as const;

/**
 * NIP w postaci do zapisu (10 cyfr) albo null, gdy wpis nie jest poprawnym numerem.
 * Przyjmuje kreski, spacje i przedrostek „PL” (np. „PL 123-456-32-18”).
 */
export function parseSalonNip(input: unknown): string | null {
  if (typeof input !== "string" || input.length > SALON_NIP_INPUT_MAX_LENGTH) return null;
  const digits = input.replace(/[\s-]/g, "").replace(/^PL/i, "");
  if (!/^\d{10}$/.test(digits)) return null;
  const sum = WEIGHTS.reduce((acc, w, i) => acc + w * Number(digits[i]), 0);
  const check = sum % 11;
  if (check === 10 || check !== Number(digits[9])) return null;
  return digits;
}

/** NIP zapisany w ustawieniach salonu albo null (brak albo niepoprawny wpis). */
export function readSalonNip(settingsJson: unknown): string | null {
  if (!settingsJson || typeof settingsJson !== "object") return null;
  return parseSalonNip((settingsJson as Record<string, unknown>)[SALON_NIP_KEY]);
}
