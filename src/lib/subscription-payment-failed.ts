/**
 * E-mail do właściciela salonu o nieudanej płatności za plan (webhook Stripe
 * `invoice.payment_failed`). Treść: płatność kartą odrzucona, termin pełnego
 * dostępu (okres łaski `PAST_DUE_GRACE_DAYS` z regulaminu), co zrobić.
 * Bez danych karty (marka, końcówka numeru, powód odmowy banku) i bez kwot.
 *
 * Wysyłka nigdy nie rzuca: brak właściciela, brak adresu i błąd dostawcy
 * kończą się logiem z identyfikatorami (bez adresu e-mail i bez linku do
 * faktury), a webhook oddaje 200. Idempotencję (jeden e-mail na próbę
 * płatności) zapewnia wołający: e-mail idzie tylko wtedy, gdy ta próba została
 * właśnie zapisana w `subscription_payments`.
 */
import { renderEmailButton, renderEmailLayout, sendEmail } from "@/lib/email";
import { escapeHtml, safeHttpUrl } from "@/lib/escape-html";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { findSalonOwnerEmail } from "@/lib/server/system";
import { PAST_DUE_GRACE_DAYS } from "@/lib/subscription-predicates";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

export const PAYMENT_FAILED_EMAIL_SUBJECT = "MyHelper — płatność za plan nie przeszła";

const DATE_PL = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/Warsaw",
});

export interface PaymentFailedEmailInput {
  /** Koniec okresu łaski (pełnego dostępu) albo null, gdy nie da się go policzyć. */
  graceEndsAt: Date | null;
  /** Strona faktury Stripe do opłacenia inną kartą (z podpisanego zdarzenia) albo null. */
  payUrl: string | null;
  now: Date;
}

/** Zdania e-maila w kolejności (wspólne dla HTML i tekstu). */
export function paymentFailedEmailLines(input: PaymentFailedEmailInput): {
  intro: string[];
  pay: string | null;
  outro: string[];
} {
  const inGrace = input.graceEndsAt !== null && input.graceEndsAt.getTime() > input.now.getTime();
  const access = inGrace
    ? `Zgodnie z regulaminem masz ${PAST_DUE_GRACE_DAYS} dni na uregulowanie płatności: pełny dostęp do panelu zostaje do ${DATE_PL.format(input.graceEndsAt as Date)}. Jeśli do tego dnia płatność nie przejdzie, panel przejdzie w tryb tylko do odczytu: dane zostaną, ale dodawanie i zmiany będą wstrzymane.`
    : "Panel jest teraz w trybie tylko do odczytu: dane salonu zostają, ale dodawanie i zmiany są wstrzymane do opłacenia planu.";
  return {
    intro: [
      "Dzień dobry,",
      "nie udało się pobrać opłaty za plan MyHelper: płatność kartą została odrzucona.",
      access,
    ],
    pay: input.payUrl ? "Zaktualizuj kartę: opłać zaległą fakturę inną kartą na bezpiecznej stronie płatności Stripe." : null,
    outro: [
      `Jeśli chcesz zmienić kartę do kolejnych płatności albo masz pytania, napisz na ${SUPPORT_CONTACT}.`,
    ],
  };
}

export function renderPaymentFailedEmail(input: PaymentFailedEmailInput): { subject: string; html: string; text: string } {
  const payUrl = input.payUrl ? safeHttpUrl(input.payUrl) : null;
  const { intro, pay, outro } = paymentFailedEmailLines({ ...input, payUrl });
  const p = (s: string) => `<p style="margin:0 0 12px;">${escapeHtml(s)}</p>`;
  const body = [
    ...intro.map(p),
    ...(pay && payUrl ? [p(pay), renderEmailButton(payUrl, "Opłać fakturę")] : []),
    ...outro.map(p),
  ].join("\n");
  const text = [...intro, ...(pay && payUrl ? [pay, payUrl] : []), ...outro].join("\n");
  const subject = PAYMENT_FAILED_EMAIL_SUBJECT;
  return { subject, html: renderEmailLayout(subject, body), text };
}

export interface PaymentFailedNotice {
  eventId: string;
  salonId: string;
  subscriptionId: string;
  graceEndsAt: Date | null;
  payUrl: string | null;
}

/**
 * Wysyła e-mail o nieudanej płatności do właściciela salonu. Nigdy nie rzuca;
 * wynik: `sent`, `no_owner_email`, `skipped` (salon demo) albo `failed` (log z powodem).
 */
export async function notifyOwnerOfFailedPayment(
  notice: PaymentFailedNotice,
  now: Date = new Date()
): Promise<"sent" | "no_owner_email" | "skipped" | "failed"> {
  const ids = { eventId: notice.eventId, salonId: notice.salonId, subscriptionId: notice.subscriptionId };
  try {
    const to = await findSalonOwnerEmail(notice.salonId);
    if (!to) {
      logger.warn("Payment failed e-mail NOT sent — salon owner has no e-mail address", ids);
      return "no_owner_email";
    }
    const { subject, html, text } = renderPaymentFailedEmail({
      graceEndsAt: notice.graceEndsAt,
      payUrl: notice.payUrl,
      now,
    });
    const result = await sendEmail({
      to,
      subject,
      html,
      text,
      // Wpis w `notifications` salonu (bez klientki) zostaje jako ślad wysyłki; salon demo nic nie wysyła.
      salonId: notice.salonId,
    });
    if (result.skipped) {
      logger.info("Payment failed e-mail skipped — demo salon", ids);
      return "skipped";
    }
    if (!result.success) {
      logger.error("Payment failed e-mail NOT sent", { ...ids, reason: result.error ?? "unknown" });
      return "failed";
    }
    logger.info("Payment failed e-mail sent to salon owner", ids);
    return "sent";
  } catch (error) {
    logger.error("Payment failed e-mail NOT sent", { ...ids, reason: "exception", ...toErrorIdentity(error) });
    return "failed";
  }
}
