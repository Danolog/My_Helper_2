/**
 * Generator cennika — dane, walidacja i układ, bez stanu i bez przeglądarki.
 * Wszystko liczy się u użytkownika; nic stąd nie trafia na serwer. Rysowanie
 * PDF i grafiki: `price-list-export.ts` (ładowany dopiero po kliknięciu).
 */
import { z } from "zod";
import { NBSP, parseDecimalInput } from "@/lib/free-tools/empty-slots";

export const PRICE_LIST_LIMITS = {
  maxServices: 40,
  salonNameMax: 60,
  serviceNameMax: 80,
  price: { min: 0, max: 100_000 },
  duration: { min: 5, max: 600 },
} as const;

/**
 * Dopisek na pobranym pliku. Warunek z oceny prawnej: informacja o dopisku
 * jest widoczna przed pobraniem (podgląd pokazuje ten sam tekst).
 */
export const PRICE_LIST_FOOTER = "Cennik przygotowany w MyHelper";

/** Tytuł, gdy salon nie wpisał nazwy. */
export const PRICE_LIST_DEFAULT_TITLE = "Cennik";

export interface ServiceRowValues {
  name: string;
  price: string;
  duration: string;
}

export interface PriceListFormValues {
  salonName: string;
  services: ServiceRowValues[];
}

export function emptyServiceRow(): ServiceRowValues {
  return { name: "", price: "", duration: "" };
}

/** Cena: liczba nieujemna z co najwyżej dwoma miejscami po przecinku (grosze). */
const priceField = z.string().transform((raw, ctx) => {
  const withoutCurrency = raw.replace(/zł/i, "");
  const value = parseDecimalInput(withoutCurrency);
  if (value === null) {
    ctx.addIssue({ code: "custom", message: "Cena: wpisz liczbę, np. 120 albo 99,50." });
    return z.NEVER;
  }
  // Liczba miejsc po przecinku sprawdzana na tekście: mnożenie przez 100
  // dawałoby błędy zaokrągleń (0,29 × 100 = 28,999…).
  if (!/^\d+([.,]\d{1,2})?$/.test(withoutCurrency.replace(/\s/g, ""))) {
    ctx.addIssue({ code: "custom", message: "Cena: najwyżej dwa miejsca po przecinku." });
    return z.NEVER;
  }
  const { min, max } = PRICE_LIST_LIMITS.price;
  if (value < min || value > max) {
    ctx.addIssue({ code: "custom", message: `Cena: od ${min} do ${max} zł.` });
    return z.NEVER;
  }
  return value;
});

/** Czas w minutach, pole opcjonalne: puste = cennik bez czasu przy tej usłudze. */
const durationField = z.string().transform((raw, ctx): number | null => {
  const trimmed = raw.replace(/min/i, "").trim();
  if (trimmed === "") return null;
  const value = parseDecimalInput(trimmed);
  const { min, max } = PRICE_LIST_LIMITS.duration;
  if (value === null || !Number.isInteger(value)) {
    ctx.addIssue({ code: "custom", message: "Czas: wpisz pełne minuty, np. 45." });
    return z.NEVER;
  }
  if (value < min || value > max) {
    ctx.addIssue({ code: "custom", message: `Czas: od ${min} do ${max} minut.` });
    return z.NEVER;
  }
  return value;
});

const serviceRowSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Nazwa usługi: wpisz nazwę.")
    .max(PRICE_LIST_LIMITS.serviceNameMax, `Nazwa usługi: najwyżej ${PRICE_LIST_LIMITS.serviceNameMax} znaków.`),
  price: priceField,
  duration: durationField,
});

export const priceListSchema = z.object({
  salonName: z
    .string()
    .trim()
    .max(PRICE_LIST_LIMITS.salonNameMax, `Nazwa salonu: najwyżej ${PRICE_LIST_LIMITS.salonNameMax} znaków.`),
  services: z
    .array(serviceRowSchema)
    .min(1, "Dodaj co najmniej jedną usługę.")
    .max(PRICE_LIST_LIMITS.maxServices, `Najwyżej ${PRICE_LIST_LIMITS.maxServices} usług.`),
});

export type PriceList = z.output<typeof priceListSchema>;
export type PriceListService = PriceList["services"][number];
export type ServiceRowField = keyof ServiceRowValues;

export interface PriceListErrors {
  salonName?: string;
  list?: string;
  services: Record<number, Partial<Record<ServiceRowField, string>>>;
}

export type PriceListEvaluation = { ok: true; priceList: PriceList } | { ok: false; errors: PriceListErrors };

/** Wiersz bez żadnego wpisu nie jest błędem — po prostu go pomijamy. */
function isBlankRow(row: ServiceRowValues): boolean {
  return row.name.trim() === "" && row.price.trim() === "" && row.duration.trim() === "";
}

/**
 * Walidacja całego cennika. Puste wiersze są pomijane, ale numery błędów
 * odnoszą się do wierszy formularza (indeksy sprzed pominięcia).
 */
export function evaluatePriceList(values: PriceListFormValues): PriceListEvaluation {
  const kept = values.services
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !isBlankRow(row));
  const parsed = priceListSchema.safeParse({
    salonName: values.salonName,
    services: kept.map(({ row }) => row),
  });
  if (parsed.success) return { ok: true, priceList: parsed.data };

  const errors: PriceListErrors = { services: {} };
  for (const issue of parsed.error.issues) {
    const [first, keptIndex, fieldName] = issue.path;
    if (first === "salonName") {
      errors.salonName ??= issue.message;
    } else if (first === "services" && typeof keptIndex === "number" && typeof fieldName === "string") {
      const formIndex = kept[keptIndex]?.index ?? keptIndex;
      const rowErrors = (errors.services[formIndex] ??= {});
      rowErrors[fieldName as ServiceRowField] ??= issue.message;
    } else if (first === "services") {
      errors.list ??= issue.message;
    }
  }
  return { ok: false, errors };
}

/**
 * Lista wklejona z notatek: jedna usługa w linii, pola rozdzielone średnikiem
 * albo tabulatorem (tak kopiuje arkusz): „nazwa; cena; czas”. Czas można
 * pominąć. Puste linie są pomijane, a nadmiar ponad limit odcinany —
 * `truncated` mówi, ile linii nie weszło.
 */
export function parsePastedServices(text: string): { rows: ServiceRowValues[]; truncated: number } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const rows = lines.map((line) => {
    const [name = "", price = "", duration = ""] = line.split(/\t|;/).map((part) => part.trim());
    return { name, price, duration };
  });
  const max = PRICE_LIST_LIMITS.maxServices;
  return { rows: rows.slice(0, max), truncated: Math.max(0, rows.length - max) };
}

/**
 * Łączy wklejone usługi z formularzem: puste wiersze znikają, wklejone trafiają
 * na koniec, ale tylko do limitu usług liczonego razem z już wypełnionymi.
 * `skipped` to wklejone wiersze, na które zabrakło miejsca — komunikat musi
 * mówić o faktycznie wstawionych, a nie o wszystkich wklejonych.
 */
export function mergePastedServices<T extends ServiceRowValues>(
  current: readonly T[],
  pasted: readonly ServiceRowValues[]
): { kept: T[]; inserted: ServiceRowValues[]; skipped: number } {
  const kept = current.filter((row) => row.name.trim() !== "" || row.price.trim() !== "" || row.duration.trim() !== "");
  const room = Math.max(0, PRICE_LIST_LIMITS.maxServices - kept.length);
  const inserted = pasted.slice(0, room);
  return { kept, inserted, skipped: pasted.length - inserted.length };
}

/** „120 zł”, „99,50 zł”, „1 200 zł” (spacje niełamliwe). */
export function formatServicePrice(price: number): string {
  const [whole = "0", fraction] = price.toFixed(2).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const decimals = fraction === "00" ? "" : `,${fraction}`;
  return `${grouped}${decimals}${NBSP}zł`;
}

/** „45 min”, „1 h”, „1 h 30 min”. */
export function formatServiceDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}${NBSP}min`;
  if (rest === 0) return `${hours}${NBSP}h`;
  return `${hours}${NBSP}h ${rest}${NBSP}min`;
}

export function priceListTitle(priceList: Pick<PriceList, "salonName">): string {
  return priceList.salonName === "" ? PRICE_LIST_DEFAULT_TITLE : priceList.salonName;
}

const POLISH_TO_ASCII: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
};

/** Nazwa pliku z nazwy salonu: `cennik-salon-ania.pdf`, bez nazwy `cennik.pdf`. */
export function priceListFileName(salonName: string, extension: "pdf" | "png"): string {
  const slug = salonName
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, (letter) => POLISH_TO_ASCII[letter] ?? letter)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug === "" ? `cennik.${extension}` : `cennik-${slug}.${extension}`;
}

/**
 * Grafika kwadratowa na Instagram: 1080 × 1080 px (zalecany rozmiar posta).
 * Wiersze zmniejszają się, żeby zmieścić jak najwięcej usług, ale nie poniżej
 * czytelnego minimum; reszta nie wchodzi na grafikę (`hiddenCount`), a strona
 * mówi o tym przed pobraniem.
 */
export const SQUARE_IMAGE = {
  size: 1080,
  padding: 80,
  headerHeight: 190,
  footerHeight: 90,
  maxRowHeight: 84,
  minRowHeight: 44,
  /** Stosunek wielkości tekstu do wysokości wiersza. */
  fontRatio: 0.5,
} as const;

export interface SquareImageLayout {
  rowHeight: number;
  fontSize: number;
  visibleCount: number;
  hiddenCount: number;
}

export function squareImageLayout(serviceCount: number): SquareImageLayout {
  const { size, headerHeight, footerHeight, padding, maxRowHeight, minRowHeight, fontRatio } = SQUARE_IMAGE;
  const available = size - padding * 2 - headerHeight - footerHeight;
  const count = Math.max(0, Math.floor(serviceCount));
  const fitted = count === 0 ? maxRowHeight : Math.floor(available / count);
  const rowHeight = Math.max(minRowHeight, Math.min(maxRowHeight, fitted));
  const capacity = Math.floor(available / rowHeight);
  const visibleCount = Math.min(count, capacity);
  return {
    rowHeight,
    fontSize: Math.round(rowHeight * fontRatio),
    visibleCount,
    hiddenCount: count - visibleCount,
  };
}

/** Odmiana „usługa” po liczebniku: 1 usługa, 2 usługi, 5 usług, 22 usługi. */
export function servicesCountLabel(count: number): string {
  const lastDigit = count % 10;
  const lastTwo = count % 100;
  if (count === 1) return "1 usługa";
  if (lastDigit >= 2 && lastDigit <= 4 && (lastTwo < 12 || lastTwo > 14)) return `${count} usługi`;
  return `${count} usług`;
}
