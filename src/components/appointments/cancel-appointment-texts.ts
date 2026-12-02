/**
 * Teksty okna odwołania wizyty przez salon i toastów po odwołaniu
 * (refund-fix RF3; brzmienie z decyzji produktowej, 2026-11-15 — dosłownie).
 *
 * Bez obietnicy SMS i bez wariantu „utrata zadatku”: odwołanie przez salon
 * zawsze zwraca zadatek w całości (RF1, `depositForfeited` zawsze false).
 * Okno nie zapowiada kanału powiadomienia; po odwołaniu komunikat mówi, co
 * faktycznie dotarło do klienta (`clientNotification` z odpowiedzi API).
 */
import type { CancellationNotificationResult } from "@/lib/cancellation-notification-result";
import type { CancellationDepositVariant } from "@/lib/salon-cancellation";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

export { SUPPORT_CONTACT };

export const CANCEL_DIALOG_TITLE = "Odwołać wizytę?";
export const CANCEL_DIALOG_CONFIRM = "Odwołaj wizytę";
export const CANCEL_DIALOG_BACK = "Wróć";

/** Pole „powiadom klienta” w oknie: bez numeru telefonu i bez obietnicy SMS. */
export const CANCEL_NOTIFY_LABEL = "Powiadom klienta o odwołaniu";
export const CANCEL_NOTIFY_HINT = "Po odwołaniu zobaczysz, czy powiadomienie dotarło do klienta.";

function formatAmount(amount: number): string {
  return amount.toFixed(2);
}

/** 1: zadatek opłacony online (Stripe) — zwrot automatyczny. */
export function cancelDialogBodyOnline(amount: number): string {
  return `Klient dostanie zwrot całego zadatku: ${formatAmount(amount)} PLN. Pieniądze wrócą na kartę lub konto, z którego płacił, zwykle w ciągu 5–10 dni roboczych. Odwołania nie można cofnąć.`;
}

/** 1b: zadatek wpłacony bezpośrednio do salonu — salon zwraca sam. */
export function cancelDialogBodyManual(amount: number): string {
  return `Klient wpłacił zadatek ${formatAmount(amount)} PLN bezpośrednio do salonu, więc zwróć mu go w całości samodzielnie. Odwołania nie można cofnąć.`;
}

/** 2: brak zadatku albo zadatek nieopłacony. */
export const CANCEL_DIALOG_BODY_NO_DEPOSIT =
  "Ta wizyta nie ma opłaconego zadatku, więc nie ma czego zwracać. Odwołania nie można cofnąć.";

export function cancelDialogBody(variant: CancellationDepositVariant, amount: number): string {
  if (variant === "online") return cancelDialogBodyOnline(amount);
  if (variant === "manual") return cancelDialogBodyManual(amount);
  return CANCEL_DIALOG_BODY_NO_DEPOSIT;
}

/** 3: toast po odwołaniu. */
export const CANCELLED_TOAST_TITLE = "Wizyta odwołana";
export function cancelledToastRefundDescription(amount: number): string {
  return `Zlecony zwrot zadatku: ${formatAmount(amount)} PLN. Klient dostanie pieniądze zwykle w ciągu 5–10 dni roboczych.`;
}

/** 4: toast nieudanego zwrotu — bez auto-zamknięcia. */
export const REFUND_FAILED_TOAST_TITLE = "Wizyta odwołana, ale zwrot zadatku się nie udał";
export function refundFailedToastDescription(amount: number): string {
  return `Zadatek ${formatAmount(amount)} PLN nie wrócił do klienta automatycznie. Napisz do nas: ${SUPPORT_CONTACT}, a zwrócimy go ręcznie. Nie oddawaj zadatku z kasy salonu, bo te pieniądze są na naszym koncie.`;
}

/** 5: odmowa serwera — tytuł toasta błędu odwołania. */
export const CANCEL_FAILED_TOAST_TITLE = "Nie udało się odwołać wizyty";
/** 5a: 500 — opis bez powtórzenia tytułu; okno zostaje otwarte. */
export const CANCEL_FAILED_SERVER_DESCRIPTION = "Spróbuj ponownie za chwilę.";

/** 6: wizyty nie ma już w kalendarzu (404 `APPOINTMENT_NOT_FOUND`) — okno się zamyka. */
export const APPOINTMENT_GONE_TOAST_TITLE = "Tej wizyty nie ma już w kalendarzu";
export const APPOINTMENT_GONE_TOAST_DESCRIPTION =
  "Ktoś ją zmienił albo usunął w międzyczasie. Odświeżyliśmy kalendarz.";

/** 7: wizyta już odwołana (`APPOINTMENT_CANCELLED`) — informacja, nie błąd; okno się zamyka. */
export const ALREADY_CANCELLED_TOAST_TITLE = "Ta wizyta jest już odwołana";
export const ALREADY_CANCELLED_TOAST_DESCRIPTION =
  "Ktoś zrobił to wcześniej, nic więcej nie trzeba robić. Odświeżyliśmy kalendarz.";

/** 8: powiadomienie o odwołaniu nie dotarło do klienta żadnym kanałem. */
export const CLIENT_NOT_NOTIFIED_TEXT = "Klient nie otrzymał powiadomienia o odwołaniu — zadzwoń do niego.";

/**
 * 8b: tryb „SMS z telefonu salonu”, aplikacja nie powiadomiła klienta —
 * zamiast „zadzwoń” salon ma wysłać SMS ze swojego telefonu. Tekst mówi
 * wprost, że klient nie dostał powiadomienia, i nie sugeruje, że wiadomość
 * wysyła MyHelper.
 */
export const CLIENT_SMS_FROM_PHONE_HINT =
  "Klient nie otrzymał powiadomienia o odwołaniu — wyślij mu SMS ze swojego telefonu.";

/** 8a: salon zaznaczył „Powiadom”, ale wizyta już się zaczęła — trasa nic nie wysłała. */
export const CLIENT_NOT_NOTIFIED_STARTED_TEXT = "Wizyta już się zaczęła — powiadomienia nie wysłano.";

/**
 * Opis wyniku powiadomienia klienta zgodny z faktyczną wysyłką. `undefined`,
 * gdy trasa nie podjęła wysyłki (bez zaznaczenia albo wizyta bez klienta) —
 * komunikat nie obiecuje wtedy niczego. Zaznaczone „Powiadom” przy wizycie,
 * która już się zaczęła, daje zdanie, dlaczego nic nie wyszło.
 */
export function cancellationNotificationDescription(
  result: CancellationNotificationResult | null | undefined
): string | undefined {
  if (!result) return undefined;
  if (result.reason === "appointment_started") return CLIENT_NOT_NOTIFIED_STARTED_TEXT;
  if (!result.notified) return CLIENT_NOT_NOTIFIED_TEXT;
  const channels = [result.sms === "sent" ? "SMS" : null, result.push === "sent" ? "push" : null].filter(Boolean);
  return `Klient otrzymał powiadomienie o odwołaniu (${channels.join(" i ")}).`;
}

export interface SalonCancellationDetails {
  depositAmount: number;
  depositRefunded?: boolean;
  depositVariant?: CancellationDepositVariant;
  refundFailed?: boolean;
  refund?: { amount?: number | null; failedAmount?: number | null } | null;
  /** Wynik wysyłki powiadomienia; `null`/brak = wysyłki nie podjęto. */
  clientNotification?: CancellationNotificationResult | null;
}

export type CancelToast =
  | { kind: "error"; title: string; description: string; duration: number; closeButton: true }
  | { kind: "warning"; title: string; description: string; duration: number; closeButton: true }
  | { kind: "success"; title: string; description?: string };

/** Kontekst okna odwołania, którego nie ma w odpowiedzi API. */
export interface SalonCancelToastOptions {
  /**
   * Czy obok pokaże się okienko „SMS z telefonu salonu” (wynik `followUpSms`
   * w oknie odwołania — liczony raz, tu tylko przekazany).
   */
  smsFromPhone?: boolean;
}

/** Zdania opisu w kolejności; puste pomijane. */
function joinSentences(...parts: Array<string | undefined>): string | undefined {
  const text = parts.filter(Boolean).join(" ");
  return text || undefined;
}

/**
 * Który toast pokazać po udanym DELETE (RF3). Toast bez auto-zamknięcia ma
 * zawsze krzyżyk (`closeButton`) — inaczej nie da się go zamknąć. Nieudany zwrot — błąd bez
 * auto-zamknięcia; powiadomienie, które nie dotarło — ostrzeżenie bez
 * auto-zamknięcia (salon musi zadzwonić); w obu opis wyniku powiadomienia.
 * Wyjątek: w trybie „SMS z telefonu salonu”, gdy kanał SMS aplikacji był
 * pominięty (nie: nieudany), zwykły sukces z odesłaniem do okienka SMS —
 * zamiast dwóch sprzecznych komunikatów naraz.
 */
export function salonCancelToast(
  details: SalonCancellationDetails | undefined,
  options: SalonCancelToastOptions = {}
): CancelToast {
  const amount = details?.refund?.amount ?? details?.depositAmount ?? 0;
  const notification = details?.clientNotification;
  const notificationText = cancellationNotificationDescription(notification);
  if (details?.refundFailed) {
    // Kwota, która NIE wróciła — nie suma udanych zwrotów (recenzja, #98).
    const failedAmount = details?.refund?.failedAmount ?? details?.depositAmount ?? 0;
    return {
      kind: "error",
      title: REFUND_FAILED_TOAST_TITLE,
      description: joinSentences(refundFailedToastDescription(failedAmount), notificationText)!,
      duration: Infinity,
      closeButton: true,
    };
  }
  const refundText =
    details?.depositVariant === "online" && details.depositRefunded ? cancelledToastRefundDescription(amount) : undefined;
  // Wizyta już trwała: nikt nie próbował wysłać, więc to informacja, nie ostrzeżenie „zadzwoń”.
  if (notification && !notification.notified && notification.reason !== "appointment_started") {
    if (options.smsFromPhone && notification.sms === "skipped") {
      return {
        kind: "success",
        title: CANCELLED_TOAST_TITLE,
        description: joinSentences(refundText, CLIENT_SMS_FROM_PHONE_HINT)!,
      };
    }
    return {
      kind: "warning",
      title: CANCELLED_TOAST_TITLE,
      description: joinSentences(refundText, notificationText)!,
      duration: Infinity,
      closeButton: true,
    };
  }
  const description = joinSentences(refundText, notificationText);
  return description
    ? { kind: "success", title: CANCELLED_TOAST_TITLE, description }
    : { kind: "success", title: CANCELLED_TOAST_TITLE };
}
