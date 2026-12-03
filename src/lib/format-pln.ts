/**
 * Kwota w złotych do pokazania w raportach i finansach: "32 640,00 zł".
 *
 * Przyjmuje liczbę albo napis z bazy (kolumny numeric przychodzą jako "32640.00").
 * Zawsze dwa miejsca po przecinku i separator tysięcy także dla kwot czterocyfrowych
 * ("1 234,50 zł"). Bez `useGrouping: "always"` polska reguła grupuje dopiero
 * od 10 000 i kolumny w tabelach nie trzymają się jednego wzoru.
 *
 * Separator tysięcy i odstęp przed "zł" to twarda spacja (U+00A0) — kwota nie
 * łamie się na końcu wiersza.
 *
 * Wartość nieczytelna (null, undefined, pusty napis, napis z przecinkiem
 * dziesiętnym, NaN, nieskończoność) daje "—", a nie "0,00 zł": w raporcie
 * pieniędzy brak danych nie może udawać zera.
 *
 * Inne formatery złotówek mają inny kontrakt i zostają bez zmian:
 * `formatZl` w plan-price.ts (grosze, cena planu bez ",00"),
 * `formatPrice` w dashboard-types.ts i `formatZl` w profilu salonu (bez groszy
 * przy pełnych złotych, bez grupowania czterech cyfr).
 */

export const MISSING_AMOUNT = "—";

const PLN_FORMAT = new Intl.NumberFormat("pl-PL", {
  style: "currency",
  currency: "PLN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: "always",
  // Minus tylko dla kwot ujemnych po zaokrągleniu: -0 i -0,001 dają "0,00 zł".
  signDisplay: "negative",
});

function toAmount(amount: number | string | null | undefined): number | null {
  if (amount === null || amount === undefined) {
    return null;
  }
  if (typeof amount === "number") {
    return Number.isFinite(amount) ? amount : null;
  }
  const text = amount.trim();
  // Number("") to 0 — pusty napis to brak danych, nie zero.
  if (text === "") {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** 32640 → "32 640,00 zł", "80.00" → "80,00 zł", null → "—". */
export function formatPLN(amount: number | string | null | undefined): string {
  const value = toAmount(amount);
  return value === null ? MISSING_AMOUNT : PLN_FORMAT.format(value);
}
