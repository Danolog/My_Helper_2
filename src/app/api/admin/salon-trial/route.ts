import { NextResponse } from "next/server";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { adminTrialExtensionSchema, trialEndsAtForDay } from "@/lib/admin-trial-extension";
import { parseBody } from "@/lib/api-validation";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
import { DEMO_SALON_CODE, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { salonSubscriptions, salons, subscriptionPlans } from "@/lib/schema";
import type { AdminSalonPlanEntry } from "@/lib/server/system";
// Odczyt bieżącego wiersza i zapis pod blokadą salonu (jak przełącznik planu):
// bez przeplotu z potwierdzeniem zakupu i webhookiem, które biorą tę samą blokadę.
import { isSubscriptionLockFailure, withSalonSubscriptionLock } from "@/lib/subscription-locks";
import { CURRENT_LOCAL_STATUSES, hasRealStripeSubscription } from "@/lib/subscription-predicates";

/**
 * Przedłużenie okresu próbnego salonu przez administratora platformy
 * (`ADMIN_EMAILS`) — decyzja z 10.12: salony bety dostają bezpłatny okres na
 * podstawie porozumienia e-mailem.
 *
 * Zmienia wyłącznie `salon_subscriptions.trial_ends_at` bieżącego wiersza
 * `trialing` bez prawdziwej subskrypcji Stripe. Status, plan i pola okresu
 * zostają (okres rozliczeniowy zapisują tylko potwierdzenie zakupu, webhook,
 * anulowanie i rejestracja — kontrakt w subscription-locks-invariant).
 *
 * Który salon:
 * - wiersz bieżący `trialing` — okres trwający ALBO zakończony bez zakupu
 *   planu (po końcu wiersz zostaje `trialing`, a dostęp liczy się z daty;
 *   przedłużenie przywraca pełny dostęp do nowej daty). Salon, który kupił
 *   plan, ma wiersz `active` → 409 NOT_IN_TRIAL;
 * - bez prawdziwej subskrypcji Stripe: nasz okres próbny z rejestracji jej
 *   nie ma (`null`). Wiersz `trialing` ze Stripe (okres próbny po stronie
 *   Stripe) → 409 STRIPE_MANAGED: zmiana tylko w bazie rozjechałaby się
 *   z `trial_end` w Stripe, a Stripe pobrałby opłatę po swoim terminie;
 * - nowa data > obecna `trial_ends_at` (nie skraca) → inaczej 409 TRIAL_NOT_EXTENDED.
 *
 * Po końcu przedłużonego okresu dzieje się to samo co po zwykłym: odczyt
 * dostępu (`resolveSalonAccess`, `isTrialRunning`) daje tryb tylko do odczytu;
 * bez subskrypcji Stripe nic nie jest pobierane.
 *
 * Ślad: log `[Admin] Salon trial extended` — id konta administratora, salon,
 * stara i nowa data, powód (bez e-maila i telefonu, pilnuje schemat). Czas
 * zapisu nadaje logger.
 */

const CONFLICT = {
  notInTrial: { code: "NOT_IN_TRIAL", error: "Salon nie jest w okresie próbnym (ma wykupiony plan)" },
  stripe: { code: "STRIPE_MANAGED", error: "Okres próbny prowadzi Stripe, przedłużenie w panelu jest wyłączone" },
  notExtended: {
    code: "TRIAL_NOT_EXTENDED",
    error: "Nowa data musi być późniejsza niż obecny koniec okresu próbnego",
  },
  demo: { code: DEMO_SALON_CODE, error: "Salon demonstracyjny ma stały okres próbny, zmiana jest wyłączona" },
} as const;

function fail(status: number, body: { error: string; code?: string }) {
  return { response: NextResponse.json({ success: false, ...body }, { status }) } as const;
}

function toAdminPlanSlug(slug: string | null | undefined): AdminSalonPlanEntry["plan"] {
  return slug === "basic" || slug === "pro" ? slug : null;
}

/**
 * POST /api/admin/salon-trial — `{ salonId, trialEndsOn, reason }`.
 * 200 z nowym stanem wiersza (kształt pozycji `GET /api/admin/salon-plans`);
 * 400 zła data/powód; 404 brak salonu albo bieżącej subskrypcji; 409 patrz
 * `CONFLICT`; 503 blokada zajęta.
 */
export async function POST(request: Request) {
  const authResult = await requirePlatformAdmin();
  if (isAuthError(authResult)) return authResult;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "Nieprawidłowe dane żądania" }, { status: 400 });
  }
  const parsed = parseBody(adminTrialExtensionSchema(new Date()), rawBody);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
  const { salonId, trialEndsOn, reason } = parsed.data;
  const newTrialEndsAt = trialEndsAtForDay(trialEndsOn);

  if (isDemoSalon(salonId)) {
    return NextResponse.json({ success: false, ...CONFLICT.demo }, { status: 409 });
  }

  try {
    let result;
    try {
      // Prawo do salonu spoza sesji daje wyłącznie requirePlatformAdmin() na
      // początku POST; forSalon (w helperze) ustawia kontekst RLS tego salonu.
      result = await withSalonSubscriptionLock(salonId, async (tx) => {
        const [salon] = await tx
          .select({ id: salons.id, name: salons.name, slug: salons.slug })
          .from(salons)
          .where(eq(salons.id, salonId))
          .limit(1);
        if (!salon) return fail(404, { error: "Salon nie istnieje" });

        const [current] = await tx
          .select({
            id: salonSubscriptions.id,
            planId: salonSubscriptions.planId,
            status: salonSubscriptions.status,
            trialEndsAt: salonSubscriptions.trialEndsAt,
            stripeSubscriptionId: salonSubscriptions.stripeSubscriptionId,
            scheduledPlanId: salonSubscriptions.scheduledPlanId,
            scheduledChangeAt: salonSubscriptions.scheduledChangeAt,
          })
          .from(salonSubscriptions)
          .where(
            and(
              eq(salonSubscriptions.salonId, salonId),
              inArray(salonSubscriptions.status, [...CURRENT_LOCAL_STATUSES])
            )
          )
          .limit(1)
          .for("update");
        if (!current) return fail(404, { error: "Salon nie ma bieżącej subskrypcji" });
        if (current.status !== "trialing") return fail(409, CONFLICT.notInTrial);
        if (hasRealStripeSubscription(current.stripeSubscriptionId)) return fail(409, CONFLICT.stripe);
        if (current.trialEndsAt && current.trialEndsAt.getTime() >= newTrialEndsAt.getTime()) {
          return fail(409, CONFLICT.notExtended);
        }

        // Warunki powtórzone w zapisie (obrona w głąb): tylko ten wiersz
        // trialing, bez Stripe, i tylko gdy nowa data jest późniejsza.
        const [updated] = await tx
          .update(salonSubscriptions)
          .set({ trialEndsAt: newTrialEndsAt })
          .where(
            and(
              eq(salonSubscriptions.id, current.id),
              eq(salonSubscriptions.salonId, salonId),
              eq(salonSubscriptions.status, "trialing"),
              or(
                isNull(salonSubscriptions.stripeSubscriptionId),
                sql`starts_with(${salonSubscriptions.stripeSubscriptionId}, 'sim_')`
              ),
              or(isNull(salonSubscriptions.trialEndsAt), lt(salonSubscriptions.trialEndsAt, newTrialEndsAt))
            )
          )
          .returning({ id: salonSubscriptions.id });
        if (!updated) return fail(409, CONFLICT.notExtended);

        const [plan] = await tx
          .select({ slug: subscriptionPlans.slug })
          .from(subscriptionPlans)
          .where(eq(subscriptionPlans.id, current.planId))
          .limit(1);

        const entry: AdminSalonPlanEntry = {
          id: salon.id,
          name: salon.name,
          slug: salon.slug,
          plan: toAdminPlanSlug(plan?.slug),
          status: current.status,
          trialEndsAt: newTrialEndsAt,
          hasStripe: false,
          hasScheduledChange: current.scheduledPlanId !== null || current.scheduledChangeAt !== null,
        };
        return { entry, previousTrialEndsAt: current.trialEndsAt } as const;
      });
    } catch (error) {
      if (isSubscriptionLockFailure(error)) {
        return NextResponse.json(
          { success: false, code: "LOCK_BUSY", error: "Subskrypcja jest właśnie aktualizowana. Spróbuj ponownie za chwilę." },
          { status: 503 }
        );
      }
      throw error;
    }

    if ("response" in result) return result.response;

    // Ślad akcji administratora: bez e-maila, sam identyfikator konta.
    logger.info("[Admin] Salon trial extended", {
      salonId,
      adminUserId: authResult.user.id,
      from: result.previousTrialEndsAt ? result.previousTrialEndsAt.toISOString() : null,
      to: newTrialEndsAt.toISOString(),
      reason,
    });

    return NextResponse.json({ success: true, data: result.entry });
  } catch (error) {
    logger.error("[Admin] Salon trial extension failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się przedłużyć okresu próbnego" },
      { status: 500 }
    );
  }
}
