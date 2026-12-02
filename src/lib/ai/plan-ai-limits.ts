/**
 * Poziomy AI per plan — jedno źródło prawdy, za co salon płaci w AI.
 *
 * - Basic: poziom `cheap` — tylko funkcje z `CHEAP_AI_FEATURES` (wyszukiwanie,
 *   opis usługi, podpis zdjęcia), limit wywołań w miesiącu i sufit USD jako
 *   bezpiecznik (salonowi komunikujemy tylko limit wywołań).
 * - Pro: poziom `full` — każda funkcja AI, budżet USD w miesiącu.
 *
 * Deny by default: funkcja spoza list (albo wywołanie bramki bez nazwy funkcji)
 * wymaga poziomu `full`, czyli planu Pro. Nowa trasa AI, która nie poda
 * funkcji z listy, jest więc tylko dla Pro bez żadnej zmiany tutaj.
 *
 * Flaga `AI_IN_PLAN` stoi ponad tym modułem: zamknięta = poziom `none` dla
 * każdego planu (`aiTierFor` w `src/lib/subscription.ts`).
 *
 * Moduł celowo bez importów (jak `plan-catalog.ts`): biorą go bramka serwera,
 * licznik zużycia i — w kolejnych krokach — komponenty klienta.
 *
 * Strażnik: `__tests__/lib/plan-ai-limits.test.ts` i sekcja poziomów
 * w `__tests__/api/ai-gate-guard.test.ts`.
 */

/** Poziom AI salonu: brak, tanie funkcje (Basic), pełne AI (Pro). */
export type AITier = "none" | "cheap" | "full";

/**
 * Tanie funkcje AI dostępne w planie Basic i liczone do miesięcznego limitu
 * wywołań. Wartości to dokładnie stałe `AI_FEATURE` tras, które je realizują
 * (zapisywane przez `trackAIUsage` w kolumnie `prompt`): po nich liczy się
 * limit, więc zmiana nazwy w trasie bez zmiany tutaj zeruje licznik —
 * pilnuje tego strażnik w `ai-gate-guard.test.ts`.
 */
export const CHEAP_AI_FEATURES = ["search", "generate_description", "photo_caption"] as const;

export type CheapAIFeature = (typeof CHEAP_AI_FEATURES)[number];

/**
 * Funkcje bez kosztu modelu (obróbka zdjęcia biblioteką sharp na serwerze):
 * dostępne w każdym planie z AI i niewliczane do limitu wywołań Basic.
 */
export const FREE_AI_FEATURES = ["image_enhance"] as const;

export type FreeAIFeature = (typeof FREE_AI_FEATURES)[number];

export type PlanAILimits =
  | {
      tier: "cheap";
      /** Limit wywołań funkcji z `CHEAP_AI_FEATURES` w miesiącu kalendarzowym. */
      monthlyCalls: number;
      /** Sufit kosztu w USD — bezpiecznik, salonowi niekomunikowany. */
      monthlyBudgetUSD: number;
    }
  | {
      tier: "full";
      /** Budżet kosztu w USD w miesiącu kalendarzowym. */
      monthlyBudgetUSD: number;
    };

/**
 * Limity AI planów. Sufit Basic: 100 wywołań × szacunek 0,03 USD = 3 USD.
 * Zmienna `AI_MONTHLY_BUDGET_USD` (gdy ustawiona) obniża budżet każdego planu
 * jako sufit awaryjny: limit = min(plan, zmienna) — liczy `checkAIBudget`.
 */
export const PLAN_AI_LIMITS = {
  basic: { tier: "cheap", monthlyCalls: 100, monthlyBudgetUSD: 3 },
  pro: { tier: "full", monthlyBudgetUSD: 8 },
} as const satisfies Record<string, PlanAILimits>;

export type AIPlanSlug = keyof typeof PLAN_AI_LIMITS;

function isListed(list: readonly string[], value: unknown): boolean {
  return typeof value === "string" && list.includes(value);
}

/**
 * Limity AI planu albo null dla planu spoza `PLAN_AI_LIMITS` (nieznany slug,
 * pusty, null). Dokładne porównanie napisu; klucze prototypu obiektu
 * (`"toString"`, `"__proto__"`) nie są planem.
 */
export function planAILimitsFor(slug: unknown): PlanAILimits | null {
  if (typeof slug !== "string" || !Object.hasOwn(PLAN_AI_LIMITS, slug)) return null;
  return PLAN_AI_LIMITS[slug as AIPlanSlug];
}

/** Poziom AI planu (bez flagi i stanu subskrypcji): nieznany plan → `none`. */
export function planAITier(slug: unknown): AITier {
  return planAILimitsFor(slug)?.tier ?? "none";
}

/** Czy funkcja jest tania (Basic, liczona do limitu wywołań). */
export function isCheapAIFeature(feature: unknown): feature is CheapAIFeature {
  return isListed(CHEAP_AI_FEATURES, feature);
}

/** Czy funkcja jest bez kosztu modelu (każdy plan z AI, poza limitem). */
export function isFreeAIFeature(feature: unknown): feature is FreeAIFeature {
  return isListed(FREE_AI_FEATURES, feature);
}

/**
 * Czy poziom AI daje funkcję. `full` — każdą; `cheap` — tylko tanie i bez
 * kosztu; `none` — żadnej. Brak nazwy funkcji albo funkcja spoza list =
 * wymaga `full` (deny by default).
 */
export function tierAllowsFeature(tier: AITier, feature?: string): boolean {
  if (tier === "full") return true;
  if (tier === "cheap") return isCheapAIFeature(feature) || isFreeAIFeature(feature);
  return false;
}

/** Kod odpowiedzi 429, gdy salon Basic wykorzystał miesięczny limit wywołań. */
export const AI_LIMIT_REACHED_CODE = "AI_LIMIT_REACHED";

/** Kod odpowiedzi 403, gdy wyłącznik `AI_IN_PLAN` jest zamknięty. */
export const AI_DISABLED_CODE = "AI_DISABLED";

/**
 * Komunikat 403 `PLAN_UPGRADE_REQUIRED` dla funkcji AI spoza planu Basic.
 * Wymienia wszystko, co Basic ma: tanie funkcje i poprawianie zdjęć
 * (`FREE_AI_FEATURES`).
 */
export const AI_PRO_ONLY_MESSAGE =
  "Ta funkcja AI jest dostępna w planie Pro. W planie Basic AI obejmuje wyszukiwanie, opisy usług, podpisy zdjęć i poprawianie zdjęć.";

/** Komunikat 403 `AI_DISABLED`, gdy AI jest wyłączone dla wszystkich planów. */
export const AI_DISABLED_MESSAGE = "Funkcje AI są obecnie wyłączone.";

/**
 * Komunikat 429 `AI_LIMIT_REACHED`, gdy salon z limitem wywołań (Basic) trafi
 * na sufit USD planu przed limitem wywołań — np. po zmianie z Pro na Basic w
 * trakcie miesiąca droższe wiersze z Pro wchodzą do sumy. Sufit USD Basic nie
 * jest komunikowany salonowi, więc bez kwoty.
 */
export const AI_MONTHLY_LIMIT_REACHED_MESSAGE =
  "Wykorzystano miesięczny limit AI. Limit odnowi się 1. dnia miesiąca. Pełne AI bez tego limitu w planie Pro.";

/**
 * Komunikat 429 `AI_BUDGET_EXCEEDED`, gdy plan bez limitu wywołań (Pro)
 * wykorzysta miesięczny budżet. Salon płaci w złotych, a budżet planu liczymy
 * w USD z szacunku kosztu — stąd bez kwoty i bez waluty.
 */
export const AI_BUDGET_EXHAUSTED_MESSAGE =
  "Wykorzystano miesięczny budżet AI. Limit odnowi się 1. dnia miesiąca.";

/** Komunikat 429 `AI_LIMIT_REACHED` po wykorzystaniu limitu wywołań Basic. */
export function aiCallLimitReachedMessage(limit: number): string {
  return `Wykorzystano ${limit} wywołań AI w tym miesiącu. Limit odnowi się 1. dnia miesiąca. Pełne AI bez tego limitu w planie Pro.`;
}
