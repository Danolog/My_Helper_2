import { isDemoSalon } from "@/lib/demo-salon";
import { type HostingPlatform, hostingPlatform } from "@/lib/hosting";
import { logger } from "@/lib/logger";
import { maskPhoneNumber, normalizePolishPhoneNumber } from "@/lib/phone";
import type { CancellationDepositVariant } from "@/lib/salon-cancellation";
import { formatSalonDate, formatSalonTime } from "@/lib/salon-clock";
import { SALON_TIME_ZONE } from "@/lib/salon-working-hours";
import { notifications } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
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
   * więc wołający nie może oznaczać wizyty jako "przypomnianej".
   */
  skipped?: "test_phone" | "demo_salon" | "provider_disabled" | undefined;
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
): Promise<void> {
  const body = new URLSearchParams({
    format: "json",
    to,
    message,
    from: process.env.SMSAPI_SENDER || DEFAULT_SENDER,
    encoding: "utf-8",
  });

  const response = await fetch(SMSAPI_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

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
    throw new Error(`SMSAPI error: code ${code}`);
  }

  if (!response.ok) {
    throw new Error(`SMSAPI error: HTTP ${response.status}`);
  }

  logger.info("SMS sent via SMSAPI", {
    to: maskPhoneNumber(to),
    count: data?.count,
    messageId: data?.list?.[0]?.id,
  });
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
  status: "sent" | "failed"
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
        ...(status === "sent" ? { sentAt: new Date() } : {}),
      })
      .returning()
  );

  return notification?.id;
}

/**
 * Best-effort save of a "failed" notification - never throws.
 */
async function saveFailedNotification(msg: SmsMessage): Promise<void> {
  try {
    await saveNotification(msg, "failed");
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
 * `SMSAPI_TOKEN`, a serwer działa na hostingu (Vercel, Cloud Run); w pozostałych
 * przypadkach `null` (jest token albo działamy poza hostingiem — lokalnie, w
 * testach, w CI). Jedno źródło warunku dla `sendSms` i dla tras, które przed
 * wysyłką wsadową muszą wiedzieć, że wiadomości nie wyjdą.
 */
export function smsProviderUnavailablePlatform(): HostingPlatform | null {
  if (process.env.SMSAPI_TOKEN) return null;
  return hostingPlatform();
}

/**
 * Send an SMS message.
 *
 * Without SMS_PROVIDER_ENABLED="1" nothing is sent or simulated (also with
 * SMSAPI_TOKEN set): no row in the notifications table, result
 * `success: false` with `skipped: "provider_disabled"`. Checked right after
 * the demo salon, before the phone number, so a disabled provider never leaves
 * "failed" rows either.
 *
 * When `SMSAPI_TOKEN` is configured, the message is sent through the
 * SMSAPI.pl REST API (sender name taken from `SMSAPI_SENDER`, default "Info").
 *
 * Without a token outside hosting (local development, tests, CI), the message
 * is only logged (simulation) and saved as "sent".
 *
 * Without a token on hosting (Vercel, Cloud Run) nothing is sent or simulated:
 * the error is logged, no row is written to the notifications table and the
 * result is `success: false` with SMS_PROVIDER_UNAVAILABLE_ERROR (no `skipped`
 * field, so callers do not treat the message as handled).
 *
 * Otherwise the message is saved to the notifications table for audit trail:
 * status "sent" on success, "failed" on any error.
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

  try {
    if (token) {
      // Real delivery through SMSAPI.pl
      await sendViaSmsapi(token, normalizedTo, msg.message);
    } else {
      // Simulation mode - log instead of sending (no SMS provider configured).
      // Audyt bezpieczeństwa: numer zamaskowany, bez treści (imię, usługa, termin = PII).
      logger.info("SMS notification (simulated - no SMSAPI_TOKEN)", {
        to: maskPhoneNumber(normalizedTo),
        salonId: msg.salonId,
        messageLength: msg.message.length,
      });
    }

    // Save notification to database with 'sent' status
    const notificationId = await saveNotification(msg, "sent");
    logger.info("SMS notification saved", { notificationId });

    return {
      success: true,
      notificationId,
    };
  } catch (error) {
    // Szczegóły tylko w logu (`logger` redaguje `error` przez safe-error);
    // wołający dostaje ogólny komunikat.
    logger.error("Failed to send/save SMS", {
      error,
      to: maskPhoneNumber(normalizedTo),
      salonId: msg.salonId,
    });

    // Try to save notification with failed status
    await saveFailedNotification(msg);

    return {
      success: false,
      error: SMS_SEND_FAILED_ERROR,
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

/**
 * Telefon salonu w treści SMS: po obcięciu spacji w całości cyfry, spacje,
 * nawiasy i myślniki (opcjonalny „+” na początku), 6–20 znaków, w tym co
 * najmniej 6 cyfr. Wartość niepasująca nie jest poprawiana — fragment
 * z telefonem jest pomijany.
 */
const SMS_SALON_PHONE = /^(?=(?:\D*\d){6})\+?[0-9 ()-]{6,20}$/;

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
 * danych klienta, pracownika i bez linku; `serviceName` nie trafia do treści.
 */
export interface WaitingListSmsParams {
  salonName: string | null | undefined;
  serviceName?: string | null | undefined;
  startTime: Date;
  salonPhone?: string | null | undefined;
}

/**
 * Treść SMS o zwolnionym terminie (czysta funkcja, bez wysyłki). Nazwa salonu
 * przez `salonNameForSms`; bez nazwy usługi; telefon salonu tylko, gdy
 * w całości pasuje do SMS_SALON_PHONE. Data i godzina w strefie SMS_TIME_ZONE.
 * Fragmenty salonu i telefonu pojawiają się tylko, gdy po przygotowaniu nie są
 * puste. Cała treść przez `toGsm7Basic`.
 */
export function buildWaitingListSms(params: WaitingListSmsParams): string {
  const formattedDate = formatSalonDate(params.startTime, {
    day: "numeric",
    month: "long",
  });
  const formattedTime = formatSalonTime(params.startTime);

  const salon = salonPart(salonNameForSms(params.salonName));

  const rawPhone = (params.salonPhone ?? "").trim();
  const phone = SMS_SALON_PHONE.test(rawPhone) ? rawPhone : "";
  const phonePart = phone ? ` lub zadzwoń: ${phone}` : "";

  return toGsm7Basic(
    `Zwolnił się termin${salon}: ${formattedDate} o ${formattedTime}. ` +
      `Aby go przyjąć, zaloguj się w aplikacji i otwórz listę oczekujących${phonePart}.`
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
 * w strefie SMS_TIME_ZONE; telefon salonu tylko, gdy w całości pasuje do
 * SMS_SALON_PHONE. Zdanie o zadatku według wariantu: zwrot online —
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
  const rawPhone = (params.salonPhone ?? "").trim();
  const phonePart = SMS_SALON_PHONE.test(rawPhone) ? `: ${rawPhone}` : "";
  const amount = params.depositAmount.toFixed(2);

  const depositSentence =
    params.depositVariant === "online"
      ? `Zadatek ${amount} PLN wróci w całości w ciągu 5-10 dni roboczych.`
      : params.depositVariant === "manual"
        ? `W sprawie zwrotu zadatku ${amount} PLN skontaktuj się z salonem${phonePart}.`
        : `W sprawie nowego terminu skontaktuj się z salonem${phonePart}.`;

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
 * powitania. Numer BLIK, kwota i tytuł nie są skracane — bez nich
 * klient nie zapłaci; numer i tytuł idą bez zmian, bo muszą być identyczne
 * z tym, co pokazał ekran rezerwacji. Data i godzina w strefie SMS_TIME_ZONE.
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

  // Numer BLIK i tytuł doklejane poza `toGsm7Basic`: muszą być identyczne
  // z tym, co pokazał ekran rezerwacji.
  return (
    toGsm7Basic(
      `Rezerwacja przyjęta: ${greeting}wizyta${salon} ${formattedDate} o ${formattedTime}. ` +
        `Wpłać zadatek ${params.amount.toFixed(2)} PLN BLIK-iem na telefon`
    ) +
    ` ${params.blikPhone}, ` +
    toGsm7Basic("tytuł:") +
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
