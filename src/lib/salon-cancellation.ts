/**
 * Odwołanie wizyty przez SALON (`DELETE /api/appointments/[id]`) —
 * refund-fix (RF1, RF2) i #70 pkt 1.
 *
 * - RF1: zadatek zwracany w 100%, niezależnie od reguły 24 h. Reguła 24 h
 *   zostaje tylko dla anulowania przez klienta (`client/appointments/[id]/cancel`).
 * - #70 pkt 1: w tej samej transakcji co `cancelled` płatność `pending`
 *   dostaje `failed`; po commicie otwarta sesja Checkout jest wygaszana
 *   (`checkout.sessions.expire`). Gdy klient zdążył zapłacić, webhook zapisze
 *   wpłatę i zwróci ją automatycznie (`confirmDepositPayment`, #70 pkt 2).
 * - RF2: jedno powiadomienie klienta (odwołanie + ewentualny zwrot) wysyła
 *   `src/lib/appointment-cancellation-notification.ts` po zatwierdzeniu
 *   anulowania; treść SMS w `buildAppointmentCancelledSms` (`src/lib/sms.ts`).
 *
 * Kolejność blokad jak w `confirmDepositPayment`, cronie i webhooku
 * `expired`: najpierw płatność (UPDATE), potem wizyta (`FOR UPDATE`).
 * Decyzja o zwrocie zapada na stanie wizyty PO blokadzie — jeśli webhook
 * zdążył potwierdzić wpłatę, widzimy `depositPaid = true` i zwracamy.
 * Pod blokadą zapada też decyzja, czy wizyta należy do wołającego.
 */
import { and, eq } from "drizzle-orm";
import {
  AppointmentGoneError,
  callerAppointmentWhere,
  isForeignAppointment,
  type AppointmentCaller,
} from "@/lib/appointment-access";
import { AppointmentCompletedError, COMPLETED_STATUS } from "@/lib/appointment-completion";
import { logger } from "@/lib/logger";
import { NO_SHOW_STATUS } from "@/lib/no-show";
import { toErrorIdentity } from "@/lib/safe-error";
import { appointments, depositPayments } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";
import { getStripe } from "@/lib/stripe";
import { revokeVisitTokensInTx } from "@/lib/visit-link";

/** Wariant SMS i komunikatu (§6): zadatek online, wpłacony poza MyHelper, brak. */
export type CancellationDepositVariant = "online" | "manual" | "none";

type AppointmentRow = typeof appointments.$inferSelect;

/** Klient transakcyjny (`forSalon(salonId).raw`) — z kontekstem RLS salonu. */
type Tx = DbTx;

export type SalonCancelTxResult =
  | { alreadyCancelled: true }
  | {
      /** Wiersz zwrócony przez UPDATE: termin, pracownik, usługa i klient spod blokady. */
      cancelled: AppointmentRow;
      /** depositPaid ze stanu po blokadzie (przed anulowaniem). */
      depositPaid: boolean;
      /** Kwota zadatku ze stanu po blokadzie (przed anulowaniem). */
      depositAmount: string | null;
      variant: CancellationDepositVariant;
      /** Płatności, które przeszły z `pending` w `failed` (do wygaszenia sesji). */
      failedPayments: Array<{ id: string; stripePaymentIntentId: string | null }>;
    };

/**
 * Wizyta oznaczona „Nie przyszedł” (stan po blokadzie wiersza). Rzucany
 * w transakcji, żeby wycofać wszystkie jej zapisy; trasa mapuje go na 400.
 */
export class AppointmentMarkedNoShowError extends Error {
  constructor() {
    super("Appointment is marked as no-show");
    this.name = "AppointmentMarkedNoShowError";
  }
}

/**
 * Transakcja anulowania. `tx` to klient z kontekstem RLS salonu
 * (`forSalon(salonId).raw`), stąd jawne `eq(salonId)` w każdym warunku.
 *
 * Wynik `alreadyCancelled` NIE wycofuje transakcji: krok 1
 * (`pending → failed`) zostaje zatwierdzony. Świadomie — anulowana wizyta
 * nie powinna mieć płatności `pending`; jeśli klient mimo to zapłaci,
 * webhook zapisze wpłatę i ją zwróci (#70).
 *
 * Kolejność po blokadzie: najpierw brak wiersza i wizyta cudza dla
 * wołającego (`AppointmentGoneError`, 404), dopiero potem `cancelled`,
 * `no_show` i `completed` — odpowiedź nie zdradza statusu cudzej wizyty.
 * Wizyta przepisana na innego pracownika w trakcie czekania na blokadę jest
 * cudza. Brak wiersza i wizyta cudza rzucają, a nie zwracają wyniku, bo
 * wizyta zostaje i krok 1 też musi zostać wycofany. Wizyta `no_show` rzuca
 * `AppointmentMarkedNoShowError`, a `completed` — `AppointmentCompletedError`;
 * wszystkie trzy wycofują całą transakcję.
 */
export async function cancelAppointmentInTx(
  tx: Tx,
  salonId: string,
  appointmentId: string,
  caller: AppointmentCaller
): Promise<SalonCancelTxResult> {
  const failedPayments = await tx
    .update(depositPayments)
    .set({ status: "failed" })
    .where(
      and(
        eq(depositPayments.appointmentId, appointmentId),
        eq(depositPayments.salonId, salonId),
        eq(depositPayments.status, "pending")
      )
    )
    .returning({ id: depositPayments.id, stripePaymentIntentId: depositPayments.stripePaymentIntentId });

  const [current] = await tx
    .select()
    .from(appointments)
    .where(and(eq(appointments.id, appointmentId), eq(appointments.salonId, salonId)))
    .for("update");
  if (!current || isForeignAppointment(caller, current.employeeId)) throw new AppointmentGoneError();
  if (current.status === "cancelled") return { alreadyCancelled: true };
  // Trasa DELETE sprawdza `no_show` już na odczycie przed transakcją, ale
  // oznaczenie mogło wejść między tym odczytem a blokadą. Anulowanie
  // nadpisałoby nieobecność, więc decyzja zapada ponownie na stanie po blokadzie.
  // Błąd, a nie wynik: wizyta zostaje, więc krok 1 (`pending → failed`) też
  // musi zostać wycofany.
  if (current.status === NO_SHOW_STATUS) throw new AppointmentMarkedNoShowError();
  // Wizyta zakończona ma ostateczny wynik: anulowanie zwróciłoby zadatek za
  // wykonaną usługę i zatarło płatność. Błąd, nie wynik — krok 1 też wycofany.
  if (current.status === COMPLETED_STATUS) throw new AppointmentCompletedError();

  const paidMethods = await tx
    .select({ paymentMethod: depositPayments.paymentMethod })
    .from(depositPayments)
    .where(
      and(
        eq(depositPayments.appointmentId, appointmentId),
        eq(depositPayments.salonId, salonId),
        eq(depositPayments.status, "succeeded")
      )
    );

  // Ten sam warunek wołającego co decyzja wyżej. Wiersz jest zablokowany, więc
  // trafienie jest pewne; brak trafienia wycofuje transakcję jak wizyta cudza.
  const [cancelled] = await tx
    .update(appointments)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(callerAppointmentWhere(caller, salonId, appointmentId))
    .returning();
  if (!cancelled) throw new AppointmentGoneError();
  // Link „Twoja wizyta”: unieważniony w tej samej transakcji (flaga wyłączona = bez zapytań).
  await revokeVisitTokensInTx(tx, salonId, appointmentId, "cancelled");

  const variant = depositVariantFor(current.depositAmount, current.depositPaid, paidMethods);

  return {
    cancelled,
    depositPaid: current.depositPaid === true,
    depositAmount: current.depositAmount,
    variant,
    failedPayments,
  };
}

/**
 * Wariant zadatku wizyty: opłacony online (płatność Stripe `succeeded`),
 * opłacony poza MyHelper (`depositPaid` bez płatności Stripe) albo brak.
 * Wspólny dla DELETE (SMS, odpowiedź) i `cancel-info` (okno potwierdzenia).
 */
export function depositVariantFor(
  depositAmount: string | null,
  depositPaid: boolean | null,
  succeededPayments: Array<{ paymentMethod: string }>
): CancellationDepositVariant {
  const hasDeposit = !!depositAmount && parseFloat(depositAmount) > 0;
  if (!hasDeposit || !depositPaid) return "none";
  return succeededPayments.some((p) => p.paymentMethod === "stripe") ? "online" : "manual";
}

/** Prawdziwa sesja Checkout (nie dawna symulacja, nie `pi_`). */
export function isCheckoutSessionId(id: string | null | undefined): id is string {
  return !!id && id.startsWith("cs_");
}

/**
 * #70 pkt 1: po commicie wygaś otwarte sesje Checkout. Błąd (sesja już
 * wygasła / zakończona) = `warn`, bez cofania anulowania — jeśli klient
 * zapłacił, webhook zapisze wpłatę i ją zwróci.
 */
export async function expireCheckoutSessions(
  appointmentId: string,
  failedPayments: Array<{ id: string; stripePaymentIntentId: string | null }>
): Promise<void> {
  const sessions = failedPayments.filter((p) => isCheckoutSessionId(p.stripePaymentIntentId));
  if (sessions.length === 0) return;
  const stripe = getStripe();
  if (!stripe) {
    logger.warn("[Salon cancel] Stripe not configured — checkout session not expired", {
      appointmentId,
      depositPaymentIds: sessions.map((s) => s.id),
    });
    return;
  }
  for (const payment of sessions) {
    try {
      const session = await stripe.checkout.sessions.expire(payment.stripePaymentIntentId!);
      logger.info("[Salon cancel] Checkout session expired", {
        appointmentId,
        depositPaymentId: payment.id,
        sessionStatus: session.status,
      });
    } catch (error) {
      logger.warn("[Salon cancel] Checkout session expire failed — webhook will refund a late payment", {
        appointmentId,
        depositPaymentId: payment.id,
        // Tylko nazwa i kod — komunikat Stripe może nieść dane klienta (P2 #98).
        ...toErrorIdentity(error),
      });
    }
  }
}
