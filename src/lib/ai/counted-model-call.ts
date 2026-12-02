/**
 * Zapis zużycia AI dla jednego wywołania modelu tekstu.
 *
 * Zasada (decyzja CTO z 2026-12-02): każde wywołanie, na które model
 * odpowiedział, zużywa limit salonu, także gdy odpowiedź nie nadaje się do
 * użycia (filtr treści, ucięcie, pusty tekst, zły JSON, intencja `null`) albo
 * gdy trasa padnie dopiero po odpowiedzi (np. błąd bazy). Bez tego salon
 * mógłby wołać model bez limitu przez odpowiedzi „zepsute”, a każde takie
 * wywołanie zjada wspólny dzienny sufit wszystkich salonów (global-limit.ts).
 *
 * Nie liczymy tylko błędów, przy których model nie odpowiedział. Lista jest
 * zamknięta (`isNoModelResponseError`); każdy inny wyjątek się liczy
 * (fail-closed). Nowa pozycja na liście wymaga zgody CTO.
 *
 * Osobny moduł, a nie `helpers.ts`: klasyfikator potrzebuje klas błędów z SDK
 * (`ai`) i z `model.ts`, a `helpers.ts` nie może ich importować (strażnik
 * w `__tests__/lib/track-ai-usage.test.ts`; `helpers.ts` jest też na białej
 * liście importów tras bez modelu w `__tests__/api/ai-gate-guard.test.ts`).
 * Z tego samego powodu `helpers.ts` tego modułu nie re-eksportuje.
 */

import { APICallError, RetryError } from "ai";
import { trackAIUsage } from "@/lib/ai/helpers";
import { AIDailyLimitError, AIUnavailableError } from "@/lib/ai/model";

// ────────────────────────────────────────────────────────────
// Klasyfikator: czy model odpowiedział
// ────────────────────────────────────────────────────────────

/** Limit zapytań dostawcy (Vertex: `RESOURCE_EXHAUSTED`). */
const PROVIDER_RATE_LIMIT_STATUS = 429;
const SERVER_ERROR_MIN_STATUS = 500;
const SERVER_ERROR_MAX_STATUS = 599;

/**
 * Nazwy błędów przerwania i limitu czasu: `AbortError` (sygnał przerwania)
 * i `TimeoutError` (`AbortSignal.timeout`). Oba bywają `DOMException`,
 * dlatego sprawdzamy nazwę, nie klasę.
 */
const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set(["AbortError", "TimeoutError"]);

function isTimeoutError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name } = error as { name?: unknown };
  return typeof name === "string" && TIMEOUT_ERROR_NAMES.has(name);
}

/**
 * Kody błędów sieci (Node, undici), po których rozpoznajemy błąd sieci.
 * Kody undici `UND_ERR_*` sprawdza osobno `UNDICI_ERROR_CODE_PREFIX`.
 */
const NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);
const UNDICI_ERROR_CODE_PREFIX = "UND_ERR_";
/** Komunikaty `TypeError` z `fetch`, gdy połączenie się nie udało. */
const FETCH_FAILED_MESSAGES: ReadonlySet<string> = new Set(["fetch failed", "failed to fetch"]);
/** Głębokość łańcucha `cause` (SDK → TypeError → błąd gniazda); chroni przed cyklem. */
const MAX_CAUSE_DEPTH = 5;

/**
 * Czy łańcuch `cause` zawiera rozpoznany błąd sieci: `TypeError` z `fetch`
 * („fetch failed”) albo błąd z kodem z `NETWORK_ERROR_CODES` / `UND_ERR_*`.
 * Rozpoznajemy po typie i kodzie, nie po braku statusu: `APICallError` bez
 * statusu z inną przyczyną (albo bez przyczyny) się liczy.
 */
function hasNetworkCause(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && typeof current === "object" && current !== null; depth++) {
    if (current instanceof TypeError && FETCH_FAILED_MESSAGES.has(current.message.toLowerCase())) return true;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && (NETWORK_ERROR_CODES.has(code) || code.startsWith(UNDICI_ERROR_CODE_PREFIX))) {
      return true;
    }
    current = cause;
  }
  return false;
}

/**
 * Błąd HTTP dostawcy bez odpowiedzi modelu: 5xx, 429 albo błąd sieci.
 * SDK zamienia błąd sieci (`fetch failed`, zerwane połączenie) na
 * `APICallError` bez `statusCode` z przyczyną sieciową w `cause`.
 * Inne 4xx dostawcy i brak statusu bez rozpoznanej przyczyny się liczą.
 */
function isProviderNoResponse(error: unknown): boolean {
  if (!APICallError.isInstance(error)) return false;
  const status = error.statusCode;
  if (status === undefined) return hasNetworkCause(error.cause);
  return (
    status === PROVIDER_RATE_LIMIT_STATUS ||
    (status >= SERVER_ERROR_MIN_STATUS && status <= SERVER_ERROR_MAX_STATUS)
  );
}

/**
 * `true` tylko dla błędów, przy których model nie odpowiedział. Zamknięta
 * lista „nie liczymy” (decyzje CTO z 2026-12-02):
 * - `APICallError` 5xx/429;
 * - `RetryError` z ostatnim błędem (`lastError`, nie którymkolwiek z
 *   `errors`): `APICallError` 5xx/429, błąd sieci bez statusu albo
 *   `AIDailyLimitError` (sprawdzany przez `instanceof`; próba ponowiona po
 *   503/429 zatrzymana przez middleware sufitu, zanim zapytanie wyszło);
 * - timeout/`AbortError`/`TimeoutError`;
 * - błąd sieci bez statusu (`APICallError` bez `statusCode` z przyczyną
 *   rozpoznaną po typie i kodzie, `hasNetworkCause`);
 * - odmowa sufitu (`AIDailyLimitError`);
 * - `AIUnavailableError` z `getChatModel()` (tylko bezpośrednio).
 *
 * Wszystko inne to `false` i wywołanie się liczy: inne 4xx dostawcy,
 * `assertUsableFinish` (filtr, ucięcie), wyjątki parsera, zwykły `Error`
 * (także bez statusu), `APICallError` bez statusu bez przyczyny sieciowej,
 * wartości, które nie są błędem.
 */
export function isNoModelResponseError(error: unknown): boolean {
  if (RetryError.isInstance(error)) {
    const { lastError } = error;
    return isProviderNoResponse(lastError) || lastError instanceof AIDailyLimitError;
  }
  if (error instanceof AIDailyLimitError || error instanceof AIUnavailableError) return true;
  return isProviderNoResponse(error) || isTimeoutError(error);
}

// ────────────────────────────────────────────────────────────
// Wywołanie z zapisem zużycia
// ────────────────────────────────────────────────────────────

/**
 * Wynik wywołania w metadanych wiersza zużycia. Nic więcej: bez treści
 * zapytania i odpowiedzi (dane osób), bez komunikatu błędu.
 */
export type ModelCallOutcome = "ok" | "unusable";

export type CountedModelCallOptions<T> = {
  /**
   * Czy wynik nadaje się do użycia (np. niepusty tekst, intencja różna od
   * `null`). Tylko do pola `outcome`: wywołanie liczy się w obu przypadkach.
   * Wyjątek z tej funkcji daje `"unusable"`, nie gubi zapisu.
   */
  isUsable?: (result: T) => boolean;
};

function outcomeOf<T>(result: T, isUsable: ((result: T) => boolean) | undefined): ModelCallOutcome {
  if (!isUsable) return "ok";
  try {
    return isUsable(result) ? "ok" : "unusable";
  } catch {
    return "unusable";
  }
}

/**
 * Woła `call` (dokładnie jedno wywołanie modelu z obróbką odpowiedzi) i zapisuje
 * zużycie dokładnie raz:
 * - po powrocie `call`: zapis z `outcome` z `isUsable`, potem zwraca wynik;
 * - po wyjątku: zapis z `outcome: "unusable"`, chyba że
 *   `isNoModelResponseError` (wtedy bez zapisu), potem rzuca ten sam wyjątek.
 *
 * Zapis jest czekany przed odpowiedzią trasy: następne żądanie tego salonu
 * widzi już wiersz w liczniku. `trackAIUsage` nigdy nie rzuca, więc błąd zapisu
 * nie zmienia odpowiedzi ani wyjątku.
 */
export async function withCountedModelCall<T>(
  salonId: string,
  feature: string,
  call: () => Promise<T>,
  options: CountedModelCallOptions<T> = {},
): Promise<T> {
  let result: T;
  try {
    result = await call();
  } catch (error) {
    if (!isNoModelResponseError(error)) {
      await trackAIUsage(salonId, feature, { outcome: "unusable" satisfies ModelCallOutcome });
    }
    throw error;
  }
  await trackAIUsage(salonId, feature, { outcome: outcomeOf(result, options.isUsable) });
  return result;
}
