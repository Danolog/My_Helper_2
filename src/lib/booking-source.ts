import { z } from "zod";

/**
 * Źródło rezerwacji online: skąd klientka przyszła do formularza rezerwacji
 * (link z wizytówki, kod QR, Instagram…). Salon widzi z tego raport
 * „Skąd przyszły rezerwacje”.
 *
 * Jedna zamknięta lista w jednym miejscu: z niej biorą wartości parametr
 * w adresie, walidacja żądania, ograniczenie CHECK w bazie
 * (`appointments_booking_source_valid`, `src/lib/schema.ts`) i etykiety raportu.
 * Dowolny tekst z adresu nigdy nie trafia do bazy — wartość spoza listy
 * oznacza brak źródła, bez błędu dla klientki.
 *
 * Znacznik jedzie wyłącznie w adresie strony (`?zrodlo=…`) w obrębie jednej
 * ścieżki rezerwacji. Nie zapisujemy go w przeglądarce (ciasteczko, pamięć
 * lokalna, pamięć sesji): taki zapis nie jest potrzebny do rezerwacji i wymagałby
 * zgody klientki na zapis informacji w urządzeniu.
 *
 * Moduł nie zależy od bazy ani od Reacta, więc nadaje się też na przyszły
 * znacznik źródła rejestracji salonu (wtedy własna lista obok tej).
 */

/** Nazwa parametru w adresie: `/s/<adres>?zrodlo=instagram` (ASCII, bo trafia do linków). */
export const BOOKING_SOURCE_PARAM = "zrodlo"; // polish-diacritics-ignore

/**
 * Dozwolone wartości z etykietami dla salonu. Kolejność = kolejność wierszy
 * raportu. Dopisanie wartości wymaga migracji (CHECK w bazie generuje się
 * z tej listy — `pnpm db:generate` pokaże zmianę).
 */
export const BOOKING_SOURCES = [
  { value: "link", label: "Link do wizytówki" },
  { value: "qr", label: "Kod QR" },
  { value: "google", label: "Wizytówka Google" },
  { value: "instagram", label: "Instagram" },
  { value: "facebook", label: "Facebook" },
  { value: "okienko", label: "Grafika z wolnym terminem" },
  { value: "post", label: "Post z wizyty" },
  { value: "krag", label: "Polecenie salonu z okolicy" },
  { value: "miasto", label: "Strona miasta" },
  { value: "bon", label: "Bon podarunkowy" },
] as const;

export type BookingSource = (typeof BOOKING_SOURCES)[number]["value"];

export const BOOKING_SOURCE_VALUES: readonly BookingSource[] = BOOKING_SOURCES.map((s) => s.value);

/** Najdłuższa wartość z listy — dłuższego tekstu nie ma sensu nawet porównywać. */
const MAX_SOURCE_LENGTH = Math.max(...BOOKING_SOURCE_VALUES.map((v) => v.length));

const SOURCE_LABELS: Record<BookingSource, string> = Object.fromEntries(
  BOOKING_SOURCES.map((s) => [s.value, s.label]),
) as Record<BookingSource, string>;

/** Etykieta wiersza raportu dla wizyt online bez znacznika. */
export const NO_BOOKING_SOURCE_LABEL = "Bez oznaczenia źródła";

export function isBookingSource(value: unknown): value is BookingSource {
  return typeof value === "string" && (BOOKING_SOURCE_VALUES as readonly string[]).includes(value);
}

/**
 * Wartość z adresu albo z żądania → źródło z listy albo null.
 * Wielkość liter i spacje na brzegach bez znaczenia (`?zrodlo=Instagram` z ręcznie
 * przepisanego linku też się liczy); wszystko inne → null, nigdy wyjątek.
 */
export function parseBookingSource(value: unknown): BookingSource | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > MAX_SOURCE_LENGTH) return null;
  return isBookingSource(normalized) ? normalized : null;
}

export function bookingSourceLabel(source: BookingSource): string {
  return SOURCE_LABELS[source];
}

/** Źródło z części zapytania adresu (`window.location.search` albo `URLSearchParams`). */
export function bookingSourceFromSearch(search: string | URLSearchParams): BookingSource | null {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  return parseBookingSource(params.get(BOOKING_SOURCE_PARAM));
}

/**
 * Adres wewnętrzny z dopisanym źródłem (np. link „Zarezerwuj wizytę” na stronie
 * salonu). Bez źródła — adres bez zmian. Zachowuje istniejące parametry.
 */
export function withBookingSource(href: string, source: BookingSource | null): string {
  if (!source) return href;
  const [path, query = ""] = href.split("?", 2) as [string, string?];
  const params = new URLSearchParams(query);
  params.set(BOOKING_SOURCE_PARAM, source);
  return `${path}?${params.toString()}`;
}

/**
 * Pole żądania utworzenia wizyty. Wartość spoza listy (albo nie-tekst) daje
 * null zamiast 400: zły albo stary link nie może zablokować klientce rezerwacji.
 */
export const bookingSourceField = z
  .unknown()
  .transform((value) => parseBookingSource(value))
  .optional();
