import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import Stripe from "stripe";
// ADR-001 sekcja 4: webhook Stripe — kontekst salonu z danych zdarzenia, nie z sesji; świadomie surowe db
import { db } from "@/lib/db";
import { confirmDepositPayment } from "@/lib/deposit-confirmation";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import {
  appointments,
  depositPayments,
  salonSubscriptions,
  subscriptionPayments,
  subscriptionPlans,
} from "@/lib/schema";
import { getStripe, getStripeWebhookSecret } from "@/lib/stripe";
import { stripeAmountToColumns } from "@/lib/stripe-amount";
import { paidInvoicePeriod } from "@/lib/stripe-period";
import {
  paidInvoicePriceIds,
  planSlugForStripePrice,
  type StripeInvoiceLinePriceSource,
} from "@/lib/stripe-plan-price";
import {
  confirmSubscriptionCheckout,
  type SubscriptionCheckoutSession,
} from "@/lib/subscription-confirmation";
import { STRIPE_LOCKED_READ_OPTIONS, type SubscriptionTx } from "@/lib/subscription-locks";
import {
  paidPeriodCappedAtEnd,
  paidPeriodEndSql,
  paidPeriodStartSql,
  refundedPeriodEndSql,
} from "@/lib/subscription-paid-period";
import { notifyOwnerOfFailedPayment } from "@/lib/subscription-payment-failed";
import { hasRealStripeSubscription, pastDueGraceEndsAt } from "@/lib/subscription-predicates";
import {
  FINAL_LOCAL_STATUS,
  isStripeSubscriptionEnded,
  subscriptionStateFromStripe,
  withLockedStripeSubscriptionRow,
} from "@/lib/subscription-sync";

/**
 * Raw invoice data from Stripe webhook events.
 * We use a raw interface because Stripe SDK v20 changed the Invoice type
 * significantly (subscription/payment_intent moved to nested structures).
 * Webhook payloads may use older API versions, so we handle both formats.
 */
interface RawInvoiceData {
  id: string;
  amount_paid: number;
  amount_remaining?: number;
  currency?: string;
  billing_reason: string | null;
  /** Strona faktury Stripe (opłacenie inną kartą) — tylko do e-maila o nieudanej płatności, nigdy do logu. */
  hosted_invoice_url?: string | null;
  // Stripe v1 API: top-level subscription field
  subscription?: string | { id: string };
  payment_intent?: string | { id: string };
  // Stripe v2 API: nested parent structure
  parent?: {
    subscription_details?: {
      subscription?: string | { id: string };
    };
  };
  // Invoice lines (the paid period and its price are read from them); `has_more` = list truncated in the event
  lines?: (NonNullable<StripeInvoiceLinePriceSource["lines"]> & { has_more?: boolean }) | null;
}

/**
 * Raw Checkout Session data from Stripe webhook events
 * (checkout.session.completed / checkout.session.expired).
 * Deposit sessions are identified by metadata.kind === "deposit"
 * (set in /api/deposits/create-session).
 */
interface RawCheckoutSessionData {
  id: string;
  payment_intent?: string | { id: string } | null;
  /** "paid" | "unpaid" | "no_payment_required" — async methods (P24) send
   * `completed` with "unpaid" first. */
  payment_status?: string;
  metadata?: Record<string, string> | null;
  /** "payment" (zadatek) | "subscription" (plan salonu). */
  mode?: string | null;
  subscription?: string | { id: string } | null;
  customer?: string | { id: string } | null;
}

/**
 * Raw subscription data from Stripe webhook events. Only the id is used: the
 * state is read fresh from Stripe under the lock (subscription-sync.ts).
 */
interface RawSubscriptionData {
  id: string;
}

/**
 * Raw charge data from `charge.refunded`. `invoice` exists only in payloads of
 * endpoints on API versions before 2025-03-31.basil; on newer versions (the
 * library's 2026-01-28.clover included) the invoice is found through
 * `invoicePayments.list` by `payment_intent`.
 */
interface RawChargeData {
  id: string;
  amount: number;
  amount_refunded: number;
  refunded?: boolean;
  payment_intent?: string | { id: string } | null;
  invoice?: string | { id: string } | null;
}

/** Znacznik anulowania po pełnym zwrocie (cancellation_details.comment w Stripe). */
const FULL_REFUND_CANCEL_COMMENT = "full_refund";

/**
 * Extract subscription ID from an invoice, handling both old and new Stripe API formats.
 */
function getSubscriptionIdFromInvoice(invoice: RawInvoiceData): string | null {
  // Try direct subscription field (older Stripe API versions)
  if (invoice.subscription) {
    return typeof invoice.subscription === "string"
      ? invoice.subscription
      : invoice.subscription.id;
  }
  // Try nested parent structure (Stripe v2/SDK v20+)
  const subDetails = invoice.parent?.subscription_details;
  if (subDetails?.subscription) {
    return typeof subDetails.subscription === "string"
      ? subDetails.subscription
      : subDetails.subscription.id;
  }
  return null;
}

/**
 * Extract payment intent ID from an invoice.
 */
function getPaymentIntentIdFromInvoice(invoice: RawInvoiceData, fallback: string): string {
  if (invoice.payment_intent) {
    return typeof invoice.payment_intent === "string"
      ? invoice.payment_intent
      : invoice.payment_intent.id;
  }
  return fallback;
}

/**
 * POST /api/stripe/webhook
 *
 * Stripe webhook endpoint that handles subscription lifecycle events:
 * - invoice.paid: renewal payment recorded when the invoice amount and currency can be converted (otherwise an error is logged), status synced from Stripe, paid period and plan (price of the paid line) from the invoice lines
 * - invoice.payment_failed: failed payment recorded when the invoice amount and currency can be converted (otherwise an error is logged), state synced from Stripe; past_due + newly recorded attempt → e-mail to the salon owner (one per invoice on the older API version that sends invoice.payment_intent, one per retry attempt on the newer one; a send failure is logged, still 200)
 * - customer.subscription.updated / deleted: state synced from Stripe (never the plan)
 *   (the event is only a signal — see src/lib/subscription-sync.ts)
 * - charge.refunded: a FULL refund of a subscription invoice payment (withdrawal,
 *   terms 14.3) cancels the Stripe subscription immediately (no proration, no
 *   invoice) and syncs the local state; a partial refund → warn only; a payment
 *   without a subscription invoice (deposit, voucher) → skipped
 *
 * And deposit (zadatek) Checkout events (metadata.kind === "deposit"):
 * - checkout.session.completed (payment_status "paid") /
 *   checkout.session.async_payment_succeeded: confirm deposit + appointment
 * - checkout.session.expired / checkout.session.async_payment_failed:
 *   mark the pending deposit payment as failed + cancel the appointment
 *
 * In production, Stripe sends these events automatically when:
 * 1. A recurring payment succeeds (renewal)
 * 2. A recurring payment fails
 * 3. A subscription is modified or canceled
 *
 * The webhook secret is used to verify the event signature.
 */
export async function POST(request: Request) {
  let received: { eventId: string; eventType: string } | undefined;
  try {
    const body = await request.text();
    const stripe = getStripe();

    let event: Stripe.Event;

    // Webhook signature verification is MANDATORY. There is no dev fallback —
    // an unsigned event could fake payments / activate plans (P0-C).
    const webhookSecret = getStripeWebhookSecret();
    if (!webhookSecret || !stripe) {
      logger.error("Stripe webhook rejected: secret or client not configured");
      return NextResponse.json(
        { error: "Webhook not configured" },
        { status: 503 }
      );
    }

    const signature = request.headers.get("stripe-signature");
    if (!signature) {
      return NextResponse.json(
        { error: "Missing stripe-signature header" },
        { status: 400 }
      );
    }

    try {
      event = stripe.webhooks.constructEvent(
        body,
        signature,
        webhookSecret
      );
    } catch (err) {
      logger.error("Stripe webhook signature verification failed", {
        error: err instanceof Error ? err.message : err,
      });
      return NextResponse.json(
        { error: "Webhook signature verification failed" },
        { status: 400 }
      );
    }

    received = { eventId: event.id, eventType: event.type };
    logger.info("Stripe webhook event received", { eventType: event.type, eventId: event.id });

    switch (event.type) {
      case "invoice.paid":
        await handleInvoicePaid(event, stripe);
        break;

      case "invoice.payment_failed":
        await handleInvoicePaymentFailed(event, stripe);
        break;

      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        await handleSubscriptionChanged(event, stripe);
        break;

      case "charge.refunded":
        await handleChargeRefunded(event, stripe);
        break;

      case "checkout.session.completed":
      // Delayed-notification methods (P24, sometimes BLIK) complete the
      // session first and report the payment result asynchronously.
      case "checkout.session.async_payment_succeeded":
        await handleCheckoutSessionCompleted(event, stripe);
        break;

      case "checkout.session.expired":
      case "checkout.session.async_payment_failed":
        await handleDepositSessionFailed(event);
        break;

      default:
        logger.debug("Unhandled Stripe webhook event type", { eventType: event.type });
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    // N1 (#62): ten catch obsługuje też zadatki (dane gości w
    // parametrach zapytań) — w logu tylko nazwa i kod błędu oraz id
    // zdarzenia (pełne zdarzenie jest w panelu Stripe), bez message/stack.
    logger.error("Stripe webhook processing failed", { ...toErrorIdentity(error), ...received });
    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 }
    );
  }
}

/** Brak wiersza pod blokadą: 2xx + warn z id zdarzenia (patrz withLockedStripeSubscriptionRow). */
function logNoLocalSubscription(event: Stripe.Event, stripeSubscriptionId: string) {
  logger.warn("No local subscription for Stripe ID under lock — event acknowledged", {
    eventId: event.id,
    eventType: event.type,
    stripeSubscriptionId,
  });
}

/**
 * Amount and currency of the payment record, taken from the invoice
 * (`minor` = amount in the smallest currency unit). When they cannot be
 * converted → null + error (no payment record; manual handling). A currency
 * other than PLN is recorded as is + warn.
 */
function invoicePaymentColumns(
  event: Stripe.Event,
  invoice: RawInvoiceData,
  sub: { id: string; salonId: string },
  minor: unknown
) {
  const columns = stripeAmountToColumns(minor, invoice.currency);
  if (!columns) {
    logger.error("Subscription payment NOT recorded — invoice amount or currency unreadable, manual handling", {
      eventId: event.id,
      invoiceId: invoice.id,
      salonId: sub.salonId,
      subscriptionId: sub.id,
    });
    return null;
  }
  if (columns.currency !== "PLN") {
    logger.warn("Subscription payment recorded in a currency other than PLN", {
      eventId: event.id,
      invoiceId: invoice.id,
      currency: columns.currency,
    });
  }
  return columns;
}

/**
 * Plan of a paid Stripe invoice: from the price of the line that pays the
 * period (STRIPE_PRICE_BASIC / STRIPE_PRICE_PRO), looked up in
 * subscription_plans. Support changes the price in Stripe without proration,
 * so the new plan starts with the next paid invoice — this is where our row
 * follows it. null = keep the stored plan: no price on the period lines
 * (warn), a price that is not one plan's price or a plan missing in the
 * catalogue (error, ids only, manual handling).
 */
async function planIdFromPaidInvoice(
  tx: SubscriptionTx,
  invoice: RawInvoiceData,
  context: { eventId: string; invoiceId: string; subscriptionId: string; salonId: string }
): Promise<string | null> {
  const priceIds = paidInvoicePriceIds(invoice);
  if (priceIds.length === 0) {
    logger.warn("Paid invoice without a price on its period lines — plan unchanged", context);
    return null;
  }
  const slugs = new Set(priceIds.map((id) => planSlugForStripePrice(id)));
  const [slug] = [...slugs];
  if (slugs.size !== 1 || !slug) {
    logger.error("Paid invoice price is not the price of one plan — plan unchanged, manual handling", context);
    return null;
  }
  const [plan] = await tx
    .select({ id: subscriptionPlans.id })
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.slug, slug))
    .limit(1);
  if (!plan) {
    logger.error("Plan of the paid invoice price missing in subscription_plans — plan unchanged, manual handling", context);
    return null;
  }
  return plan.id;
}

/**
 * Handle invoice.paid — renewal. The status does not come from the event (T3): under the
 * stripe_sub lock the CURRENT status is read from Stripe, never a hard-coded
 * "active" (a late invoice.paid after deleted must not revive a canceled
 * subscription). The period comes from the lines of the PAID invoice (not
 * from the current Stripe period, not from `invoice.period_*`) and never moves
 * back; a canceled final row is only extended to the end of the paid period.
 * Lines without a full period → stored period unchanged + warn; a truncated
 * line list (`has_more`) → warn and the plan stays unchanged. The payment is recorded (idempotent) with the
 * invoice `amount_paid` and `currency`; when they cannot be converted, the row is
 * still written as above, no payment is recorded and an error is logged.
 * On a live row paid in Stripe the plan follows the price of the paid line
 * (`planIdFromPaidInvoice`) only when the invoice has a period ending no earlier
 * than the stored one (an older invoice keeps the plan, info log with ids); a
 * scheduled change is never applied there.
 */
async function handleInvoicePaid(event: Stripe.Event, stripe: Stripe) {
  const invoice = event.data.object as unknown as RawInvoiceData;
  const stripeSubscriptionId = getSubscriptionIdFromInvoice(invoice);

  if (!stripeSubscriptionId) {
    logger.debug("invoice.paid without subscription ID, skipping");
    return;
  }

  // Skip the first invoice (initial subscription creation is handled by checkout/confirm)
  if (invoice.billing_reason === "subscription_create") {
    logger.debug("Skipping subscription_create invoice (handled by checkout)");
    return;
  }

  const paymentIntentId = getPaymentIntentIdFromInvoice(invoice, `stripe_pi_${event.id}`);
  const paidPeriod = paidInvoicePeriod(invoice);
  const linesHasMore = invoice.lines?.has_more === true;

  const result = await withLockedStripeSubscriptionRow(stripe, stripeSubscriptionId, async (tx, sub, stripeSub) => {
    const state = subscriptionStateFromStripe(sub, stripeSub);
    const logContext = { eventId: event.id, subscriptionId: sub.id, linesHasMore };
    if (!paidPeriod) {
      logger.warn("Paid invoice without a billing period on its lines — keeping stored period", logContext);
    } else if (linesHasMore) {
      logger.warn("Paid invoice line list incomplete in the event — period taken from the lines present", logContext);
    }

    // A subscription paid in Stripe changes plan only through support (Stripe and
    // our row together). A scheduled change left on such a row (set before the
    // purchase) would switch the plan only here while Stripe keeps charging the
    // purchased price — so it is never applied: error for manual handling, both
    // fields cleared, planId unchanged.
    const dropScheduled =
      hasRealStripeSubscription(sub.stripeSubscriptionId) && (!!sub.scheduledPlanId || !!sub.scheduledChangeAt);
    if (dropScheduled) {
      logger.error("Scheduled plan change on a Stripe-paid subscription NOT applied — cleared, manual handling", {
        eventId: event.id,
        subscriptionId: sub.id,
        salonId: sub.salonId,
      });
    }
    const clearScheduled = { scheduledPlanId: null, scheduledChangeAt: null };

    let newPlanId = sub.planId;
    // Only an invoice paying the stored period or a later one sets the plan: a late
    // or retried invoice for an earlier period (old price) must not move the plan
    // back. The row is read under the lock, so the comparison in JS is safe; an
    // equal end is the same invoice again and gives the same plan.
    const invoiceIsCurrent =
      !!paidPeriod && (!sub.currentPeriodEnd || paidPeriod.end.getTime() >= new Date(sub.currentPeriodEnd).getTime());
    if (state && hasRealStripeSubscription(sub.stripeSubscriptionId) && !invoiceIsCurrent) {
      if (paidPeriod) {
        logger.info("Paid invoice for an earlier period — plan unchanged", {
          eventId: event.id,
          invoiceId: invoice.id,
          subscriptionId: sub.id,
        });
      }
    } else if (state && hasRealStripeSubscription(sub.stripeSubscriptionId) && linesHasMore) {
      // The line list is truncated in the event: the price of the period line may be missing — plan unchanged.
      logger.warn("Paid invoice line list incomplete in the event — plan unchanged", {
        eventId: event.id,
        invoiceId: invoice.id,
        subscriptionId: sub.id,
      });
    } else if (state && hasRealStripeSubscription(sub.stripeSubscriptionId)) {
      // Plan from the price Stripe has just charged (the only source of the plan of a paid subscription).
      const paidPlanId = await planIdFromPaidInvoice(tx, invoice, {
        eventId: event.id,
        invoiceId: invoice.id,
        subscriptionId: sub.id,
        salonId: sub.salonId,
      });
      if (paidPlanId && paidPlanId !== sub.planId) {
        newPlanId = paidPlanId;
        logger.info("Plan changed to the plan of the paid invoice price", { eventId: event.id, subscriptionId: sub.id });
      }
    } else if (!dropScheduled && state && sub.scheduledPlanId && sub.scheduledChangeAt && new Date(sub.scheduledChangeAt) <= new Date()) {
      // Scheduled plan change (downgrade) — only on a live subscription without Stripe billing.
      newPlanId = sub.scheduledPlanId;
      logger.info("Applying scheduled plan change", { subscriptionId: sub.id });
    }

    const paid = invoicePaymentColumns(event, invoice, sub, invoice.amount_paid);

    if (state) {
      // Status from Stripe; the period comes only from the lines of the paid invoice.
      const { status, canceledAt, trialEndsAt } = state;
      await tx
        .update(salonSubscriptions)
        .set({
          status,
          canceledAt,
          ...(trialEndsAt !== undefined ? { trialEndsAt } : {}),
          ...(paidPeriod
            ? { currentPeriodStart: paidPeriodStartSql(paidPeriod), currentPeriodEnd: paidPeriodEndSql(paidPeriod) }
            : {}),
          planId: newPlanId,
          ...(dropScheduled || newPlanId !== sub.planId ? clearScheduled : {}),
        })
        .where(eq(salonSubscriptions.id, sub.id));
    } else if (paidPeriod || dropScheduled) {
      // Final row (canceled, confirmed by Stripe): only the paid period, no revival.
      // A subscription ended in Stripe by the full-refund cancel (marker in
      // cancellation_details, set by cancelRefundedPlanSubscription) gives no period
      // past its ended_at: a late or retried invoice.paid of the refunded renewal must
      // not undo the cut (canceled_at is not used — with cancel_at_period_end it is the
      // resignation date). Ended without the marker (end of dunning, cancel in the
      // Stripe dashboard) → the full paid period, as before: the salon paid for it.
      const ended = isStripeSubscriptionEnded(stripeSub.status);
      const refundCancel = ended && stripeSub.cancellation_details?.comment === FULL_REFUND_CANCEL_COMMENT;
      const finalPeriod = paidPeriod ? paidPeriodCappedAtEnd(paidPeriod, refundCancel, stripeSub.ended_at) : null;
      if (
        paidPeriod &&
        ended &&
        !refundCancel &&
        typeof stripeSub.ended_at === "number" &&
        stripeSub.ended_at * 1000 < paidPeriod.end.getTime()
      ) {
        // Cancel in the dashboard and a refund there afterwards leave no marker, so the
        // period comes back — logged for a manual check (refund or not).
        logger.warn("PAID_PERIOD_AFTER_ENDED_NO_REFUND_MARK: paid invoice period after Stripe ended_at, no full-refund mark — full period kept, check for a refund", {
          eventId: event.id,
          invoiceId: invoice.id,
          stripeSubscriptionId,
          subscriptionId: sub.id,
          salonId: sub.salonId,
          invoicePeriodStart: paidPeriod.start.toISOString(),
          invoicePeriodEnd: paidPeriod.end.toISOString(),
          endedAt: new Date(stripeSub.ended_at * 1000).toISOString(),
        });
      }
      if (paidPeriod && finalPeriod && finalPeriod.end.getTime() < paidPeriod.end.getTime()) {
        logger.warn("PAID_PERIOD_CAPPED_AT_ENDED: paid invoice period cut to Stripe ended_at after the full-refund cancel", {
          eventId: event.id,
          invoiceId: invoice.id,
          stripeSubscriptionId,
          subscriptionId: sub.id,
          salonId: sub.salonId,
          invoicePeriodStart: paidPeriod.start.toISOString(),
          invoicePeriodEnd: paidPeriod.end.toISOString(),
          cappedPeriodEnd: finalPeriod.end.toISOString(),
        });
      }
      await tx
        .update(salonSubscriptions)
        .set({
          ...(finalPeriod
            ? { currentPeriodStart: paidPeriodStartSql(finalPeriod), currentPeriodEnd: paidPeriodEndSql(finalPeriod) }
            : {}),
          ...(dropScheduled ? clearScheduled : {}),
        })
        .where(eq(salonSubscriptions.id, sub.id));
    }

    // Stripe retry tego samego eventu nie może zdublować historii płatności.
    // Starsza wersja API: kolejne próby tej samej faktury mają ten sam PaymentIntent,
    // więc wcześniejsze invoice.payment_failed mogło już zapisać wiersz „failed” z tym
    // kluczem — udana płatność zmienia go na „succeeded” (kwota i data z tej płatności).
    // Tylko failed → succeeded: istniejący „succeeded” zostaje (ponowione invoice.paid
    // nie zmienia daty zapłaty), a spóźnione payment_failed (ON CONFLICT DO NOTHING)
    // nigdy nie cofa succeeded.
    if (paid) {
      const paidAt = new Date();
      await tx
        .insert(subscriptionPayments)
        .values({
          subscriptionId: sub.id,
          salonId: sub.salonId,
          amount: paid.amount,
          currency: paid.currency,
          stripePaymentIntentId: paymentIntentId,
          status: "succeeded",
          paidAt,
        })
        .onConflictDoUpdate({
          target: subscriptionPayments.stripePaymentIntentId,
          set: { status: "succeeded", amount: paid.amount, currency: paid.currency, paidAt },
          setWhere: eq(subscriptionPayments.status, "failed"),
        });
    }

    return { subscriptionId: sub.id, status: state?.status ?? sub.status, final: !state };
  });

  if (!result.found) {
    logNoLocalSubscription(event, stripeSubscriptionId);
    return;
  }
  logger.info("Subscription invoice paid", { eventId: event.id, ...result.value });
}

/**
 * Handle invoice.payment_failed — record the failed attempt; the status comes
 * from Stripe (a late payment_failed after a later invoice.paid must not
 * give a false past_due). The record carries the invoice `amount_remaining`
 * and `currency`; when they cannot be converted, the state is still written,
 * no payment is recorded and an error is logged.
 *
 * E-mail do właściciela (po zatwierdzeniu transakcji, poza blokadą): tylko gdy
 * stan ze Stripe to past_due i ta próba została właśnie zapisana (`returning`
 * po `ON CONFLICT DO NOTHING`). Ponowienie tego samego zdarzenia trafia
 * w konflikt i nie wysyła drugi raz; próba bez zapisu (nieczytelna kwota)
 * nie ma klucza idempotencji, więc e-mail nie idzie (log). Błąd wysyłki nie
 * zmienia odpowiedzi (200) — powtórka zdarzenia nie wyśle już e-maila.
 *
 * Liczba e-maili zależy od wersji API endpointu: starsza (faktura ma
 * `payment_intent`) — ponowne próby tej samej faktury mają ten sam PI, więc
 * jeden e-mail na fakturę; nowsza (bez pola, klucz z `event.id`) — e-mail przy
 * każdej próbie.
 */
async function handleInvoicePaymentFailed(event: Stripe.Event, stripe: Stripe) {
  const invoice = event.data.object as unknown as RawInvoiceData;
  const stripeSubscriptionId = getSubscriptionIdFromInvoice(invoice);

  if (!stripeSubscriptionId) return;

  const paymentIntentId = getPaymentIntentIdFromInvoice(invoice, `stripe_pi_failed_${event.id}`);

  const result = await withLockedStripeSubscriptionRow(stripe, stripeSubscriptionId, async (tx, sub, stripeSub) => {
    const state = subscriptionStateFromStripe(sub, stripeSub);
    const unpaid = invoicePaymentColumns(event, invoice, sub, invoice.amount_remaining);

    if (state) {
      await tx.update(salonSubscriptions).set(state).where(eq(salonSubscriptions.id, sub.id));
    }

    let attempt: "new" | "duplicate" | "unrecorded" = "unrecorded";
    if (unpaid) {
      const inserted = await tx
        .insert(subscriptionPayments)
        .values({
          subscriptionId: sub.id,
          salonId: sub.salonId,
          amount: unpaid.amount,
          currency: unpaid.currency,
          stripePaymentIntentId: paymentIntentId,
          status: "failed",
          paidAt: null,
        })
        .onConflictDoNothing({ target: subscriptionPayments.stripePaymentIntentId })
        .returning({ id: subscriptionPayments.id });
      attempt = inserted.length > 0 ? "new" : "duplicate";
    }

    return {
      log: { subscriptionId: sub.id, status: state?.status ?? sub.status, final: !state },
      salonId: sub.salonId,
      currentPeriodEnd: sub.currentPeriodEnd,
      attempt,
    };
  });

  if (!result.found) {
    logNoLocalSubscription(event, stripeSubscriptionId);
    return;
  }
  const { log, salonId, currentPeriodEnd, attempt } = result.value;
  logger.warn("Subscription payment failed", { eventId: event.id, ...log });

  if (log.status !== "past_due") return;
  if (attempt !== "new") {
    logger.info("Payment failed e-mail not sent for this event", {
      eventId: event.id,
      subscriptionId: log.subscriptionId,
      reason: attempt === "duplicate" ? "attempt_already_notified" : "attempt_not_recorded",
    });
    return;
  }
  await notifyOwnerOfFailedPayment({
    eventId: event.id,
    salonId,
    subscriptionId: log.subscriptionId,
    graceEndsAt: currentPeriodEnd ? pastDueGraceEndsAt(new Date(currentPeriodEnd)) : null,
    payUrl: typeof invoice.hosted_invoice_url === "string" ? invoice.hosted_invoice_url : null,
  });
}

/**
 * customer.subscription.updated / customer.subscription.deleted — sync the
 * CURRENT Stripe state (not the event payload) under the stripe_sub lock.
 */
async function handleSubscriptionChanged(event: Stripe.Event, stripe: Stripe) {
  await syncSubscriptionFromStripe(event, stripe, (event.data.object as unknown as RawSubscriptionData).id);
}

/** Bieżący stan subskrypcji ze Stripe → wiersz salonu, pod blokadą stripe_sub (bez planu). */
async function syncSubscriptionFromStripe(event: Stripe.Event, stripe: Stripe, stripeSubscriptionId: string) {
  const result = await withLockedStripeSubscriptionRow(stripe, stripeSubscriptionId, async (tx, sub, stripeSub) => {
    const state = subscriptionStateFromStripe(sub, stripeSub);
    if (state) {
      await tx.update(salonSubscriptions).set(state).where(eq(salonSubscriptions.id, sub.id));
    }
    return { subscriptionId: sub.id, status: state?.status ?? sub.status, final: !state };
  });

  if (!result.found) {
    logNoLocalSubscription(event, stripeSubscriptionId);
    return;
  }
  logger.info("Subscription synced from Stripe", {
    eventId: event.id,
    eventType: event.type,
    ...result.value,
  });
}

function stripeObjectId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

function isResourceMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "resource_missing";
}

/**
 * Invoice paid by the refunded charge, or null (deposit / voucher payments have
 * no invoice). Older payloads carry `charge.invoice`; on the library's API
 * version the charge has no invoice field, so the invoice payment is looked up
 * by the charge's PaymentIntent (one PaymentIntent pays at most one invoice).
 */
async function invoiceIdForCharge(stripe: Stripe, charge: RawChargeData): Promise<string | null> {
  const legacyInvoiceId = stripeObjectId(charge.invoice);
  if (legacyInvoiceId) return legacyInvoiceId;
  const paymentIntentId = stripeObjectId(charge.payment_intent);
  if (!paymentIntentId) return null;
  const invoicePayments = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntentId },
    limit: 1,
  });
  const [invoicePayment] = invoicePayments.data;
  if (!invoicePayment) return null;
  return stripeObjectId(invoicePayment.invoice as string | { id: string });
}

/**
 * Handle charge.refunded — terms 14.3: withdrawal within 14 days = full refund
 * and the contract ends immediately. Support refunds the plan payment in the
 * Stripe dashboard; a FULL refund of a subscription invoice payment cancels the
 * subscription right away (`invoice_now: false`, `prorate: false`: no extra
 * invoice, credit or refund), then the local row ends access at once under the
 * stripe_sub lock (`endAccessAfterFullRefund`; the later
 * customer.subscription.deleted finds it final and keeps it).
 *
 * - partial refund (e.g. 6.5/16.4 refund for the unused part) → warn, no cancel;
 * - payment without a subscription invoice (deposit, voucher) → skipped;
 * - subscription already ended (duplicate purchase canceled at checkout,
 *   repeated event) or missing in Stripe → 200 without a second cancel;
 * - Stripe error on cancel while the subscription is still live → thrown
 *   → 500 → Stripe retries the event (same as the duplicate-purchase cancel).
 * Logs carry ids and amounts in minor units only.
 */
async function handleChargeRefunded(event: Stripe.Event, stripe: Stripe) {
  const charge = event.data.object as unknown as RawChargeData;
  const ids = { eventId: event.id, chargeId: charge.id };

  const invoiceId = await invoiceIdForCharge(stripe, charge);
  if (!invoiceId) {
    logger.debug("charge.refunded without an invoice (not a plan payment), skipping", ids);
    return;
  }
  const invoice = (await stripe.invoices.retrieve(invoiceId)) as unknown as RawInvoiceData;
  const stripeSubscriptionId = getSubscriptionIdFromInvoice(invoice);
  if (!stripeSubscriptionId) {
    logger.debug("charge.refunded for an invoice without subscription, skipping", { ...ids, invoiceId });
    return;
  }
  const planIds = { ...ids, invoiceId, stripeSubscriptionId };

  const fullRefund = charge.refunded === true || (charge.amount > 0 && charge.amount_refunded >= charge.amount);
  if (!fullRefund) {
    logger.warn("PLAN_PAYMENT_PARTIAL_REFUND: plan payment partially refunded — subscription NOT canceled", {
      ...planIds,
      amount: charge.amount,
      amountRefunded: charge.amount_refunded,
    });
    return;
  }

  const outcome = await cancelRefundedPlanSubscription(stripe, planIds);
  if (outcome === "missing") return;
  await endAccessAfterFullRefund(event, stripe, planIds);
}

/**
 * Pełny zwrot = koniec umowy od razu (regulamin 14.3), więc salon nie zachowuje
 * opłaconego okresu: pod blokadą stripe_sub, gdy Stripe potwierdza subskrypcję
 * jako zakończoną, wiersz dostaje `canceled` i `currentPeriodEnd =
 * least(currentPeriodEnd, teraz)` (`refundedPeriodEndSql`, NULL → teraz).
 * `resolveSalonAccess` daje wtedy tylko odczyt, a `purchaseBlock` nie blokuje nowego zakupu. Wartość
 * liczy SQL przy zapisie; porównanie w JS decyduje tylko, czy zapis jest
 * potrzebny (wiersz czytany pod blokadą stripe_sub, pod którą `invoice.paid`
 * zapisuje okres).
 *
 * Tylko ta ścieżka skraca okres: `customer.subscription.deleted` (anulowanie
 * bez zwrotu) dalej honoruje opłacony okres. Działa też dla wiersza już
 * `canceled` z `cancel_at_period_end`, dla którego `subscriptionStateFromStripe`
 * zwraca `null`. Ponowione zdarzenie: okres już ≤ teraz, status canceled → bez zapisu.
 * Stripe pod blokadą nie pokazuje końca subskrypcji → wyjątek → 500 → ponowienie.
 */
async function endAccessAfterFullRefund(event: Stripe.Event, stripe: Stripe, planIds: RefundCancelIds) {
  const { stripeSubscriptionId } = planIds;
  const result = await withLockedStripeSubscriptionRow(stripe, stripeSubscriptionId, async (tx, sub, stripeSub) => {
    if (!isStripeSubscriptionEnded(stripeSub.status)) {
      logger.error("PLAN_REFUND_NOT_ENDED_UNDER_LOCK: refunded plan subscription not ended in Stripe — access kept, Stripe will retry the event", {
        ...planIds,
        subscriptionId: sub.id,
        stripeStatus: stripeSub.status ?? null,
      });
      throw new Error("Refunded plan subscription not ended in Stripe");
    }
    const now = new Date();
    const storedEnd = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd) : null;
    // Wiersz czytany pod blokadą: zapis potrzebny, gdy status nie jest jeszcze końcowy albo okres trwa (lub go brak).
    const periodCut = !storedEnd || storedEnd.getTime() > now.getTime();
    const state = subscriptionStateFromStripe(sub, stripeSub);
    if (!state && !periodCut) {
      return { subscriptionId: sub.id, salonId: sub.salonId, written: false };
    }
    await tx
      .update(salonSubscriptions)
      .set({
        status: FINAL_LOCAL_STATUS,
        canceledAt: state?.canceledAt ?? sub.canceledAt ?? now,
        currentPeriodEnd: refundedPeriodEndSql(now),
      })
      .where(eq(salonSubscriptions.id, sub.id));
    return { subscriptionId: sub.id, salonId: sub.salonId, written: true };
  });

  if (!result.found) {
    logNoLocalSubscription(event, stripeSubscriptionId);
    return;
  }
  if (!result.value.written) {
    logger.info("Plan payment fully refunded, salon access already ended", { ...planIds, ...result.value });
    return;
  }
  logger.warn("PLAN_REFUND_ACCESS_ENDED: plan payment fully refunded — salon access ended now", {
    ...planIds,
    ...result.value,
  });
}

type RefundCancelIds = { eventId: string; chargeId: string; invoiceId: string; stripeSubscriptionId: string };

/** Stan subskrypcji w Stripe: `ended`, `live` albo `missing` (resource_missing). */
async function refundedSubscriptionState(stripe: Stripe, stripeSubscriptionId: string) {
  try {
    const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId);
    return isStripeSubscriptionEnded(sub.status) ? "ended" : "live";
  } catch (error) {
    if (isResourceMissing(error)) return "missing";
    throw error;
  }
}

async function cancelRefundedPlanSubscription(
  stripe: Stripe,
  planIds: RefundCancelIds
): Promise<"canceled" | "ended" | "missing"> {
  const { stripeSubscriptionId } = planIds;
  const before = await refundedSubscriptionState(stripe, stripeSubscriptionId);
  if (before === "missing") {
    logger.warn("PLAN_REFUND_SUBSCRIPTION_MISSING: refunded plan subscription not found in Stripe — nothing to cancel", planIds);
    return "missing";
  }
  if (before === "ended") {
    logger.info("Plan payment fully refunded, subscription already ended in Stripe", planIds);
    return "ended";
  }

  try {
    await stripe.subscriptions.cancel(stripeSubscriptionId, {
      invoice_now: false,
      prorate: false,
      cancellation_details: { comment: FULL_REFUND_CANCEL_COMMENT },
    });
  } catch (error) {
    // Równoległa dostawa tego samego zdarzenia albo anulowanie w panelu w tej chwili.
    const after = await refundedSubscriptionState(stripe, stripeSubscriptionId).catch(() => "live" as const);
    if (after !== "live") {
      logger.info("Plan payment fully refunded, subscription ended concurrently", planIds);
      return after === "missing" ? "missing" : "ended";
    }
    logger.error("PLAN_REFUND_CANCEL_FAILED: Stripe cancel after full refund failed — Stripe will retry the event", {
      ...planIds,
      ...toErrorIdentity(error),
    });
    throw error;
  }

  logger.warn("PLAN_REFUND_SUBSCRIPTION_CANCELED: plan payment fully refunded — subscription canceled immediately in Stripe", planIds);
  return "canceled";
}

/**
 * Handle checkout.session.completed / checkout.session.async_payment_succeeded
 * for deposit payments.
 *
 * This is the PRODUCTION source of truth for deposit confirmation (the
 * signature was already verified above). Confirms the deposit payment and
 * appointment via the shared confirmDepositPayment() (transactional update +
 * SMS notification), storing the real payment_intent id so refund.ts can
 * issue automatic refunds later.
 *
 * Delayed-notification methods (P24, sometimes BLIK): the `completed` event
 * can arrive with payment_status "unpaid" — in that case we do NOT confirm
 * and wait for `async_payment_succeeded` (or `async_payment_failed`).
 */
async function handleCheckoutSessionCompleted(event: Stripe.Event, stripe: Stripe) {
  const checkoutSession = event.data.object as unknown as RawCheckoutSessionData;

  if (checkoutSession.metadata?.kind !== "deposit" && checkoutSession.mode === "subscription") {
    await handleSubscriptionCheckoutCompleted(event, stripe, checkoutSession);
    return;
  }

  if (checkoutSession.metadata?.kind !== "deposit") {
    logger.debug("Checkout session event without deposit metadata, skipping", {
      eventType: event.type,
      sessionId: checkoutSession.id,
    });
    return;
  }

  const depositPaymentId = checkoutSession.metadata.depositPaymentId;
  if (!depositPaymentId) {
    logger.error("Deposit checkout session event without depositPaymentId", {
      eventType: event.type,
      sessionId: checkoutSession.id,
    });
    return;
  }

  if (checkoutSession.payment_status !== "paid") {
    logger.info(
      "Deposit checkout session completed but not paid yet (async payment) — waiting",
      {
        eventType: event.type,
        sessionId: checkoutSession.id,
        depositPaymentId,
        paymentStatus: checkoutSession.payment_status,
      }
    );
    return;
  }

  // Persist the payment_intent id only when it is a real pi_ id — otherwise
  // keep the existing stored reference (the cs_ session id from
  // create-session) instead of corrupting it.
  const rawPaymentIntent =
    typeof checkoutSession.payment_intent === "string"
      ? checkoutSession.payment_intent
      : checkoutSession.payment_intent?.id;
  const paymentIntentId =
    rawPaymentIntent && rawPaymentIntent.startsWith("pi_")
      ? rawPaymentIntent
      : undefined;

  const result = await confirmDepositPayment(
    depositPaymentId,
    {
      ...(paymentIntentId ? { paymentIntentId } : {}),
      // "paid" (sprawdzone wyżej) pozwala zapisać wpłatę płatności `failed` (#70).
      stripePaymentStatus: checkoutSession.payment_status,
    }
  );

  if (!result.success) {
    // not_found: broken reference; not_pending: payment already refunded
    // (terminal) — money taken again, manual handling. A late payment after
    // cancellation (pending/failed) is confirmed and refunded (#70).
    logger.error("Deposit confirmation via webhook failed — manual attention required", {
      depositPaymentId,
      sessionId: checkoutSession.id,
      error: result.error,
    });
    return;
  }

  logger.info("Deposit confirmed via Stripe webhook", {
    depositPaymentId,
    sessionId: checkoutSession.id,
    paymentIntentId,
    alreadyConfirmed: result.alreadyConfirmed,
    // #70: wpłata za wizytę już nieaktywną — zapisana i zwrócona (albo manual refund w logu error)
    inactiveAppointment: result.inactiveAppointment ?? null,
  });
}

/**
 * Subscription Checkout (mode "subscription") completed — the same
 * confirmSubscriptionCheckout() as /api/subscriptions/confirm (T3), so the
 * plan is granted even when the user never returns to the success page, and
 * whichever comes second gets alreadyConfirmed instead of a duplicate.
 *
 * Salon from the signed event's metadata (no user session here).
 * - unpaid (async method): wait for async_payment_succeeded,
 * - Stripe error / lock busy (502/503): throw → 500 → Stripe retries,
 * - SUBSCRIPTION_CONFLICT (409: the salon already has another paid Stripe
 *   subscription, e.g. Basic and Pro Checkouts both paid): the Stripe
 *   subscription of THIS session is canceled at once, so it does not charge
 *   every month; warn `DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCELED` (ids only) —
 *   a person refunds the full amount (docs/operations/fakturowanie-planow.md).
 *   The cancel carries `cancellation_details.comment = "duplicate_checkout"`.
 *   Cancel failed → error `DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCEL_FAILED` and
 *   throw → 500 → Stripe retries, unless Stripe already shows the
 *   subscription canceled with that marker (a concurrent delivery canceled
 *   it) → info `DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED`, 200,
 * - SUBSCRIPTION_NOT_ACTIVE for a subscription canceled with that marker (a
 *   retry after a successful cancel): info
 *   `DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED`, 200, not canceled
 *   twice and not logged as manual handling,
 * - other invalid data / conflict (400/404/409): logged for manual handling,
 *   200 (a retry would not change the outcome).
 */
async function handleSubscriptionCheckoutCompleted(
  event: Stripe.Event,
  stripe: Stripe,
  checkoutSession: RawCheckoutSessionData
) {
  if (checkoutSession.payment_status !== "paid") {
    logger.info("Subscription checkout completed but not paid yet — waiting", {
      eventType: event.type,
      sessionId: checkoutSession.id,
    });
    return;
  }

  const result = await confirmSubscriptionCheckout(
    stripe,
    checkoutSession as SubscriptionCheckoutSession
  );

  if (result.ok) {
    logger.info("Subscription checkout confirmed via webhook", {
      eventId: event.id,
      sessionId: checkoutSession.id,
      alreadyConfirmed: result.alreadyConfirmed,
      subscriptionId: result.subscription?.id,
    });
    return;
  }

  if (result.status === 502 || result.status === 503) {
    throw new Error(`Subscription checkout confirmation failed: ${result.code}`);
  }

  if (result.code === "SUBSCRIPTION_CONFLICT") {
    await cancelDuplicateCheckoutSubscription(event, stripe, checkoutSession);
    return;
  }

  // Powtórka zdarzenia po anulowaniu duplikatu: confirm widzi canceled (409
  // SUBSCRIPTION_NOT_ACTIVE). Znacznik w Stripe mówi, że to nasze anulowanie,
  // więc to nie jest przypadek do ręcznej obsługi.
  const stripeSubscriptionId = checkoutSessionSubscriptionId(checkoutSession);
  if (
    result.code === "SUBSCRIPTION_NOT_ACTIVE" &&
    stripeSubscriptionId &&
    (await isCanceledAsDuplicateCheckout(stripe, stripeSubscriptionId))
  ) {
    logDuplicateAlreadyCanceled(event, checkoutSession, stripeSubscriptionId);
    return;
  }

  logger.error("Subscription checkout NOT confirmed via webhook — manual handling", {
    eventId: event.id,
    sessionId: checkoutSession.id,
    code: result.code,
    status: result.status,
  });
}

/**
 * Znacznik anulowania zdublowanej subskrypcji w Stripe
 * (`cancellation_details.comment`). Służy jako klucz idempotencji: powtórka
 * zdarzenia albo równoległa dostawa rozpoznaje po nim, że subskrypcję anulowała
 * już ta ścieżka.
 */
const DUPLICATE_CHECKOUT_CANCEL_COMMENT = "duplicate_checkout";

function checkoutSessionSubscriptionId(checkoutSession: RawCheckoutSessionData): string | null {
  const subRef = checkoutSession.subscription;
  return typeof subRef === "string" ? subRef : (subRef?.id ?? null);
}

/**
 * Czy subskrypcja jest w Stripe anulowana jako duplikat zakupu (status
 * canceled i nasz znacznik). Błąd odczytu = nie wiadomo → false, a wołający
 * zostaje przy dotychczasowej ścieżce (error, ponowienie albo ręczna obsługa).
 */
async function isCanceledAsDuplicateCheckout(stripe: Stripe, stripeSubscriptionId: string): Promise<boolean> {
  try {
    const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId, {}, STRIPE_LOCKED_READ_OPTIONS);
    return sub.status === "canceled" && sub.cancellation_details?.comment === DUPLICATE_CHECKOUT_CANCEL_COMMENT;
  } catch {
    return false;
  }
}

function logDuplicateAlreadyCanceled(
  event: Stripe.Event,
  checkoutSession: RawCheckoutSessionData,
  stripeSubscriptionId: string
) {
  logger.info("DUPLICATE_SUBSCRIPTION_CHECKOUT_ALREADY_CANCELED: duplicate plan purchase already canceled in Stripe — already handled", {
    eventId: event.id,
    sessionId: checkoutSession.id,
    salonId: checkoutSession.metadata?.salonId ?? null,
    stripeSubscriptionId,
  });
}

/**
 * Second paid plan purchase rejected by confirm (SUBSCRIPTION_CONFLICT): cancel
 * the Stripe subscription created by this Checkout Session right away. Only
 * this session's subscription — confirm returns the conflict only when the
 * salon's paid row points to a DIFFERENT Stripe subscription, and no local row
 * was written. Logs carry ids only (no e-mail, no names).
 */
async function cancelDuplicateCheckoutSubscription(
  event: Stripe.Event,
  stripe: Stripe,
  checkoutSession: RawCheckoutSessionData
) {
  const ids = {
    eventId: event.id,
    sessionId: checkoutSession.id,
    salonId: checkoutSession.metadata?.salonId ?? null,
  };
  const stripeSubscriptionId = checkoutSessionSubscriptionId(checkoutSession);
  if (!stripeSubscriptionId) {
    // confirm odrzuca sesję bez subskrypcji wcześniej (MISSING_SUBSCRIPTION); na wszelki wypadek ślad.
    logger.error("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCEL_FAILED: session without Stripe subscription — manual handling", ids);
    return;
  }

  let canceled: Stripe.Subscription;
  try {
    canceled = await stripe.subscriptions.cancel(stripeSubscriptionId, {
      cancellation_details: { comment: DUPLICATE_CHECKOUT_CANCEL_COMMENT },
    });
  } catch (error) {
    // Dwie równoległe dostawy: druga dostaje błąd, bo pierwsza już anulowała.
    if (await isCanceledAsDuplicateCheckout(stripe, stripeSubscriptionId)) {
      logDuplicateAlreadyCanceled(event, checkoutSession, stripeSubscriptionId);
      return;
    }
    logger.error("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCEL_FAILED: Stripe cancel failed — Stripe will retry the event", {
      ...ids,
      stripeSubscriptionId,
      ...toErrorIdentity(error),
    });
    throw error;
  }

  logger.warn("DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCELED: second paid plan purchase canceled in Stripe — refund the full amount, invoice and correction to zero", {
    ...ids,
    stripeSubscriptionId,
    stripeStatus: canceled.status,
  });
}

/**
 * Handle checkout.session.expired / checkout.session.async_payment_failed
 * for deposit payments.
 *
 * The customer did not pay — mark the still-pending payment as "failed"
 * (consistent with the depositPayments status set: pending/succeeded/
 * failed/refunded) and CANCEL the appointment so the slot is freed instead
 * of staying blocked by a dead "scheduled" booking.
 */
async function handleDepositSessionFailed(event: Stripe.Event) {
  const checkoutSession = event.data.object as unknown as RawCheckoutSessionData;

  if (checkoutSession.metadata?.kind !== "deposit") return;

  const depositPaymentId = checkoutSession.metadata.depositPaymentId;
  if (!depositPaymentId) return;

  // Only flip payments that are still pending — never downgrade a payment
  // that already succeeded (e.g. out-of-order webhook delivery).
  const cancelled = await db.transaction(async (tx) => {
    const [payment] = await tx
      .update(depositPayments)
      .set({ status: "failed" })
      .where(
        and(
          eq(depositPayments.id, depositPaymentId),
          eq(depositPayments.status, "pending")
        )
      )
      .returning();

    if (!payment) return false;

    await tx
      .update(appointments)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(
        and(
          eq(appointments.id, payment.appointmentId),
          eq(appointments.status, "scheduled")
        )
      );
    return true;
  });

  logger.info("Deposit checkout session failed/expired", {
    eventType: event.type,
    depositPaymentId,
    sessionId: checkoutSession.id,
    appointmentCancelled: cancelled,
  });
}
