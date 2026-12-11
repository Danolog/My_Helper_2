/**
 * Wspólny rdzeń akcji administratora platformy na okresie próbnym salonu
 * (odczyt pod blokadą, warunek zapisu, odpowiedź):
 * przedłużenie okresu próbnego (`POST /api/admin/salon-trial`) i oznaczenie
 * pilotażu (`POST /api/admin/salon-pilot`). Obie trasy zapisują tylko bieżący
 * wiersz `trialing` bez prawdziwej subskrypcji Stripe i nigdy nie skracają
 * okresu próbnego — te same warunki w odczycie i w samym zapisie (obrona w głąb).
 *
 * Wołający trzyma blokadę subskrypcji salonu (`withSalonSubscriptionLock`,
 * kontekst RLS tego salonu) i wcześniej sprawdził `requirePlatformAdmin()`.
 */
import { and, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { salonSubscriptions, salons, subscriptionPlans } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";
import type { AdminSalonPlanEntry } from "@/lib/server/system";
import { CURRENT_LOCAL_STATUSES, hasRealStripeSubscription } from "@/lib/subscription-predicates";

/** Odmowy wspólne dla akcji na okresie próbnym (kod i komunikat odpowiedzi). */
export const TRIAL_ROW_REFUSALS = {
  salonNotFound: { status: 404, body: { error: "Salon nie istnieje" } },
  noSubscription: { status: 404, body: { error: "Salon nie ma bieżącej subskrypcji" } },
  notInTrial: {
    status: 409,
    body: { code: "NOT_IN_TRIAL", error: "Salon nie jest w okresie próbnym (ma wykupiony plan)" },
  },
  stripe: {
    status: 409,
    body: { code: "STRIPE_MANAGED", error: "Okres próbny prowadzi Stripe, zmiana w panelu jest wyłączona" },
  },
} as const;

export type TrialRowRefusal = (typeof TRIAL_ROW_REFUSALS)[keyof typeof TRIAL_ROW_REFUSALS];

export type TrialSalon = { id: string; name: string; slug: string | null };

/** Bieżący wiersz `trialing` salonu, odczytany `FOR UPDATE`. */
export type TrialRow = {
  id: string;
  planId: string;
  status: string;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  scheduledPlanId: string | null;
  scheduledChangeAt: Date | null;
  pilotEndsAt: Date | null;
};

export type TrialRowLock =
  | { ok: true; salon: TrialSalon; current: TrialRow }
  | { ok: false; refusal: TrialRowRefusal };

/**
 * Salon i jego bieżący wiersz subskrypcji (`FOR UPDATE`), gdy można go
 * zmienić z panelu administratora: istnieje, jest `trialing` (także po
 * terminie bez zakupu) i nie ma prawdziwej subskrypcji Stripe (zmiana tylko
 * w bazie rozjechałaby się z `trial_end` w Stripe). Inaczej odmowa.
 */
export async function lockTrialRowInTx(tx: DbTx, salonId: string): Promise<TrialRowLock> {
  const [salon] = await tx
    .select({ id: salons.id, name: salons.name, slug: salons.slug })
    .from(salons)
    .where(eq(salons.id, salonId))
    .limit(1);
  if (!salon) return { ok: false, refusal: TRIAL_ROW_REFUSALS.salonNotFound };

  const [current] = await tx
    .select({
      id: salonSubscriptions.id,
      planId: salonSubscriptions.planId,
      status: salonSubscriptions.status,
      trialEndsAt: salonSubscriptions.trialEndsAt,
      stripeSubscriptionId: salonSubscriptions.stripeSubscriptionId,
      scheduledPlanId: salonSubscriptions.scheduledPlanId,
      scheduledChangeAt: salonSubscriptions.scheduledChangeAt,
      pilotEndsAt: salonSubscriptions.pilotEndsAt,
    })
    .from(salonSubscriptions)
    .where(
      and(eq(salonSubscriptions.salonId, salonId), inArray(salonSubscriptions.status, [...CURRENT_LOCAL_STATUSES]))
    )
    .limit(1)
    .for("update");
  if (!current) return { ok: false, refusal: TRIAL_ROW_REFUSALS.noSubscription };
  if (current.status !== "trialing") return { ok: false, refusal: TRIAL_ROW_REFUSALS.notInTrial };
  if (hasRealStripeSubscription(current.stripeSubscriptionId)) return { ok: false, refusal: TRIAL_ROW_REFUSALS.stripe };
  return { ok: true, salon, current };
}

/** Warunek „obecny koniec okresu próbnego pusty albo wcześniejszy niż `trialEndsAt`” (zapis nie skraca). */
export function trialEndsBefore(trialEndsAt: Date): SQL {
  return or(isNull(salonSubscriptions.trialEndsAt), lt(salonSubscriptions.trialEndsAt, trialEndsAt)) as SQL;
}

/**
 * Warunek zapisu bieżącego wiersza `trialing`, powtórzony w samym UPDATE
 * (obrona w głąb obok `FOR UPDATE`): ten wiersz i salon, `trialing`, bez
 * prawdziwego Stripe (`null` albo dawna symulacja `sim_*`), plus warunek
 * wołającego. Sam zapis (UPDATE z literałem zapisywanych pól) zostaje
 * w trasie, w pliku z blokadą salonu — tego pilnuje `__tests__/api/subscription-locks-invariant.test.ts`.
 */
export function trialRowWriteCondition(salonId: string, current: TrialRow, extraCondition?: SQL): SQL {
  return and(
    eq(salonSubscriptions.id, current.id),
    eq(salonSubscriptions.salonId, salonId),
    eq(salonSubscriptions.status, "trialing"),
    or(
      isNull(salonSubscriptions.stripeSubscriptionId),
      sql`starts_with(${salonSubscriptions.stripeSubscriptionId}, 'sim_')`
    ),
    extraCondition
  ) as SQL;
}

function toAdminPlanSlug(slug: string | null | undefined): AdminSalonPlanEntry["plan"] {
  return slug === "basic" || slug === "pro" ? slug : null;
}

/** Pozycja listy planów (kształt `GET /api/admin/salon-plans`) po zapisie wiersza `trialing` bez Stripe. */
export async function trialEntryInTx(
  tx: DbTx,
  salon: TrialSalon,
  current: TrialRow,
  after: { trialEndsAt: Date | null; pilotEndsAt: Date | null }
): Promise<AdminSalonPlanEntry> {
  const [plan] = await tx
    .select({ slug: subscriptionPlans.slug })
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.id, current.planId))
    .limit(1);
  return {
    id: salon.id,
    name: salon.name,
    slug: salon.slug,
    plan: toAdminPlanSlug(plan?.slug),
    status: current.status,
    trialEndsAt: after.trialEndsAt,
    hasStripe: false,
    hasScheduledChange: current.scheduledPlanId !== null || current.scheduledChangeAt !== null,
    pilotEndsAt: after.pilotEndsAt,
  };
}
