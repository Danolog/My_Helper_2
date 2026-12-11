import { NextResponse } from "next/server";
import { eq, desc } from "drizzle-orm";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { BASIC_EMPLOYEE_LIMIT, PLAN_TIERS_ENFORCED, employeeLimitFor, planScopeFor } from "@/lib/plan-access";
import { featuresFor } from "@/lib/plan-features";
import { priceFor } from "@/lib/plan-price";
import { salonSubscriptions, subscriptionPlans } from "@/lib/schema";
import { countBookableStaff } from "@/lib/server/plan-gate";
import { forSalon } from "@/lib/server/repository";
import { aiTierFor } from "@/lib/subscription";
import {
  pickSalonAccessRow,
  pilotDiscountFor,
  purchaseBlock,
  resolveSalonAccess,
  toSalonPurchaseAccessRow,
  type SalonPurchaseAccessRow,
} from "@/lib/subscription-predicates";

type SubscriptionWithPlan = {
  subscription: typeof salonSubscriptions.$inferSelect;
  plan: typeof subscriptionPlans.$inferSelect;
};

type AccessRow = SalonPurchaseAccessRow & { source: SubscriptionWithPlan };

function toAccessRow(source: SubscriptionWithPlan): AccessRow {
  return { ...toSalonPurchaseAccessRow(source.subscription, source.plan.slug), source };
}

/**
 * GET /api/subscriptions/current
 *
 * Karta planu salonu z sesji. Jeden odczyt przez repozytorium salonu:
 * wszystkie wiersze subskrypcji salonu z planem; karta pokazuje wiersz,
 * z którego liczony jest dostęp (`pickSalonAccessRow`: bieżący
 * `trialing`/`active`, a bez niego najnowszy — także `past_due`, `canceled`
 * i inne statusy). Gdy wybrany wiersz ma zaplanowaną zmianę planu, plan
 * docelowy jest odczytywany w tym samym odczycie.
 *
 * Response shape:
 *   { subscription: {...} | null, plan: {...} | null, scheduledPlan (gdy jest
 *     wiersz), effectivePlanSlug, access: { state, mode, planSlug, until },
 *     aiAvailable: boolean, aiTier: "none" | "cheap" | "full",
 *     planScope: "basic" | "pro", employeeLimit: number | null,
 *     staffOverBasicLimit: { staff: number, limit: number } | null,
 *     purchaseBlockedUntil: string | null,
 *     pilotDiscount: { eligible: boolean, pilotEndsAt: string | null, until: string | null } }
 *
 * `plan` opisuje plan wybranego wiersza; cena planów Basic i Pro pochodzi
 * z kodu (`priceFor`), nie z kolumny `price_monthly`. `access` — stan dostępu wyliczony
 * tą samą regułą co bramki serwerowe; karta planu w panelu bierze z niego
 * termin dostępu dla anulowanej i zaległej subskrypcji.
 * Liczy go `resolveSalonAccess` na tych samych wierszach. `effectivePlanSlug`
 * to plan przy pełnym dostępie, inaczej "basic" (np. trial po terminie albo
 * `canceled` po końcu okresu); to nazwa planu wiersza, nie zakres funkcji —
 * okres próbny ma tu "basic", a zakres Pro. O funkcjach planu (magazyn,
 * rabaty, raporty zaawansowane, limit osób) UI rozstrzyga wyłącznie po
 * `planScope` i `employeeLimit`, a o AI po `aiTier`. `aiTier` mówi, które funkcje AI salon ma (`none` —
 * żadnej, `cheap` — tanie funkcje Basic, `full` — pełne AI); liczy go
 * `aiTierFor` z `access` — ta sama reguła co bramka tras AI (`requireProAI`),
 * więc interfejs nie liczy dostępu sam. `aiAvailable` (= `aiTier` inny niż
 * `none`) zostaje dla zgodności i jest liczone z tego samego odczytu poziomu.
 * `planScope` to zakres funkcji planu (magazyn, rabaty, raporty zaawansowane,
 * limit osób), a `employeeLimit` — limit osób przyjmujących klientów (`null`
 * = bez limitu). Liczy je `planScopeFor` z `access` z przełącznikiem
 * `PLAN_TIERS_ENFORCED`, ta sama reguła co bramka planu
 * (`src/lib/server/plan-gate.ts`), więc interfejs nie liczy zakresu sam.
 * `staffOverBasicLimit` — gdy przełącznik planów jest włączony, a salon ma
 * więcej osób przyjmujących klientów (`countBookableStaff`, ta sama reguła
 * co limit osób), niż obejmuje Basic: liczba osób i limit; inaczej null
 * (przy wyłączonym przełączniku bez liczenia). Panel zakupu blokuje wtedy
 * wybór Basic, zanim trasa zakupu odmówi 409.
 * `purchaseBlockedUntil` (ISO albo null) to termin, do
 * którego trasa zakupu odmawia nowego zakupu; liczy go `purchaseBlock`, ta
 * sama funkcja co odmowę, na tych samych wierszach i w tej samej chwili co
 * `access`. `pilotDiscount` — rabat pilotażowy przy zakupie planu: liczy go
 * `pilotDiscountFor`, ta sama funkcja, która w trasie zakupu decyduje
 * o kuponie, na tych samych wierszach i w tej samej chwili; `pilotEndsAt` to
 * koniec pilotażu (do tekstów panelu), `until` koniec okna rabatu (ISO albo
 * null). Panel pokazuje ceny po rabacie tylko przy `eligible`. Błąd odczytu → 500.
 */
export async function GET() {
  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const salonId = await getUserSalonId();
    if (!salonId) {
      return NextResponse.json(
        { success: false, error: "Salon not found" },
        { status: 404 },
      );
    }

    const { rows, picked, targetPlan, bookableStaff } = await forSalon(salonId).raw(async (tx) => {
      const all = await tx
        .select({
          subscription: salonSubscriptions,
          plan: subscriptionPlans,
        })
        .from(salonSubscriptions)
        .innerJoin(
          subscriptionPlans,
          eq(salonSubscriptions.planId, subscriptionPlans.id),
        )
        .where(eq(salonSubscriptions.salonId, salonId))
        .orderBy(desc(salonSubscriptions.createdAt), desc(salonSubscriptions.id));

      const accessRows = all.map(toAccessRow);
      const chosen = pickSalonAccessRow(accessRows);

      // Plan docelowy zaplanowanej zmiany — tylko dla wybranego wiersza.
      // Katalog planów jest globalny (bez salon_id).
      let target: typeof subscriptionPlans.$inferSelect | undefined;
      const scheduledPlanId = chosen?.source.subscription.scheduledPlanId;
      if (scheduledPlanId) {
        [target] = await tx
          .select()
          .from(subscriptionPlans)
          .where(eq(subscriptionPlans.id, scheduledPlanId));
      }

      // Osoby przyjmujące klientów — tylko przy włączonym przełączniku planów
      // (bez niego Basic nie ma limitu i nie ma czego blokować).
      const staff = PLAN_TIERS_ENFORCED ? await countBookableStaff(tx, salonId) : null;

      return { rows: accessRows, picked: chosen, targetPlan: target, bookableStaff: staff };
    });

    const now = new Date();
    const access = resolveSalonAccess(rows, now);
    const effectivePlanSlug = access.planSlug ?? "basic";
    // Jeden odczyt poziomu (flaga `AI_IN_PLAN` czytana raz), więc oba pola
    // zawsze się zgadzają — ta sama definicja co `aiAvailableFor`.
    const aiTier = aiTierFor(access);
    const aiAvailable = aiTier !== "none";
    const purchaseBlockedUntil = purchaseBlock(rows, now)?.until.toISOString() ?? null;
    const discount = pilotDiscountFor(
      rows.map((r) => r.source.subscription),
      now,
    );
    const pilotDiscount = {
      eligible: discount.eligible,
      pilotEndsAt: discount.pilotEndsAt?.toISOString() ?? null,
      until: discount.until?.toISOString() ?? null,
    };
    const planScope = planScopeFor(access, PLAN_TIERS_ENFORCED);
    const employeeLimit = employeeLimitFor(planScope);
    const staffOverBasicLimit =
      bookableStaff !== null && bookableStaff > BASIC_EMPLOYEE_LIMIT
        ? { staff: bookableStaff, limit: BASIC_EMPLOYEE_LIMIT }
        : null;

    if (!picked) {
      return NextResponse.json({
        success: true,
        subscription: null,
        plan: null,
        effectivePlanSlug,
        access,
        aiAvailable,
        aiTier,
        planScope,
        employeeLimit,
        staffOverBasicLimit,
        purchaseBlockedUntil,
        pilotDiscount,
      });
    }

    const row = picked.source;
    const scheduledPlan = targetPlan
      ? {
          id: targetPlan.id,
          name: targetPlan.name,
          slug: targetPlan.slug,
          priceMonthly: priceFor(targetPlan.slug, targetPlan.priceMonthly),
          features: featuresFor(targetPlan.slug, targetPlan.featuresJson),
        }
      : null;

    return NextResponse.json({
      success: true,
      subscription: {
        id: row.subscription.id,
        salonId: row.subscription.salonId,
        planId: row.subscription.planId,
        stripeSubscriptionId: row.subscription.stripeSubscriptionId,
        stripeCustomerId: row.subscription.stripeCustomerId,
        status: row.subscription.status,
        trialEndsAt: row.subscription.trialEndsAt,
        currentPeriodStart: row.subscription.currentPeriodStart,
        currentPeriodEnd: row.subscription.currentPeriodEnd,
        canceledAt: row.subscription.canceledAt,
        scheduledPlanId: row.subscription.scheduledPlanId,
        scheduledChangeAt: row.subscription.scheduledChangeAt,
        createdAt: row.subscription.createdAt,
      },
      plan: {
        id: row.plan.id,
        name: row.plan.name,
        slug: row.plan.slug,
        priceMonthly: priceFor(row.plan.slug, row.plan.priceMonthly),
        features: featuresFor(row.plan.slug, row.plan.featuresJson),
        isActive: row.plan.isActive,
      },
      scheduledPlan,
      effectivePlanSlug,
      access,
      aiAvailable,
      aiTier,
      planScope,
      employeeLimit,
      staffOverBasicLimit,
      purchaseBlockedUntil,
      pilotDiscount,
    });
  } catch (error) {
    logger.error("[Subscriptions API] Error fetching current subscription", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udalo sie pobrac subskrypcji" },
      { status: 500 },
    );
  }
}
