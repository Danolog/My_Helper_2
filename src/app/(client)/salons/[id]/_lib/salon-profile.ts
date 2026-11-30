import type { CategorizedServiceGroup, SalonDetail, ServiceItem } from "../_types";

/**
 * Klasa nagłówków wizytówki: Fraunces z next/font (zmienna ustawiana tylko na
 * kontenerze tej strony w page.tsx), z szeryfowym zapasem, gdy font się nie
 * załaduje albo komponent renderuje się poza stroną (testy).
 */
export const HEADING_FONT_CLASS =
  "font-[family-name:var(--font-wizytowka),Georgia,serif] font-semibold tracking-[-0.01em]";

const INDUSTRY_LABELS: Readonly<Record<string, string>> = {
  hair_salon: "Salon fryzjerski",
  beauty: "Salon kosmetyczny",
  beauty_salon: "Salon kosmetyczny",
  medical: "Gabinet lekarski",
  spa: "SPA",
  barbershop: "Barber",
  nails: "Paznokcie",
};

export function getIndustryLabel(type: string | null): string | null {
  if (!type) return null;
  return INDUSTRY_LABELS[type] ?? type;
}

const ROLE_LABELS: Readonly<Record<string, string>> = {
  owner: "Właściciel",
  employee: "Pracownik",
  receptionist: "Recepcja",
};

export function getRoleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  if (remaining === 0) return `${hours} h`;
  return `${hours} h ${remaining} min`;
}

const PLN_FORMAT = new Intl.NumberFormat("pl-PL", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** Kwota w złotych: „120 zł”, „99,5 zł”. */
export function formatZl(amount: number): string {
  return `${PLN_FORMAT.format(amount)} zł`;
}

/** Ocena z przecinkiem dziesiętnym: 4.8 → „4,8”. */
export function formatRating(rating: number): string {
  return rating.toLocaleString("pl-PL", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/**
 * Cena w cenniku. Wariant tańszy albo droższy od ceny bazowej daje „od X zł”
 * z najniższą ceną — klientka nie zobaczy na wizycie kwoty niższej niż w cenniku.
 * Cena nieczytelna (pusta, nie-liczba) zwraca null: wiersz pokazuje się bez ceny.
 */
export function servicePriceLabel(service: Pick<ServiceItem, "basePrice" | "variants">): string | null {
  const base = Number.parseFloat(service.basePrice);
  if (!Number.isFinite(base)) return null;

  const variantPrices = service.variants
    .map((variant) => base + (variant.priceModifier ? Number.parseFloat(variant.priceModifier) : 0))
    .filter((price) => Number.isFinite(price) && price >= 0);
  const prices = [base, ...variantPrices];
  const min = Math.min(...prices);
  const max = Math.max(...prices);

  return min === max ? formatZl(base) : `od ${formatZl(min)}`;
}

/** Monogram salonu na okładce i w znaku: pierwsza litera nazwy. */
export function salonMonogram(name: string): string {
  return name.trim().charAt(0).toLocaleUpperCase("pl-PL") || "?";
}

/**
 * Usługi pogrupowane wg kategorii: kategorie wg sortOrder, usługi bez
 * kategorii na końcu jako „Inne usługi”.
 */
export function getCategorizedServices(salon: Pick<SalonDetail, "services" | "categories">): CategorizedServiceGroup[] {
  const categoryById = new Map((salon.categories ?? []).map((cat) => [cat.id, cat]));

  const servicesByCategory = new Map<string | null, ServiceItem[]>();
  for (const service of salon.services) {
    // Kategoria spoza listy salonu traktowana jak brak kategorii.
    const key = service.categoryId && categoryById.has(service.categoryId) ? service.categoryId : null;
    const group = servicesByCategory.get(key);
    if (group) group.push(service);
    else servicesByCategory.set(key, [service]);
  }

  const sortedKeys = Array.from(servicesByCategory.keys()).sort((a, b) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return (categoryById.get(a)?.sortOrder ?? 999) - (categoryById.get(b)?.sortOrder ?? 999);
  });

  return sortedKeys.map((key) => ({
    categoryId: key,
    categoryName: key ? (categoryById.get(key)?.name ?? "Inne") : "Inne usługi",
    services: servicesByCategory.get(key) ?? [],
  }));
}
