import { isDemoSalon } from "@/lib/demo-salon";
import { type HostingPlatform, hostingPlatform } from "@/lib/hosting";
import { logger } from "@/lib/logger";
import { maskPhoneNumber, normalizePolishPhoneNumber } from "@/lib/phone";
import type { CancellationDepositVariant } from "@/lib/salon-cancellation";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { SALON_TIME_ZONE } from "@/lib/salon-working-hours";
import { notifications } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { salonSendsViaProvider } from "@/lib/sms-provider-salons";
import { isSmsSalonBlocked } from "@/lib/sms-salon-block";
import { clientNameForSms, looksLikeAddress, salonNameForSms, toGsm7Basic } from "@/lib/sms-text";
import { isTestPhoneNumber } from "@/lib/test-phone";

export interface SmsMessage {
  to: string; // Phone number
  message: string;
  salonId: string;
  clientId?: string | undefined;
  /**
   * Treść do historii (`notifications`), gdy wysłana treść niesie link, którego
   * personel nie może zobaczyć (link potwierdzenia zgody: kto go ma, potwierdza
   * zgodę „jako klient”). Brak = zapis treści wysłanej.
   */
  auditMessage?: string | undefined;
}

export interface SmsResult {
  success: boolean;
  notificationId?: string | undefined;
  error?: string | undefined;
  /**
   * Wysyłka świadomie pominięta (numer testowy) — nie błąd do ponawiania.
   * Wołający, który oznacza "wysłane" (przypomnienia), traktuje to jako
   * obsłużone, inaczej każdy przebieg brałby tę wizytę od nowa (#75).
   * Wyjątek: "provider_disabled" (wysyłka przez dostawcę wyłączona) NIE jest
   * obsłużeniem — wiadomość wysyła salon ze swojego telefonu (tryb "phone"),
   * więc wołający nie może oznaczać wizyty jako "przypomnianej". Ten sam wynik
   * daje salon zablokowany przez operatora (SMS_BLOCKED_SALON_IDS) i salon,
   * który nie wysyła przez dostawcę (tryb SMS inny niż "provider" albo salon
   * spoza listy SMS_PROVIDER_SALON_IDS): dla wołających to wyłączony dostawca
   * dla tego salonu, nie awaria.
   */
  skipped?: "test_phone" | "demo_salon" | "provider_disabled" | undefined;
  /**
   * Identyfikator wiadomości u dostawcy (JustSend, SMSAPI), gdy odpowiedź go
   * podała w bezpiecznej postaci. Brak przy symulacji i przy odpowiedzi 2xx bez
   * identyfikatora.
   */
  providerMessageId?: string | undefined;
  /**
   * Błąd dostawcy, po którym wysyłka wsadowa (cron) ma się zatrzymać, bo
   * kolejne wiadomości z dużym prawdopodobieństwem skończą się tak samo:
   * - "provider_transient": przekroczony czas, przerwane połączenie, błąd sieci,
   *   HTTP 5xx albo 429 — dostawca chwilowo niedostępny lub przeciążony; każda
   *   kolejna próba w tym przebiegu zjada do JUSTSEND_TIMEOUT_MS czasu funkcji;
   * - "provider_account": problem konta u dostawcy (HTTP 401, 402, 403, kod
   *   INVALID_APP_KEY albo INSUFFICIENT_FUNDS) — zły klucz, zablokowany adres,
   *   brak środków; padnie każda wiadomość, aż ktoś to naprawi.
   * Brak pola = błąd jednej wiadomości (np. 400 za numer) albo sukces: partia
   * idzie dalej. Przy "provider_transient" po przekroczonym czasie SMS mógł
   * mimo to wyjść — wołający nie może tej wiadomości ponawiać.
   */
  stopBatch?: SmsBatchStop | undefined;
}

/**
 * Dostawca, któremu wysłaliśmy SMS albo próbowaliśmy go wysłać, i identyfikator (kolumny notifications.provider i
 * provider_message_id, migracja 0028): kolejka usunięć u dostawcy, art. 15 RODO.
 */
interface SmsDelivery {
  provider?: "justsend" | "smsapi" | "simulation";
  providerMessageId?: string | undefined;
}

/** Powód zatrzymania wysyłki wsadowej (pole `SmsResult.stopBatch`). */
export type SmsBatchStop = "provider_transient" | "provider_account";

/**
 * Błąd dostawcy z klasyfikacją dla wysyłki wsadowej. Komunikat jak dotąd:
 * tylko kod HTTP i kod błędu dostawcy, bez numeru i treści.
 */
class SmsProviderError extends Error {
  constructor(
    message: string,
    readonly stopBatch: SmsBatchStop | undefined
  ) {
    super(message);
    this.name = "SmsProviderError";
  }
}

/** Kody błędów JustSend oznaczające problem konta: padnie każda kolejna wiadomość. */
const JUSTSEND_ACCOUNT_ERROR_CODES = new Set(["INVALID_APP_KEY", "INSUFFICIENT_FUNDS"]);

/** Klasyfikacja odpowiedzi HTTP spoza 2xx (wspólna dla dostawców). */
function stopBatchForHttp(status: number, code?: string): SmsBatchStop | undefined {
  if (status === 429 || status >= 500) return "provider_transient";
  if (status === 401 || status === 402 || status === 403) return "provider_account";
  if (code !== undefined && JUSTSEND_ACCOUNT_ERROR_CODES.has(code)) return "provider_account";
  return undefined;
}

/**
 * Komunikat błędu wysyłki zwracany wołającemu (trafia m.in. do odpowiedzi
 * /api/reminders/appointment). Ogólny: szczegóły dostawcy i bazy idą tylko do
 * logu, przez `logger` (redakcja `safe-error`).
 */
export const SMS_SEND_FAILED_ERROR = "Nie udało się wysłać SMS.";

/** Wynik dla numeru z listy TEST_PHONE_NUMBERS — SMS celowo nie wychodzi. */
export const SMS_TEST_PHONE_ERROR = "SMS nie wysłany: numer testowy.";

/** Wynik dla salonu demonstracyjnego (`isDemoSalon`) — SMS celowo nie wychodzi. */
export const SMS_DEMO_SALON_ERROR = "SMS nie wysłany: salon demonstracyjny.";

/**
 * Wynik przy wyłączonej wysyłce przez dostawcę (brak SMS_PROVIDER_ENABLED="1").
 * Decyzja produktowa 30.11: 0 SMS w cenie planu, SMS-y wysyła salon ze swojego
 * telefonu; płatny dostawca (opłacany przez salon) dojdzie później.
 */
export const SMS_PROVIDER_DISABLED_ERROR = "SMS nie wysłany: wysyłka przez dostawcę wyłączona.";

/** Wynik na hostingu bez skonfigurowanego dostawcy SMS — wiadomość nie wychodzi. */
export const SMS_PROVIDER_UNAVAILABLE_ERROR = "Wysyłka SMS jest niedostępna.";

const SMSAPI_URL = "https://api.smsapi.pl/sms.do";
const DEFAULT_SENDER = "Info";

/** Wysyłka pojedynczego SMS w JustSend REST API 3.0 (sekcja 9.2 dokumentacji). */
const JUSTSEND_SEND_URL = "https://justsend.io/api/sender/singlemessage/send";

/**
 * Nadawca SMS-ów przez JustSend: wariant PRO przyjmuje dowolny nadpis do 11
 * znaków GSM-7, bez polskich liter. Nadpis per salon (`@/lib/sms-sender`) nie
 * jest jeszcze podpięty do wysyłki — do tego czasu jeden nadpis MyHelper.
 */
export const JUSTSEND_SENDER = "MyHelper";

/**
 * Limit czasu żądania do JustSend. Bez ponawiania: API nie przyjmuje klucza
 * idempotencji, więc ponowienie po przekroczonym czasie grozi podwójnym SMS-em.
 */
export const JUSTSEND_TIMEOUT_MS = 10_000;

// Format E.164 i maskowanie żyją w czystym module (importuje go też schemat
// Zod); re-eksport zostaje dla dotychczasowych importów z "@/lib/sms".
export { normalizePolishPhoneNumber };

// Reguły tekstu SMS żyją w czystym module `@/lib/sms-text` (używa ich też
// treść SMS z telefonu salonu w przeglądarce); re-eksport zostaje dla
// dotychczasowych importów z "@/lib/sms".
export { looksLikeAddress, salonNameForSms };

/** Shape of the (partial) SMSAPI.pl JSON response we care about. */
interface SmsapiResponse {
  error?: number | string;
  message?: string;
  count?: number;
  list?: Array<{ id?: string }>;
}

/**
 * Send a single SMS through the SMSAPI.pl REST API.
 * Throws on API errors (JSON body with an `error` field), non-2xx HTTP
 * statuses and network failures.
 */
async function sendViaSmsapi(
  token: string,
  to: string,
  message: string
): Promise<string | undefined> {
  const body = new URLSearchParams({
    format: "json",
    to,
    message,
    from: process.env.SMSAPI_SENDER || DEFAULT_SENDER,
    encoding: "utf-8",
  });

  let response: Response;
  try {
    response = await fetch(SMSAPI_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
  } catch {
    // Bez przyczyny z `fetch`: komunikat sieci bywa echem żądania.
    throw new SmsProviderError("SMSAPI error: network", "provider_transient");
  }

  let data: SmsapiResponse | null = null;
  try {
    data = (await response.json()) as SmsapiResponse;
  } catch {
    // Non-JSON response body - fall through to the HTTP status check
  }

  if (data?.error !== undefined && data.error !== null) {
    // Tylko kod błędu (#75, audyt bezpieczeństwa): `message` dostawcy bywa echem danych
    // wejściowych (numer, treść) i trafiałby do logów bez redakcji.
    // Kod przepuszczamy tylko, gdy jest liczbą — inaczej to też tekst dostawcy.
    const code = /^\d{1,6}$/.test(String(data.error)) ? String(data.error) : "unknown";
    throw new SmsProviderError(`SMSAPI error: code ${code}`, response.ok ? undefined : stopBatchForHttp(response.status));
  }

  if (!response.ok) {
    throw new SmsProviderError(`SMSAPI error: HTTP ${response.status}`, stopBatchForHttp(response.status));
  }

  const messageId = safeProviderMessageId(data?.list?.[0]?.id, to);
  logger.info("SMS sent via SMSAPI", {
    to: maskPhoneNumber(to),
    count: data?.count,
    messageId,
  });
  return messageId;
}

/** Kod błędu JustSend: tylko stała z wielkich liter (np. `INVALID_APP_KEY`), inaczej "unknown". */
const JUSTSEND_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * Identyfikator wiadomości z odpowiedzi dostawcy: litery, cyfry i myślniki, do
 * 64 znaków. Ta sama postać co CHECK notifications_provider_message_id_valid
 * (migracja 0028) i sms_provider_deletions_message_id_valid (0029) — test
 * porównuje wzorzec z plikami migracji. Inna wartość nie trafia do logu ani do bazy.
 */
export const PROVIDER_MESSAGE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Cyfry numeru odbiorcy, których obecność w identyfikatorze oznacza echo numeru. */
const RECIPIENT_DIGITS_IN_ID = 9;

/**
 * Identyfikator w bezpiecznej postaci (tekst albo bezpieczna liczba całkowita), inaczej undefined.
 * Z numerem odbiorcy (`recipient`) odrzuca też wartość, której cyfry zawierają ostatnie
 * 9 cyfr numeru: sam filtr postaci przepuściłby echo numeru w polu identyfikatora.
 */
export function safeProviderMessageId(value: unknown, recipient?: string): string | undefined {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !PROVIDER_MESSAGE_ID.test(text)) return undefined;
  const recipientDigits = (recipient ?? "").replace(/\D/g, "").slice(-RECIPIENT_DIGITS_IN_ID);
  if (recipientDigits.length === RECIPIENT_DIGITS_IN_ID && text.replace(/\D/g, "").includes(recipientDigits)) {
    return undefined;
  }
  return text;
}

/** Część odpowiedzi JustSend, którą czytamy. Pola `detail` i `errorDetails` pomijamy — mogą nieść numer odbiorcy. */
interface JustSendResponse {
  errorCode?: unknown;
  title?: unknown;
  id?: unknown;
  messageId?: unknown;
}

/** Odpowiedź jako obiekt JSON albo null (pusta, tekst, tablica). */
function parseJustSendBody(text: string): JustSendResponse | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as JustSendResponse) : null;
  } catch {
    return null;
  }
}

/** Kod błędu z `errorCode` albo `title` (dokumentacja 2.4), tylko w postaci stałej. */
function justSendErrorCode(data: JustSendResponse | null): string {
  for (const value of [data?.errorCode, data?.title]) {
    if (typeof value === "string" && JUSTSEND_ERROR_CODE.test(value)) return value;
  }
  return "unknown";
}

/** Identyfikator wiadomości z `id` albo `messageId`, jeśli ma bezpieczną postać i nie jest echem numeru. */
function justSendMessageId(data: JustSendResponse | null, recipient: string): string | undefined {
  for (const value of [data?.id, data?.messageId]) {
    const id = safeProviderMessageId(value, recipient);
    if (id) return id;
  }
  return undefined;
}

/**
 * Wysyłka jednego SMS przez JustSend (`POST /sender/singlemessage/send`,
 * wariant PRO, nadawca `JUSTSEND_SENDER`, numer jako cyfry z kodem kraju bez
 * „+”). Zwraca identyfikator wiadomości, gdy odpowiedź go podała; 2xx bez
 * identyfikatora to też wysyłka.
 *
 * Rzuca przy kodzie HTTP spoza 2xx, przekroczonym czasie i błędzie sieci.
 * Komunikat błędu niesie tylko kod HTTP i kod błędu JustSend — bez numeru,
 * treści i pól `detail`/`errorDetails`. Bez ponawiania (także przy 429
 * z `retryAfterSeconds`): dostawca nie ma klucza idempotencji.
 */
async function sendViaJustSend(appKey: string, to: string, message: string): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JUSTSEND_TIMEOUT_MS);

  let status: number;
  let ok: boolean;
  let text: string;
  try {
    const response = await fetch(JUSTSEND_SEND_URL, {
      method: "POST",
      headers: {
        "App-Key": appKey,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender: JUSTSEND_SENDER,
        msisdn: to.replace(/^\+/, ""),
        bulkVariant: "PRO",
        content: message,
      }),
      signal: controller.signal,
    });
    status = response.status;
    ok = response.ok;
    text = await response.text().catch(() => "");
  } catch (error) {
    // Bez przyczyny z `fetch`: komunikat sieci bywa echem żądania.
    const timedOut = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
    throw new SmsProviderError(timedOut ? "JustSend error: timeout" : "JustSend error: network", "provider_transient");
  } finally {
    clearTimeout(timer);
  }

  const data = parseJustSendBody(text);
  if (!ok) {
    const code = justSendErrorCode(data);
    throw new SmsProviderError(`JustSend error: HTTP ${status}, code ${code}`, stopBatchForHttp(status, code));
  }

  const messageId = justSendMessageId(data, to);
  logger.info("SMS sent via JustSend", { to: maskPhoneNumber(to), messageId });
  return messageId;
}

/**
 * Save an SMS notification to the notifications table (audit trail).
 * Returns the id of the created notification, if any.
 *
 * Zapis przez bramę salonu wiadomości (#193): własna, krótka transakcja —
 * wołający nie może trzymać otwartej transakcji `forSalon` w trakcie wysyłki.
 */
async function saveNotification(
  msg: SmsMessage,
  status: "sent" | "failed",
  delivery: SmsDelivery = {},
  sentAt: Date = new Date()
): Promise<string | undefined> {
  const [notification] = await forSalon(msg.salonId).raw((tx) =>
    tx
      .insert(notifications)
      .values({
        salonId: msg.salonId,
        clientId: msg.clientId || null,
        type: "sms",
        // Historię czyta salon: treść bez linków zastrzeżonych dla odbiorcy.
        message: msg.auditMessage ?? msg.message,
        status,
        ...(status === "sent" ? { sentAt } : {}),
        provider: delivery.provider ?? null,
        providerMessageId: delivery.providerMessageId ?? null,
      })
      .returning()
  );

  return notification?.id;
}

/**
 * Stały komunikat logu: dostawca przyjął SMS, ale zapisu w historii (`notifications`) nie
 * udało się zrobić nawet bez wskazania klienta. Kopia numeru i treści jest u dostawcy, a
 * w bazie nie ma po niej śladu — procedura 10e (docs/runbook-krok-d.md) zbiera te wpisy co
 * miesiąc do prośby o usunięcie. Kontekst: dostawca, identyfikator (już w bezpiecznej postaci,
 * `safeProviderMessageId`) i czas wysyłki; bez numeru, treści, salonu i klienta.
 */
export const SMS_HISTORY_WRITE_FAILED_LOG = "SMS sent but history write failed";

/**
 * Zapis historii po wysyłce przyjętej przez dostawcę, gdy pierwszy zapis "sent" się nie udał —
 * nigdy nie rzuca. Wiadomość wyszła, więc ponowiony wpis też ma status "sent" i czas przyjęcia
 * (`sentAt`): historia salonu nie może pokazać „nie wysłano” dla SMS-a, który klient dostał.
 * Najpierw ponowienie z klientem; gdy i ono padnie (np. kartoteka klienta usunięta w trakcie
 * wysyłki: klucz obcy `client_id`), wpis bez klienta; gdy i ten padnie —
 * `SMS_HISTORY_WRITE_FAILED_LOG`.
 *
 * Symulacja nic nie wysłała, więc u dostawcy nie ma kopii: jedno ponowienie bez alarmu.
 *
 * Zwraca id zapisanego wpisu albo undefined, gdy żaden zapis się nie udał.
 */
async function saveAfterAcceptedSend(
  msg: SmsMessage,
  delivery: SmsDelivery,
  sentAt: Date
): Promise<string | undefined> {
  if (delivery.provider === "simulation") {
    try {
      return await saveNotification(msg, "sent", delivery, sentAt);
    } catch {
      // Bez kopii u dostawcy nie ma czego zgłaszać do usunięcia.
    }
    return undefined;
  }
  try {
    return await saveNotification(msg, "sent", delivery, sentAt);
  } catch {
    // Druga próba niżej, bez klienta.
  }
  try {
    return await saveNotification({ ...msg, clientId: undefined }, "sent", delivery, sentAt);
  } catch {
    // Log niżej.
  }
  logger.error(SMS_HISTORY_WRITE_FAILED_LOG, {
    provider: delivery.provider ?? null,
    providerMessageId: delivery.providerMessageId ?? null,
    sentAt: sentAt.toISOString(),
  });
  return undefined;
}

/**
 * Best-effort save of a "failed" notification - never throws.
 */
async function saveFailedNotification(msg: SmsMessage, delivery: SmsDelivery = {}): Promise<void> {
  try {
    await saveNotification(msg, "failed", delivery);
  } catch {
    // Ignore save failure
  }
}

/**
 * Czy wysyłka SMS przez dostawcę jest włączona? Tylko dokładnie "1" włącza;
 * brak, pusta albo inna wartość = wyłączona (domyślnie). Jedna bramka dla
 * wszystkich wiadomości wychodzących przez `sendSms` — i dla tras, które przed
 * wysyłką wsadową muszą wiedzieć, że nic nie wyjdzie (cron przypomnień 1 h).
 */
export function isSmsProviderEnabled(): boolean {
  return process.env.SMS_PROVIDER_ENABLED === "1";
}

/**
 * Czy na tym hostingu brakuje dostawcy SMS? Zwraca nazwę platformy, gdy nie ma
 * ani `JUSTSEND_APP_KEY`, ani `SMSAPI_TOKEN`, a serwer działa na hostingu
 * (Vercel, Cloud Run); w pozostałych przypadkach `null` (jest klucz albo
 * działamy poza hostingiem — lokalnie, w
 * testach, w CI). Jedno źródło warunku dla `sendSms` i dla tras, które przed
 * wysyłką wsadową muszą wiedzieć, że wiadomości nie wyjdą.
 */
export function smsProviderUnavailablePlatform(): HostingPlatform | null {
  if (process.env.JUSTSEND_APP_KEY || process.env.SMSAPI_TOKEN) return null;
  return hostingPlatform();
}

/**
 * Send an SMS message.
 *
 * Without SMS_PROVIDER_ENABLED="1" nothing is sent or simulated (also with
 * JUSTSEND_APP_KEY or SMSAPI_TOKEN set): no row in the notifications table, result
 * `success: false` with `skipped: "provider_disabled"`. Checked right after
 * the demo salon, before the phone number, so a disabled provider never leaves
 * "failed" rows either. A salon listed in SMS_BLOCKED_SALON_IDS (operator
 * kill switch, `@/lib/sms-salon-block`) gets the same result, and so does a
 * salon that does not send through the provider: SMS mode other than
 * "provider" (also a mode read error) or a salon missing from
 * SMS_PROVIDER_SALON_IDS (`@/lib/sms-provider-salons`).
 *
 * When `JUSTSEND_APP_KEY` is configured, the message is sent through the
 * JustSend REST API (variant PRO, sender `JUSTSEND_SENDER`, 10 s timeout, no
 * retry); the provider message id, when returned, is in `providerMessageId`.
 * Otherwise, when `SMSAPI_TOKEN` is configured, the message is sent through
 * the SMSAPI.pl REST API (sender name taken from `SMSAPI_SENDER`, default "Info").
 *
 * Without JUSTSEND_APP_KEY and SMSAPI_TOKEN outside hosting (local development, tests, CI), the message
 * is only logged (simulation) and saved as "sent".
 *
 * Without JUSTSEND_APP_KEY and SMSAPI_TOKEN on hosting (Vercel, Cloud Run) nothing is sent or simulated:
 * the error is logged, no row is written to the notifications table and the
 * result is `success: false` with SMS_PROVIDER_UNAVAILABLE_ERROR (no `skipped`
 * field, so callers do not treat the message as handled).
 *
 * Otherwise the message is saved to the notifications table for audit trail:
 * status "sent" on success, "failed" on a provider error.
 *
 * A message accepted by the provider (or simulated) is `success: true` even when
 * the history write fails — it already reached the recipient, so callers must not
 * send it again. `notificationId` is then the retried row's id, or absent when
 * no history row could be written.
 */
export async function sendSms(msg: SmsMessage): Promise<SmsResult> {
  // Salon demo: nic do dostawcy i bez wpisu w notifications, z każdym numerem —
  // także prawdziwym, podanym przy obcej rezerwacji na publicznej wizytówce demo.
  // Sprawdzane przed numerem, więc log nie niesie numeru.
  if (isDemoSalon(msg.salonId)) {
    logger.info("SMS skipped: demo salon", { salonId: msg.salonId });
    return { success: false, error: SMS_DEMO_SALON_ERROR, skipped: "demo_salon" };
  }

  // Bramka dostawcy (decyzja 30.11): bez jawnego włączenia żadna wiadomość nie
  // idzie do dostawcy (koszt MyHelper) ani do symulacji, bez wpisu w
  // notifications. Log bez numeru — wiadomość i tak nie wychodzi.
  if (!isSmsProviderEnabled()) {
    logger.info("SMS skipped: provider disabled", { salonId: msg.salonId });
    return { success: false, error: SMS_PROVIDER_DISABLED_ERROR, skipped: "provider_disabled" };
  }

  // Wyłącznik operatora dla jednego salonu (nadużycie, skarga dostawcy): wynik
  // jak przy wyłączonym dostawcy, więc przypomnienie nie jest oznaczane, a salon
  // nadal wysyła z telefonu. Log bez numeru i treści.
  if (isSmsSalonBlocked(msg.salonId)) {
    logger.info("SMS skipped: salon blocked", { salonId: msg.salonId, reason: "salon_blocked" });
    return { success: false, error: SMS_PROVIDER_DISABLED_ERROR, skipped: "provider_disabled" };
  }

  // Tryb SMS salonu: przez dostawcę tylko salon w trybie "provider" z listy
  // operatora (koszt idzie z konta MyHelper). Salon w trybie "phone" wysyła
  // z telefonu — wiadomość od dostawcy byłaby drugą. Błąd odczytu trybu daje
  // "off", czyli bez wysyłki.
  if (!(await salonSendsViaProvider(msg.salonId))) {
    logger.info("SMS skipped: salon not on provider SMS", { salonId: msg.salonId, reason: "sms_mode" });
    return { success: false, error: SMS_PROVIDER_DISABLED_ERROR, skipped: "provider_disabled" };
  }

  const normalizedTo = normalizePolishPhoneNumber(msg.to);
  if (!normalizedTo) {
    // N2 (audyt bezpieczeństwa): numer zamaskowany — log i wynik błędu trafiają do
    // notifications/logów Vercela, pełny numer to dana osobowa.
    logger.warn("Invalid phone number for SMS", {
      to: maskPhoneNumber(msg.to),
      salonId: msg.salonId,
    });
    await saveFailedNotification(msg);
    return {
      success: false,
      error: `Invalid phone number: ${maskPhoneNumber(msg.to)}. Expected 9 digits or +48 followed by 9 digits.`,
    };
  }

  // Numery testowe (E2E, seed): nigdy do dostawcy, także z tokenem, i bez
  // wpisu w notifications — test nie zostawia po sobie danych.
  if (isTestPhoneNumber(normalizedTo)) {
    logger.info("SMS skipped: test phone number", {
      to: maskPhoneNumber(normalizedTo),
      salonId: msg.salonId,
    });
    return { success: false, error: SMS_TEST_PHONE_ERROR, skipped: "test_phone" };
  }

  const appKey = process.env.JUSTSEND_APP_KEY;
  const token = process.env.SMSAPI_TOKEN;

  // Na hostingu bez dostawcy wiadomość nie wychodzi, więc nie może zostać
  // zapisana ani zgłoszona jako wysłana. Brak konfiguracji nie jest zdarzeniem
  // jednej wiadomości — bez wpisu w notifications; wołający dostaje błąd.
  const platform = smsProviderUnavailablePlatform();
  if (platform !== null) {
    logger.error("SMS not sent: no SMS provider configured on hosting", {
      platform,
      salonId: msg.salonId,
    });
    return { success: false, error: SMS_PROVIDER_UNAVAILABLE_ERROR };
  }

  // Dostawca znany przed wywołaniem: także wiadomość zapisana jako "failed"
  // (np. timeout) mogła do niego dotrzeć, więc wiersz go wskazuje.
  const delivery: SmsDelivery = { provider: appKey ? "justsend" : token ? "smsapi" : "simulation" };
  // Chwila przyjęcia przez dostawcę (albo symulacji); null = wysyłka się nie udała.
  let acceptedAt: Date | null = null;
  try {
    if (appKey) {
      delivery.providerMessageId = await sendViaJustSend(appKey, normalizedTo, msg.message);
    } else if (token) {
      // Real delivery through SMSAPI.pl
      delivery.providerMessageId = await sendViaSmsapi(token, normalizedTo, msg.message);
    } else {
      // Simulation mode - log instead of sending (no SMS provider configured).
      // Audyt bezpieczeństwa: numer zamaskowany, bez treści (imię, usługa, termin = PII).
      logger.info("SMS notification (simulated - no JUSTSEND_APP_KEY or SMSAPI_TOKEN)", {
        to: maskPhoneNumber(normalizedTo),
        salonId: msg.salonId,
        messageLength: msg.message.length,
      });
    }
    acceptedAt = new Date();

    // Save notification to database with 'sent' status
    const notificationId = await saveNotification(msg, "sent", delivery, acceptedAt);
    logger.info("SMS notification saved", { notificationId });

    const { providerMessageId } = delivery;
    return {
      success: true,
      notificationId,
      ...(providerMessageId ? { providerMessageId } : {}),
    };
  } catch (error) {
    // Szczegóły tylko w logu (`logger` redaguje `error` przez safe-error);
    // wołający dostaje ogólny komunikat.
    logger.error("Failed to send/save SMS", {
      error,
      to: maskPhoneNumber(normalizedTo),
      salonId: msg.salonId,
    });

    // Wysyłka przyjęta: ponowiony zapis "sent" i sukces niezależnie od jego
    // wyniku — SMS wyszedł, wołający nie może wysłać go drugi raz.
    if (acceptedAt) {
      const notificationId = await saveAfterAcceptedSend(msg, delivery, acceptedAt);
      const { providerMessageId } = delivery;
      return {
        success: true,
        ...(notificationId ? { notificationId } : {}),
        ...(providerMessageId ? { providerMessageId } : {}),
      };
    }
    await saveFailedNotification(msg, delivery);

    // Klasyfikacja tylko dla błędów dostawcy; błąd zapisu w bazie po wysyłce
    // nie zatrzymuje partii.
    const stopBatch = error instanceof SmsProviderError ? error.stopBatch : undefined;
    return {
      success: false,
      error: SMS_SEND_FAILED_ERROR,
      ...(stopBatch ? { stopBatch } : {}),
    };
  }
}

/**
 * Strefa czasowa daty i godziny w treści SMS (#232): zawsze czas warszawski,
 * niezależnie od strefy procesu. Ta sama co zegar salonu — datę i godzinę
 * formatują `formatSalonDate` / `formatSalonTime` z `@/lib/salon-clock`.
 */
export const SMS_TIME_ZONE = SALON_TIME_ZONE;

/** Dopisek w historii SMS-ów w miejscu linku potwierdzenia zgody (adresu nie zapisujemy). */
export const CONSENT_CONFIRM_LINK_PLACEHOLDER = "[link potwierdzenia zgody]";

/*
 * Zasady treści szablonów wysyłanych przez dostawcę:
 * - bez nazwy usługi i bez pracownika — nazwa zabiegu może zdradzać stan
 *   zdrowia, a SMS czyta każdy, kto ma telefon odbiorcy; SMS mówi tylko
 *   o wizycie, dniu, godzinie i salonie. Pola `serviceName` i `employeeName`
 *   w parametrach zostają, żeby nie zmieniać wołających (w tym tras zadatków),
 *   ale nie trafiają do treści;
 * - nazwa salonu jako „w salonie "<nazwa>"” — bez odmiany nazwy własnej
 *   (wcześniej „w Salon Ewa”);
 * - teksty pisane po polsku, a cała treść przechodzi przez `toGsm7Basic`:
 *   wysyłka przez dostawcę jest płatna za segment, a jeden polski znak
 *   przełącza wiadomość na UCS-2 (70 znaków na segment zamiast 160).
 */

/*
 * Bez numerów telefonu w treści: regulamin dostawcy (JustSend, § 4 ust. 5
 * lit. j) dopuszcza w treści tylko numer posiadacza konta (MyHelper), nie
 * salonu. Pola `salonPhone` i `blikPhone` w parametrach zostają (wołający
 * i ekran rezerwacji bez zmian), ale nie trafiają do treści — klientka
 * kontaktuje się „z salonem”. SMS-y z telefonu salonu (`@/lib/salon-phone-sms`)
 * tej reguły nie dotyczą.
 */

/**
 * Fragment „ w salonie "<salon>"” albo pusty napis, gdy nazwy brak po
 * przygotowaniu. Cudzysłów zamiast odmiany: nazwy własnej salonu nie odmieniamy.
 */
function salonPart(name: string): string {
  return name ? ` w salonie "${name}"` : "";
}

/** Powitanie „<imię>, ” przez `clientNameForSms` albo pusty napis. */
function greetingPart(clientName: string): string {
  const name = clientNameForSms(clientName);
  return name ? `${name}, ` : "";
}

/**
 * Parametry treści SMS o zwolnionym terminie z listy oczekujących. Celowo bez
 * danych klienta, pracownika i bez linku; `serviceName` i `salonPhone` nie
 * trafiają do treści.
 */
export interface WaitingListSmsParams {
  salonName: string | null | undefined;
  serviceName?: string | null | undefined;
  startTime: Date;
  salonPhone?: string | null | undefined;
}

/**
 * Treść SMS o zwolnionym terminie (czysta funkcja, bez wysyłki). Nazwa salonu
 * przez `salonNameForSms`; bez nazwy usługi i bez telefonu salonu. Data
 * i godzina w strefie SMS_TIME_ZONE. Fragment salonu pojawia się tylko, gdy po
 * przygotowaniu nie jest pusty. Cała treść przez `toGsm7Basic`.
 */
export function buildWaitingListSms(params: WaitingListSmsParams): string {
  const formattedDate = formatSalonDate(params.startTime, {
    day: "numeric",
    month: "long",
  });
  const formattedTime = formatSalonTime(params.startTime);

  const salon = salonPart(salonNameForSms(params.salonName));

  return toGsm7Basic(
    `Zwolnił się termin${salon}: ${formattedDate} o ${formattedTime}. ` +
      "Aby go przyjąć, zaloguj się w aplikacji i otwórz listę oczekujących."
  );
}

/**
 * Parametry SMS o przeniesieniu wizyty przez salon na inny termin. Celowo bez
 * imienia klienta, usługi i pracownika: treść niesie tylko nazwę salonu
 * i nowy termin.
 */
export interface AppointmentRescheduledSmsParams {
  clientPhone: string;
  salonName: string | null | undefined;
  newStartTime: Date;
  salonId: string;
  clientId: string;
}

/**
 * Treść SMS o przeniesieniu wizyty (czysta funkcja, bez wysyłki). Nazwa
 * salonu przez `salonNameForSms` (pusta po przygotowaniu = bez fragmentu
 * „w salonie …”); dzień tygodnia, data i godzina w strefie SMS_TIME_ZONE. Cała
 * treść przez `toGsm7Basic` — jak pozostałe szablony, kodowanie GSM-7 zamiast
 * UCS-2 (mniej segmentów; polskie litery tracą ogonki dopiero w wysyłanym tekście).
 */
export function buildAppointmentRescheduledSms(
  params: Pick<AppointmentRescheduledSmsParams, "salonName" | "newStartTime">
): string {
  const formattedDate = formatSalonDate(params.newStartTime, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const formattedTime = formatSalonTime(params.newStartTime);
  const salon = salonPart(salonNameForSms(params.salonName));

  return toGsm7Basic(
    `Zmiana terminu: Twoja wizyta${salon} została przeniesiona na ${formattedDate}, godz. ${formattedTime}. ` +
      "W razie pytań skontaktuj się z salonem."
  );
}

/** Wysyłka SMS o przeniesieniu wizyty; treść wyłącznie z `buildAppointmentRescheduledSms`. */
export async function sendAppointmentRescheduledSms(params: AppointmentRescheduledSmsParams): Promise<SmsResult> {
  return sendSms({
    to: params.clientPhone,
    message: buildAppointmentRescheduledSms(params),
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/**
 * Parametry SMS o odwołaniu wizyty przez salon. Celowo bez imienia klienta,
 * usługi i pracownika: treść niesie nazwę salonu, termin odwołanej wizyty
 * i informację o zadatku według wariantu (`CancellationDepositVariant`).
 */
export interface AppointmentCancelledSmsParams {
  clientPhone: string;
  salonName: string | null | undefined;
  salonPhone?: string | null | undefined;
  startTime: Date;
  depositVariant: CancellationDepositVariant;
  depositAmount: number;
  salonId: string;
  clientId: string;
}

/**
 * Treść SMS o odwołaniu wizyty przez salon (czysta funkcja, bez wysyłki).
 * Nazwa salonu przez `salonNameForSms`; dzień tygodnia, data i godzina
 * w strefie SMS_TIME_ZONE; bez telefonu salonu (`salonPhone` nie trafia do
 * treści). Zdanie o zadatku według wariantu: zwrot online —
 * „wróci w całości”; zadatek wpłacony do salonu — kontakt z salonem w sprawie
 * zwrotu; bez zadatku — kontakt w sprawie nowego terminu. Bez linku do
 * rezerwacji. Cała treść przez `toGsm7Basic` (GSM-7, bez ogonków).
 */
export function buildAppointmentCancelledSms(
  params: Pick<
    AppointmentCancelledSmsParams,
    "salonName" | "salonPhone" | "startTime" | "depositVariant" | "depositAmount"
  >
): string {
  const formattedDate = formatSalonDate(params.startTime, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const formattedTime = formatSalonTime(params.startTime);
  const salon = salonPart(salonNameForSms(params.salonName));
  const amount = params.depositAmount.toFixed(2);

  const depositSentence =
    params.depositVariant === "online"
      ? `Zadatek ${amount} PLN wróci w całości w ciągu 5-10 dni roboczych.`
      : params.depositVariant === "manual"
        ? `W sprawie zwrotu zadatku ${amount} PLN skontaktuj się z salonem.`
        : "W sprawie nowego terminu skontaktuj się z salonem.";

  return toGsm7Basic(
    `Odwołanie wizyty: Twoja wizyta${salon} (${formattedDate}, godz. ${formattedTime}) została odwołana przez salon. ` +
      depositSentence
  );
}

/** Wysyłka SMS o odwołaniu wizyty; treść wyłącznie z `buildAppointmentCancelledSms`. */
export async function sendAppointmentCancelledSms(params: AppointmentCancelledSmsParams): Promise<SmsResult> {
  return sendSms({
    to: params.clientPhone,
    message: buildAppointmentCancelledSms(params),
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/**
 * Send an appointment reminder SMS to the client 1 hour before the appointment.
 * Imię przez `clientNameForSms`, salon przez `salonNameForSms`, bez usługi
 * i pracownika, cała treść przez `toGsm7Basic`; puste po przygotowaniu
 * fragmenty są opuszczane („Przypomnienie: Twoja wizyta…”).
 */
export async function sendAppointmentReminderSms(params: {
  clientPhone: string;
  clientName: string;
  serviceName: string;
  employeeName: string;
  appointmentDate: Date;
  salonName: string;
  salonId: string;
  clientId?: string;
}): Promise<SmsResult> {
  const formattedTime = formatSalonTime(params.appointmentDate);
  const formattedDate = toGsm7Basic(
    formatSalonDate(params.appointmentDate, {
      day: "numeric",
      month: "long",
    })
  );

  const salon = salonPart(salonNameForSms(params.salonName));
  const greeting = greetingPart(params.clientName);

  const message = toGsm7Basic(
    `Przypomnienie: ${greeting}Twoja wizyta${salon} już dzisiaj o ${formattedTime} (${formattedDate}). Do zobaczenia!`
  );

  return sendSms({
    to: params.clientPhone,
    message,
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/**
 * Parametry SMS przypomnienia na dobę przed wizytą (trasa
 * /api/reminders/appointment). `clientName` to imię i nazwisko jako jedno pole
 * — jak w pozostałych szablonach; reguła imienia (`clientNameForSms`, w tym
 * limit SMS_CLIENT_NAME_MAX) działa na całym połączonym tekście, więc
 * wstrzyknięta treść nie może się rozłożyć na dwa pola, z których każde
 * osobno mieści się w limicie.
 */
export interface AppointmentReminder24hSmsParams {
  clientPhone: string;
  clientName: string;
  serviceName: string | null | undefined;
  employeeName: string;
  appointmentDate: Date;
  salonName: string | null | undefined;
  salonId: string;
  clientId?: string | undefined;
}

/**
 * Treść SMS przypomnienia na dobę przed wizytą (czysta funkcja, bez wysyłki).
 * Imię przez `clientNameForSms`, salon przez `salonNameForSms`, bez usługi
 * i pracownika, data z dniem tygodnia i rokiem; cała treść przez
 * `toGsm7Basic`; data i godzina w strefie SMS_TIME_ZONE. Puste po
 * przygotowaniu fragmenty są opuszczane („Przypomnienie: Twoja wizyta
 * odbędzie się …”). Inne brzmienie niż `sendAppointmentReminderSms`, które
 * mówi „już dzisiaj”.
 */
export function buildAppointmentReminder24hSms(params: AppointmentReminder24hSmsParams): string {
  const formattedDate = toGsm7Basic(
    formatSalonDate(params.appointmentDate, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    })
  );
  const formattedTime = formatSalonTime(params.appointmentDate);

  const greeting = greetingPart(params.clientName);
  const salon = salonPart(salonNameForSms(params.salonName));

  return toGsm7Basic(
    `Przypomnienie: ${greeting}Twoja wizyta${salon} odbędzie się ${formattedDate} o godz. ${formattedTime}. Do zobaczenia!`
  );
}

/** Send the 24h appointment reminder SMS with the text from buildAppointmentReminder24hSms. */
export async function sendAppointmentReminder24hSms(params: AppointmentReminder24hSmsParams): Promise<SmsResult> {
  return sendSms({
    to: params.clientPhone,
    message: buildAppointmentReminder24hSms(params),
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/**
 * Send a booking confirmation SMS right after an appointment is created
 * without a deposit (Stripe deposit bookings get their confirmation after
 * payment; BLIK deposit bookings get sendBlikDepositBookingSms instead).
 * Imię przez `clientNameForSms`, salon przez `salonNameForSms`, bez usługi
 * i pracownika, cała treść przez `toGsm7Basic`; puste po przygotowaniu
 * fragmenty są opuszczane („Potwierdzenie rezerwacji: Twoja wizyta…”).
 *
 * `consentConfirmUrl`: gość zaznaczył przy rezerwacji zgodę na wiadomości
 * o wolnych terminach — SMS idzie na podany numer, więc link potwierdzenia
 * dociera tylko do właściciela numeru (podwójne potwierdzenie zgody). Do
 * historii SMS-ów (`notifications`, czyta ją salon) idzie treść z dopiskiem
 * `CONSENT_CONFIRM_LINK_PLACEHOLDER` zamiast adresu, także przy nieudanej wysyłce.
 */
export async function sendBookingConfirmationSms(params: {
  clientPhone: string;
  clientName: string;
  serviceName: string;
  employeeName: string;
  appointmentDate: Date;
  salonName: string;
  salonId: string;
  clientId?: string;
  consentConfirmUrl?: string | null;
}): Promise<SmsResult> {
  const formattedDate = toGsm7Basic(
    formatSalonDate(params.appointmentDate, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    })
  );
  const formattedTime = formatSalonTime(params.appointmentDate);

  const salon = salonPart(salonNameForSms(params.salonName));
  const greeting = greetingPart(params.clientName);
  const base = `Potwierdzenie rezerwacji: ${greeting}Twoja wizyta${salon} została umówiona na ${formattedDate} o ${formattedTime}. Do zobaczenia!`;
  const consentLead = " Chcesz SMS-y o wolnych terminach? Potwierdź:";

  if (!params.consentConfirmUrl) {
    return sendSms({ to: params.clientPhone, message: toGsm7Basic(base), salonId: params.salonId, clientId: params.clientId });
  }

  return sendSms({
    to: params.clientPhone,
    message: toGsm7Basic(`${base}${consentLead} ${params.consentConfirmUrl}`),
    // Znacznik poza toGsm7Basic: treść historii nie wychodzi do dostawcy.
    auditMessage: `${toGsm7Basic(`${base}${consentLead}`)} ${CONSENT_CONFIRM_LINK_PLACEHOLDER}`,
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/**
 * Send a payment confirmation SMS to the client after a deposit payment.
 * `salonName` przechodzi przez `salonNameForSms`; pusty wynik (null, pusty
 * napis, nazwa jak adres albo spoza GSM-7) → treść bez fragmentu
 * „w salonie …”. Imię przez `clientNameForSms` (pusty wynik → bez powitania),
 * bez usługi i pracownika („za wizytę”), cała treść przez `toGsm7Basic`.
 */
export async function sendPaymentConfirmationSms(params: {
  clientPhone: string;
  clientName: string;
  amount: number;
  currency: string;
  serviceName: string;
  appointmentDate: Date;
  employeeName: string;
  salonName: string | null;
  salonId: string;
  clientId?: string;
}): Promise<SmsResult> {
  const formattedDate = toGsm7Basic(
    formatSalonDate(params.appointmentDate, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
  );

  const salon = salonPart(salonNameForSms(params.salonName));
  const greeting = greetingPart(params.clientName);

  const message = toGsm7Basic(
    `Potwierdzenie płatności: ${greeting}zadatek ${params.amount.toFixed(2)} ${params.currency} za wizytę${salon} dnia ${formattedDate} został przyjęty. Dziękujemy!`
  );

  return sendSms({
    to: params.clientPhone,
    message,
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/**
 * Parametry SMS o rezerwacji z zadatkiem płatnym BLIK-iem na telefon salonu.
 * `blikPhone` i `title` to dokładnie te wartości, które klient dostał
 * w odpowiedzi rezerwacji — wołający nie czyta ich ponownie z bazy, żeby SMS
 * i ekran nie mogły się rozjechać (np. gdy właściciel zmieni numer w trakcie).
 * `blikPhone` nie trafia do treści (bez numerów telefonu w SMS przez dostawcę);
 * numer do wpłaty klientka ma na ekranie rezerwacji.
 */
export interface BlikDepositBookingSmsParams {
  clientPhone: string;
  clientName: string;
  serviceName: string;
  employeeName: string;
  appointmentDate: Date;
  salonName: string | null;
  salonId: string;
  clientId?: string | undefined;
  blikPhone: string;
  amount: number;
  title: string;
}

/**
 * Treść SMS o rezerwacji z zadatkiem BLIK (czysta funkcja, bez wysyłki).
 * Tekst szablonu i data przechodzą przez `toGsm7Basic`, nazwa salonu przez
 * `salonNameForSms`; bez usługi i pracownika („wizyta”).
 * Imię klienta (z kartoteki albo z publicznego formularza) przez `clientNameForSms`:
 * imię z adresem, cyfrą albo ponad limit jest pomijane i treść idzie bez
 * powitania. Kwota i tytuł nie są skracane — bez nich klient nie zapłaci;
 * tytuł idzie bez zmian, bo musi być identyczny z tym, co pokazał ekran
 * rezerwacji. Bez numeru BLIK: treść odsyła do numeru z ekranu rezerwacji.
 * Data i godzina w strefie SMS_TIME_ZONE.
 */
export function buildBlikDepositBookingSms(params: BlikDepositBookingSmsParams): string {
  const formattedDate = toGsm7Basic(
    formatSalonDate(params.appointmentDate, {
      day: "numeric",
      month: "long",
    })
  );
  const formattedTime = formatSalonTime(params.appointmentDate);

  const salon = salonPart(salonNameForSms(params.salonName));
  const greeting = greetingPart(params.clientName);

  // Tytuł doklejany poza `toGsm7Basic`: musi być identyczny z tym, co pokazał
  // ekran rezerwacji.
  return (
    toGsm7Basic(
      `Rezerwacja przyjęta: ${greeting}wizyta${salon} ${formattedDate} o ${formattedTime}. ` +
        `Wpłać zadatek ${params.amount.toFixed(2)} PLN BLIK-iem na numer z ekranu rezerwacji, tytuł:`
    ) +
    ` ${params.title}. ` +
    toGsm7Basic("Salon potwierdzi wpłatę.")
  );
}

/**
 * Send the BLIK deposit booking SMS right after the booking is created:
 * the appointment is reserved, the deposit is paid by BLIK to the salon's
 * phone and confirmed manually by the salon.
 */
export async function sendBlikDepositBookingSms(params: BlikDepositBookingSmsParams): Promise<SmsResult> {
  return sendSms({
    to: params.clientPhone,
    message: buildBlikDepositBookingSms(params),
    salonId: params.salonId,
    clientId: params.clientId,
  });
}

/** Powód nieudanej wysyłki z zamkniętej listy (do logu zamiast `result.error`, który może nieść zamaskowany numer). */
export type SmsFailureReason =
  | "test_phone"
  | "demo_salon"
  | "provider_disabled"
  | "provider_unavailable"
  | "send_failed"
  | "rejected";

export function smsFailureReason(result: SmsResult): SmsFailureReason {
  if (result.skipped === "test_phone") return "test_phone";
  if (result.skipped === "demo_salon") return "demo_salon";
  if (result.skipped === "provider_disabled") return "provider_disabled";
  if (result.error === SMS_PROVIDER_UNAVAILABLE_ERROR) return "provider_unavailable";
  if (result.error === SMS_SEND_FAILED_ERROR) return "send_failed";
  return "rejected";
}

/**
 * Parametry SMS po ręcznym oznaczeniu zadatku jako wpłaconego przez salon.
 * Celowo bez imienia klienta, usługi, pracownika i numeru BLIK: treść ma się
 * zmieścić w jednym segmencie GSM-7 i nie niesie tekstu z publicznego formularza.
 */
export interface DepositMarkedSmsParams {
  clientPhone: string;
  amount: number;
  appointmentDate: Date;
  salonName: string | null | undefined;
  salonId: string;
  clientId?: string | undefined;
}

/**
 * Treść SMS po ręcznym oznaczeniu zadatku (czysta funkcja, bez wysyłki).
 * Nazwa salonu przez `salonNameForSms` (pusty wynik → bez fragmentu
 * „w salonie …”), cała treść przez `toGsm7Basic`, data i godzina w strefie
 * SMS_TIME_ZONE. „Przez salon”: wpłatę oznacza salon ręcznie, MyHelper jej nie
 * weryfikuje. Najdłuższa treść (kwota 11 znaków, data 15, salon 40) ma 158
 * znaków, czyli jeden segment.
 */
export function buildDepositMarkedSms(params: DepositMarkedSmsParams): string {
  const formattedDate = toGsm7Basic(
    formatSalonDate(params.appointmentDate, { day: "numeric", month: "long" })
  );
  const formattedTime = formatSalonTime(params.appointmentDate);
  const salon = salonPart(salonNameForSms(params.salonName));
  return toGsm7Basic(
    `Zadatek ${params.amount.toFixed(2)} PLN za wizytę ${formattedDate} o ${formattedTime}${salon} został potwierdzony przez salon. Do zobaczenia!`
  );
}

/** Send the SMS with the text from buildDepositMarkedSms. */
export async function sendDepositMarkedSms(params: DepositMarkedSmsParams): Promise<SmsResult> {
  return sendSms({
    to: params.clientPhone,
    message: buildDepositMarkedSms(params),
    salonId: params.salonId,
    clientId: params.clientId,
  });
}
