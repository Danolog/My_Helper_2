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
 * Błąd HTTP dostawcy bez odpowiedzi modelu: 5xx, 429 albo brak statusu.
 * SDK zamienia błąd sieci (`fetch failed`, zerwane połączenie) na
 * `APICallError` bez `statusCode`. Inne 4xx dostawcy się liczą.
 */
function isProviderNoResponse(error: unknown): boolean {
  if (!APICallError.isInstance(error)) return false;
  const status = error.statusCode;
  if (status === undefined) return true;
  return (
    status === PROVIDER_RATE_LIMIT_STATUS ||
    (status >= SERVER_ERROR_MIN_STATUS && status <= SERVER_ERROR_MAX_STATUS)
  );
}

/**
 * `true` tylko dla błędów, przy których model nie odpowiedział (zamknięta
 * lista):
 * - `APICallError` ze statusem 5xx albo 429, błąd sieci (`APICallError` bez
 *   statusu), także jako ostatni błąd `RetryError` po ponowieniach SDK;
 * - `RetryError`, którego ostatni błąd to odmowa globalnego sufitu: próba
 *   ponowiona po 503/429 zatrzymana przez middleware sufitu, zanim zapytanie
 *   wyszło (SDK opakowuje taki błąd z `reason: "errorNotRetryable"`);
 * - przerwanie i limit czasu (`AbortError`, `TimeoutError`);
 * - odmowa globalnego sufitu (`AIDailyLimitError`) i brak konfiguracji
 *   (`AIUnavailableError` z `getChatModel()`): zapytanie nie wyszło.
 *
 * Wszystko inne to `false` i wywołanie się liczy: inne 4xx dostawcy,
 * `assertUsableFinish` (filtr, ucięcie), wyjątki parsera, zwykły `Error`,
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
