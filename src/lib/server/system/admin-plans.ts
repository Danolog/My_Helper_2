/**
 * Wyjście systemowe: lista planów wszystkich salonów dla administratora
 * platformy (`GET /api/admin/salon-plans` i strona `/admin/plany`).
 * Wołający sprawdza wcześniej `requirePlatformAdmin()` (lista `ADMIN_EMAILS`).
 *
 * Dlaczego pula systemowa, a nie `forSalon`: lista z natury obejmuje wiele
 * salonów naraz — nie ma jednego salonu, na który dałoby się ustawić kontekst
 * RLS. Zmiana planu jednego salonu NIE idzie tędy, tylko przez
 * `forSalon(salonId)` w trasie (blokada subskrypcji salonu).
 *
 * Co czyta (wyłącznie jawne listy kolumn):
 * - `salons`: id, name, slug;
 * - `salon_subscriptions` (tylko wiersz bieżący: `trialing` albo `active`,
 *   co najwyżej jeden na salon — indeks `salon_subscriptions_salon_current_uq`):
 *   status, trial_ends_at, pilot_ends_at, oraz `stripeSubscriptionId`, `scheduledPlanId` i `scheduledChangeAt`
 *   wyłącznie do wyliczenia flag `hasStripe` / `hasScheduledChange`;
 * - `subscription_plans`: slug planu bieżącego wiersza.
 *
 * Czego NIE zwraca: identyfikatorów Stripe, e-maili, telefonów, `owner_id`,
 * `settings_json` ani żadnych danych właściciela.
 *
 * Salon bez bieżącej subskrypcji ma `plan`, `status` i `trialEndsAt` równe null.
 * Błąd bazy propaguje do wołającego.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { salonSubscriptions, salons, subscriptionPlans } from "@/lib/schema";
import { CURRENT_LOCAL_STATUSES, hasRealStripeSubscription } from "@/lib/subscription-predicates";
import { dbSystem } from "./db-system";

/** Plany, które administrator może ustawić (slug w `subscription_plans`). */
export type AdminPlanSlug = "basic" | "pro";

/** Pozycja listy planów salonów — dokładnie pola odpowiedzi `GET /api/admin/salon-plans`. */
export interface AdminSalonPlanEntry {
  id: string;
  name: string;
  slug: string | null;
  /** Plan bieżącej subskrypcji; null = brak bieżącej subskrypcji albo nieznany slug. */
  plan: AdminPlanSlug | null;
  status: string | null;
  trialEndsAt: Date | null;
  /** Bieżący wiersz ma prawdziwą subskrypcję Stripe (`sim_*` to brak) — plan idzie wtedy za ceną w Stripe. */
  hasStripe: boolean;
  /** Bieżący wiersz ma zaplanowaną zmianę planu (sprzed zasady „zmiana planu przez obsługę”); przełącznik ją czyści. */
  hasScheduledChange: boolean;
  /** Koniec pilotażu bieżącego wiersza; null = bez pilotażu (oznaczenie wyłączone albo nigdy nie włączone). */
  pilotEndsAt: Date | null;
}

function toAdminPlanSlug(slug: string | null): AdminPlanSlug | null {
  return slug === "basic" || slug === "pro" ? slug : null;
}

/** Wszystkie salony z planem bieżącej subskrypcji, posortowane po nazwie. */
export async function listSalonPlansForAdmin(): Promise<AdminSalonPlanEntry[]> {
  const rows = await dbSystem
    .select({
      id: salons.id,
      name: salons.name,
      slug: salons.slug,
      planSlug: subscriptionPlans.slug,
      status: salonSubscriptions.status,
      trialEndsAt: salonSubscriptions.trialEndsAt,
      stripeSubscriptionId: salonSubscriptions.stripeSubscriptionId,
      scheduledPlanId: salonSubscriptions.scheduledPlanId,
      scheduledChangeAt: salonSubscriptions.scheduledChangeAt,
      pilotEndsAt: salonSubscriptions.pilotEndsAt,
    })
    .from(salons)
    .leftJoin(
      salonSubscriptions,
      and(
        eq(salonSubscriptions.salonId, salons.id),
        inArray(salonSubscriptions.status, [...CURRENT_LOCAL_STATUSES])
      )
    )
    .leftJoin(subscriptionPlans, eq(subscriptionPlans.id, salonSubscriptions.planId))
    .orderBy(asc(salons.name), asc(salons.id));

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    plan: toAdminPlanSlug(row.planSlug),
    status: row.status,
    trialEndsAt: row.trialEndsAt,
    hasStripe: hasRealStripeSubscription(row.stripeSubscriptionId),
    hasScheduledChange: row.scheduledPlanId !== null || row.scheduledChangeAt !== null,
    pilotEndsAt: row.pilotEndsAt,
  }));
}
