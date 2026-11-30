/**
 * Globalny dzienny sufit wywołań modelu AI: jeden licznik dla całej aplikacji
 * (wszystkie salony razem), niezależny od zapisu zużycia w bazie.
 *
 * Po co: limit na salon (`checkAIBudget`) liczy koszt z wierszy w bazie, więc
 * gdy zapis zużycia przestaje działać, przestaje działać i limit. Kwoty zapytań
 * u dostawcy dla tego modelu nie da się obniżyć, więc twardy sufit jest tutaj.
 *
 * - Licznik przez `createRateLimit(...).checkAsync()`: w Upstash, gdy jest
 *   skonfigurowany (wspólny dla wszystkich instancji), inaczej w pamięci
 *   instancji (wtedy sufit mnoży się przez liczbę instancji).
 * - Okno stałe 24 h od pierwszego wywołania w oknie (nie doba kalendarzowa).
 * - Klucz stały, bez salonu i bez danych osobowych.
 * - Wpięty w `getChatModel()` (model.ts) jako middleware modelu, więc liczy
 *   każde wywołanie modelu, także kolejne kroki i ponowienia jednego zapytania.
 *
 * Moduł bez importów SDK AI.
 */

import { logger } from "@/lib/logger";
import { createRateLimit } from "@/lib/rate-limit";

/**
 * Domyślny limit na dobę. Przy szacunku 0,03 USD za wywołanie (`COST_MAP`,
 * stawki od 2027-01-01 z dopłatą za `eu`) pełny sufit kosztuje ~60 USD na dobę,
 * przy cenie wprowadzającej (do 2026-12-31) ~30 USD. Długie rozmowy czatu
 * (najgorszy przypadek ~0,06 USD za wywołanie) mogą podnieść to do ~120 USD.
 * Dopłata ~10% za `eu` w tych kwotach to założenie, niepotwierdzone w cenniku. Doba pełnego sufitu
 * kosztuje więcej niż miesięczny próg kosztów chmury, więc limit jest
 * hamulcem awaryjnym, a nie budżetem.
 */
export const AI_GLOBAL_DAILY_REQUEST_LIMIT_DEFAULT = 2000;

const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Przestrzeń nazw klucza w Upstash (`rl:<prefix>:<key>`). */
const LIMITER_PREFIX = "ai-global-day";

/** Jeden stały klucz dla całej aplikacji. */
const GLOBAL_KEY = "all";

/**
 * Limiter liczy bez własnego progu: próg czytamy ze zmiennej przy każdym
 * sprawdzeniu, a liczbę wywołań odtwarzamy z `remaining`. Dzięki temu jeden
 * licznik (w pamięci i w Upstash) obsługuje każdą wartość zmiennej.
 */
const COUNTER_CEILING = Number.MAX_SAFE_INTEGER;

let limiter: ReturnType<typeof createRateLimit> | null = null;

/**
 * Limiter tworzony przy pierwszym wywołaniu modelu, nie przy imporcie: import
 * model.ts (np. dla `aiErrorResponse`) nie startuje timera sprzątania limitera.
 */
function getLimiter(): ReturnType<typeof createRateLimit> {
  limiter ??= createRateLimit({
    interval: WINDOW_MS,
    limit: COUNTER_CEILING,
    prefix: LIMITER_PREFIX,
  });
  return limiter;
}

/** Tylko dodatnia liczba całkowita w zapisie dziesiętnym; reszta → domyślna. */
const POSITIVE_INTEGER = /^[0-9]+$/;

/**
 * Limit wywołań na dobę ze zmiennej `AI_GLOBAL_DAILY_REQUEST_LIMIT`. Brak,
 * pusta albo zła wartość (zero, ujemna, ułamek, zapis wykładniczy, poza
 * zakresem bezpiecznych liczb całkowitych) daje wartość domyślną.
 */
export function getAIGlobalDailyRequestLimit(): number {
  // Odczyt wprost, nie przez nazwę w stałej: strażnik manifestu zmiennych go widzi.
  const raw = process.env.AI_GLOBAL_DAILY_REQUEST_LIMIT?.trim();
  if (!raw || !POSITIVE_INTEGER.test(raw)) return AI_GLOBAL_DAILY_REQUEST_LIMIT_DEFAULT;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : AI_GLOBAL_DAILY_REQUEST_LIMIT_DEFAULT;
}

export type AIGlobalDailyLimitCheck = {
  allowed: boolean;
  limit: number;
};

/**
 * Zalicza jedno wywołanie modelu do licznika i mówi, czy mieści się w limicie
 * (do limitu włącznie). Każda odmowa pisze ostrzeżenie `[AI Budget]` z samym
 * limitem (bez salonu i treści zapytania).
 */
export async function checkAIGlobalDailyLimit(): Promise<AIGlobalDailyLimitCheck> {
  const limit = getAIGlobalDailyRequestLimit();
  const { remaining } = await getLimiter().checkAsync(GLOBAL_KEY);
  const count = COUNTER_CEILING - remaining;

  if (count > limit) {
    logger.warn("[AI Budget] Global daily AI request limit exceeded — refusing model call", {
      limit,
    });
    return { allowed: false, limit };
  }
  return { allowed: true, limit };
}

/** Zeruje licznik w pamięci instancji (testy). Nie dotyka Upstash. */
export function resetAIGlobalDailyLimit(): void {
  limiter?.reset();
}
