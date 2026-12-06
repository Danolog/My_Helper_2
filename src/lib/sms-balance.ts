import { JUSTSEND_TIMEOUT_MS } from "@/lib/sms";

/**
 * Podsumowanie konta płatniczego JustSend (REST API 3.0, sekcja 6.1
 * „Podsumowanie konta płatniczego”): `GET /payment/account/summary` z nagłówkiem
 * `App-Key`. Z odpowiedzi czytamy wyłącznie `accountBalance`; identyfikator
 * konta, punkty promocyjne i cennik pomijamy.
 */
export const JUSTSEND_ACCOUNT_SUMMARY_URL = "https://justsend.io/api/payment/account/summary";

/**
 * Domyślny próg alarmu niskiego salda, w punktach JustSend.
 *
 * Cena SMS w wariancie PRO (nasz wariant wysyłki) to 9 punktów (dokumentacja,
 * 6.1: `pricingConfigs`, PRO `priceInPoints` 9.00; 8.2: `pointsPerSms` 9).
 * 9000 punktów = ok. 1000 SMS PRO, wg przykładu z 8.2 (1 800 000 punktów =
 * 22 140 PLN) ok. 110 PLN. Przy kontroli co godzinę daje to zapas na
 * doładowanie, zanim INSUFFICIENT_FUNDS zatrzyma SMS-y wszystkich salonów
 * naraz; przy większym ruchu próg podnosi SMS_BALANCE_ALERT_THRESHOLD.
 */
export const DEFAULT_SMS_BALANCE_ALERT_THRESHOLD = 9000;

/** Stały komunikat logu: saldo poniżej progu (alert w infra/gcp/monitoring.sh). */
export const SMS_BALANCE_LOW_LOG = "SMS provider balance low";

/** Stały komunikat logu: odczyt salda się nie udał (alert w infra/gcp/monitoring.sh). */
export const SMS_BALANCE_CHECK_FAILED_LOG = "SMS provider balance check failed";

/** Powód nieudanego odczytu salda — bez treści odpowiedzi dostawcy. */
export type SmsBalanceFailure = "timeout" | "network" | "http" | "invalid_response";

export type SmsBalanceResult =
  | { ok: true; balance: number }
  | { ok: false; reason: SmsBalanceFailure; status?: number };

/**
 * Próg alarmu z SMS_BALANCE_ALERT_THRESHOLD: liczba nieujemna; brak, pusta
 * albo zła wartość = domyślny próg.
 */
export function smsBalanceAlertThreshold(): number {
  const raw = process.env.SMS_BALANCE_ALERT_THRESHOLD?.trim();
  if (!raw) return DEFAULT_SMS_BALANCE_ALERT_THRESHOLD;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SMS_BALANCE_ALERT_THRESHOLD;
}

/**
 * Odczyt salda konta JustSend (punkty). Limit czasu jak przy wysyłce
 * (JUSTSEND_TIMEOUT_MS). Nie rzuca: błąd sieci, przekroczony czas, HTTP spoza
 * 2xx albo odpowiedź bez liczbowego `accountBalance` dają `ok: false` z samym
 * powodem i kodem HTTP — bez klucza, bez treści odpowiedzi i bez przyczyny z
 * `fetch` (komunikat sieci bywa echem żądania).
 */
export async function readJustSendBalance(appKey: string): Promise<SmsBalanceResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JUSTSEND_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(JUSTSEND_ACCOUNT_SUMMARY_URL, {
        method: "GET",
        headers: { "App-Key": appKey, Accept: "application/json" },
        signal: controller.signal,
      });
    } catch (error) {
      const timedOut = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
      return { ok: false, reason: timedOut ? "timeout" : "network" };
    }

    if (!response.ok) return { ok: false, reason: "http", status: response.status };

    let data: unknown;
    try {
      data = await response.json();
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        return { ok: false, reason: "timeout" };
      }
      return { ok: false, reason: "invalid_response", status: response.status };
    }

    const balance =
      data !== null && typeof data === "object" && !Array.isArray(data)
        ? (data as { accountBalance?: unknown }).accountBalance
        : undefined;
    if (typeof balance !== "number" || !Number.isFinite(balance)) {
      return { ok: false, reason: "invalid_response", status: response.status };
    }
    return { ok: true, balance };
  } finally {
    clearTimeout(timer);
  }
}
