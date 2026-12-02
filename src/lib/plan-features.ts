/**
 * Listy funkcji planów Basic i Pro — jedno źródło prawdy w repo.
 *
 * Wszystko, co interfejs pokazuje o zawartości planów, wynika z
 * `PLAN_FEATURES`: pełne listy (`featuresFor`), skróty na kartach planów
 * (`planHighlights`), tabela porównania w cenniku (`planComparison`), lista
 * „co stracisz” przy obniżeniu planu (`proOnlyFeatures`) i jednozdaniowe
 * opisy planów (`PLAN_SUMMARY`). Żaden komponent nie ma własnej listy —
 * pilnują tego `__tests__/components/PlanFeaturesSingleSource.test.tsx`
 * i `__tests__/lib/marketing-truth.test.ts`.
 *
 * Obie trasy, które oddają listy do interfejsu, biorą je stąd przez
 * `featuresFor()`, niezależnie od zawartości `features_json` w bazie:
 * - `GET /api/subscription-plans` (cennik, rejestracja, zmiana planu),
 * - `GET /api/subscriptions/current` (karta planu na stronie subskrypcji,
 *   także plan zaplanowany po obniżeniu).
 * Dlatego UPDATE starych wierszy na produkcji jest niepotrzebny.
 *
 * Kolumna `subscription_plans.features_json` nadal jest zapisywana (auto-seed
 * w `/api/subscription-plans` przy pustej tabeli oraz `scripts/seed-test.ts`),
 * ale dla planów Basic i Pro nikt jej nie czyta.
 *
 * Zasada (plan wejścia na rynek, B9): na liście jest tylko to, co produkt
 * faktycznie robi. Moduły zamrożone (`hardOff` w `src/lib/features.ts` —
 * m.in. lojalność, newslettery, faktury, asystent głosowy, wideo,
 * fiskalizacja, posty social, opinie) i płatność zadatków online (decyzja D1) nie
 * mogą tu wrócić — pilnuje tego `__tests__/lib/marketing-truth.test.ts`,
 * który listę modułów zamrożonych bierze z rejestru. Zadatków w ogóle nie
 * obiecujemy, dopóki `isDepositEnabled()` zwraca false.
 *
 * Cennik (Basic 49 zł netto, Pro 79 zł netto): Basic ma tanie funkcje AI
 * z limitem wywołań, Pro — pozostałe funkcje AI z miesięcznym limitem użycia
 * (`PLAN_AI_LIMITS` w `src/lib/ai/plan-ai-limits.ts`). Bez SMS w cenie:
 * SMS płaci salon u dostawcy, a wysyłka jeszcze nie działa. Bez kwot w USD.
 * Każdy wiersz o AI jest na liście `PLAN_AI_FEATURE_ROWS`, a każdy tekst
 * z „AI” w tym pliku — na liście zatwierdzonej w
 * `__tests__/lib/ai-access-message.test.ts` (zmiana wymaga recenzji ryzyka).
 */

/**
 * Wiersz Basic o tanich funkcjach AI. Liczba wywołań musi być równa
 * `PLAN_AI_LIMITS.basic.monthlyCalls` — moduł jest bez importów (biorą go
 * też skrypty seedu), więc zgodność pilnuje `marketing-truth.test.ts`.
 */
const BASIC_AI_ROW = "AI: wyszukiwanie, opisy usług, podpisy zdjęć — 100 wywołań/mies.";

/** Wiersze Pro o AI (poza tanimi funkcjami Basic) i o limicie użycia AI. */
const PRO_AI_ROWS = [
  "Czat z asystentem AI o danych salonu",
  "Analiza trendów i rekomendacje AI",
  "Podsumowanie wizyty przez AI (opcja salonu, domyślnie wyłączona)",
  "Miesięczny limit użycia AI, odnawiany 1. dnia miesiąca",
] as const;

export const PLAN_FEATURES = {
  basic: [
    "Pełne zarządzanie salonem",
    "Kalendarz i grafiki pracowników",
    "Kartoteka klientów",
    "System rezerwacji online",
    "Portal klienta z rezerwacją",
    "Zarządzanie usługami i wariantami",
    "Magazyn produktów",
    "Raporty podstawowe",
    "Galeria zdjęć salonu",
    "Promocje i kody rabatowe",
    // Wiersz AI na końcu: skróty listy (planHighlights, pierwsze pozycje
    // w rejestracji) go nie pokazują, a pełne listy na stronach publicznych
    // biorą featuresWithoutAI().
    BASIC_AI_ROW,
  ],
  pro: [
    // Ten wiersz jest filtrowany w dialogach zmiany planu (PRO_INCLUDES_BASIC) — nie zmieniaj brzmienia.
    "Wszystko z planu Basic",
    ...PRO_AI_ROWS,
  ],
} as const satisfies Record<"basic" | "pro", readonly string[]>;

/**
 * Wiersze list funkcji, które mówią o AI. Strony publiczne (cennik,
 * /dla-salonow) nie pokazują AI, dopóki AI nie działa dla salonów (flaga
 * `AI_IN_PLAN` jest tylko po stronie serwera), więc biorą listy bez tych
 * wierszy (`featuresWithoutAI`).
 */
export const PLAN_AI_FEATURE_ROWS: readonly string[] = [BASIC_AI_ROW, ...PRO_AI_ROWS];

/**
 * Lista funkcji planu do pokazania w interfejsie. Dla planów z
 * `PLAN_FEATURES` zawsze lista z kodu — `stored` (kolumna `features_json`)
 * jest ignorowane, bo wiersze założone wcześniej obiecują wyłączone funkcje
 * (B9). Plan o nieznanym slugu zachowuje listę z bazy.
 *
 * `Object.hasOwn`, nie `in`: operator `in` uznaje też nazwy odziedziczone
 * (`"constructor"`, `"toString"`) za znane plany.
 */
export function featuresFor(slug: string, stored: unknown): string[] {
  if (Object.hasOwn(PLAN_FEATURES, slug)) {
    return [...PLAN_FEATURES[slug as keyof typeof PLAN_FEATURES]];
  }
  return Array.isArray(stored) ? (stored as string[]) : [];
}

/**
 * Lista funkcji planu bez wierszy o AI (`PLAN_AI_FEATURE_ROWS`) — dla stron
 * publicznych, które nie mówią o AI. Poza tym jak `featuresFor`.
 */
export function featuresWithoutAI(slug: string, stored: unknown): string[] {
  return featuresFor(slug, stored).filter((feature) => !PLAN_AI_FEATURE_ROWS.includes(feature));
}

type PlanSlug = keyof typeof PLAN_FEATURES;

/** Wiersz planu Pro „Wszystko z planu Basic” — pomijany tam, gdzie pokazujemy samą różnicę planów. */
export const PRO_INCLUDES_BASIC: string = PLAN_FEATURES.pro[0];

/** Jednozdaniowe opisy planów (karty planów na stronie sprzedażowej i w cenniku). */
export const PLAN_SUMMARY = {
  basic: "Pełne zarządzanie salonem: kalendarz, klienci i rezerwacje online.",
  pro: "Wszystko z planu Basic oraz pozostałe funkcje AI: asystent, analiza trendów, rekomendacje i podsumowanie wizyty, z miesięcznym limitem użycia.",
} as const satisfies Record<PlanSlug, string>;

/**
 * Skrót listy funkcji planu — pierwsze `count` pozycji. Listy w
 * `PLAN_FEATURES` są ułożone od najważniejszych, więc skrót nie wymaga
 * osobnej, ręcznie utrzymywanej listy.
 */
export function planHighlights(slug: PlanSlug, count: number): string[] {
  return PLAN_FEATURES[slug].slice(0, Math.max(0, count));
}

/** Funkcje dostępne tylko w planie Pro (bez wiersza „Wszystko z planu Basic”). */
export function proOnlyFeatures(): string[] {
  return PLAN_FEATURES.pro.filter((feature) => feature !== PRO_INCLUDES_BASIC);
}

export interface PlanComparisonCategory {
  category: string;
  features: Array<{ name: string; basic: boolean; pro: boolean }>;
}

/**
 * Tabela porównania planów: pozycje Basic są w obu planach, pozycje Pro
 * (poza „Wszystko z planu Basic”) tylko w Pro.
 */
export function planComparison(): PlanComparisonCategory[] {
  return [
    {
      category: "W planie Basic i Pro",
      features: PLAN_FEATURES.basic.map((name) => ({ name, basic: true, pro: true })),
    },
    {
      category: "Tylko w planie Pro",
      features: proOnlyFeatures().map((name) => ({ name, basic: false, pro: true })),
    },
  ];
}
