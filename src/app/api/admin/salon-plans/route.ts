import { NextResponse } from "next/server";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
import { DEMO_SALON_CODE, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { salonSubscriptions, salons, subscriptionPlans } from "@/lib/schema";
import {
  employeeLimitExceededForPlanResponse,
  lockEmployeeSlots,
  planEmployeeLimit,
  staffOverPlanLimit,
} from "@/lib/server/plan-gate";
// Lista wielu salonów naraz: nazwane wyjście puli systemowej (jawne kolumny,
// bez danych właściciela). Zmiana planu jednego salonu idzie niżej przez
// forSalon(salonId) w withSalonSubscriptionLock.
import { listSalonPlansForAdmin } from "@/lib/server/system";
import type { AdminSalonPlanEntry } from "@/lib/server/system";
// Odczyt bieżącego wiersza i zapis pod blokadą salonu (jak downgrade): bez
// przeplotu z webhookiem i potwierdzeniem Checkoutu, które biorą tę samą blokadę.
import { isSubscriptionLockFailure, withSalonSubscriptionLock } from "@/lib/subscription-locks";
import { CURRENT_LOCAL_STATUSES, hasRealStripeSubscription } from "@/lib/subscription-predicates";

/**
 * Przełącznik planu salonu dla administratora platformy (`ADMIN_EMAILS`).
 *
 * Zmienia wyłącznie `salon_subscriptions.plan_id` bieżącego wiersza
 * (`trialing`/`active`). Status, `trial_ends_at` i okres zostają. Plan jest
 * czytany z bazy przy każdym sprawdzeniu bramki planu, więc zmiana `plan_id`
 * wystarcza.
 *
 * Wiersze z prawdziwą subskrypcją Stripe (`hasRealStripeSubscription`; dawna
 * symulacja `sim_*` to brak Stripe) są poza przełącznikiem: ich plan idzie za
 * ceną opłaconej faktury (webhook `invoice.paid`), a ręczna zmiana
 * rozjechałaby stan bazy z rozliczeniem.
 *
 * Wiersz bez Stripe z zaplanowaną zmianą planu (sprzed zmiany planu wyłącznie
 * przez obsługę — nic jej nie wykona): przełącznik zmienia plan i w tym samym
 * zapisie czyści `scheduledPlanId` i `scheduledChangeAt`.
 *
 * Salon demonstracyjny (`isDemoSalon`) też: jego plan ustawia seed demo,
 * a przełączenie w trakcie pokazu wyłączyłoby funkcje planu (np. asystenta).
 */

const adminSalonPlanSchema = z.object({
  salonId: z.uuid("Nieprawidłowy identyfikator salonu"),
  plan: z.enum(["basic", "pro"], { message: "Plan musi być basic albo pro" }),
});

/** Kody 409 — interfejs pokazuje po nich, dlaczego zmiana nie przeszła. */
const CONFLICT = {
  stripe: { code: "STRIPE_MANAGED", error: "Subskrypcja jest płatna przez Stripe, plan zmienia się tam" },
  samePlan: { code: "ALREADY_ON_PLAN", error: "Salon ma już ten plan" },
  demo: { code: DEMO_SALON_CODE, error: "Salon demonstracyjny ma stały plan, zmiana jest wyłączona" },
} as const;

function fail(status: number, body: { error: string; code?: string }) {
  return { response: NextResponse.json({ success: false, ...body }, { status }) } as const;
}

function lockBusyResponse() {
  return NextResponse.json(
    { success: false, code: "LOCK_BUSY", error: "Subskrypcja jest właśnie aktualizowana. Spróbuj ponownie za chwilę." },
    { status: 503 }
  );
}

/** GET /api/admin/salon-plans — wszystkie salony z planem bieżącej subskrypcji. */
export async function GET() {
  const authResult = await requirePlatformAdmin();
  if (isAuthError(authResult)) return authResult;

  try {
    const entries = await listSalonPlansForAdmin();
    return NextResponse.json({ success: true, data: entries, count: entries.length });
  } catch (error) {
    // Sama tożsamość błędu (nazwa, kod), bez treści i parametrów zapytania.
    logger.error("[Admin] Salon plans list failed", { ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać listy salonów" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/salon-plans — `{ salonId, plan }` ustawia plan bieżącej
 * subskrypcji salonu. 200 z nowym stanem wiersza; 404 bez salonu albo bez
 * bieżącej subskrypcji; 409 dla salonu demo, Stripe albo tego samego planu;
 * 409 `EMPLOYEE_LIMIT_EXCEEDED_FOR_PLAN` przy zmianie na Basic, gdy salon ma
 * więcej osób przyjmujących klientów niż limit (przełącznik planów włączony).
 * Zaplanowana zmiana na wierszu bez Stripe nie blokuje — zapis ją czyści.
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
  const parsed = parseBody(adminSalonPlanSchema, rawBody);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
  const { salonId, plan: targetSlug } = parsed.data;

  // Przed blokadą i odczytem: salon demo rozpoznajemy po id, bez bazy.
  if (isDemoSalon(salonId)) {
    return NextResponse.json({ success: false, ...CONFLICT.demo }, { status: 409 });
  }

  try {
    let result;
    try {
      // salonId ze zwalidowanego ciała: forSalon ustawia kontekst RLS tego
      // salonu, a odczyt wiersza salonu niżej potwierdza, że salon istnieje.
      // Prawo do salonu spoza sesji daje wyłącznie requirePlatformAdmin() na
      // początku POST — trasa właściciela salonu nie może brać stąd wzoru.
      result = await withSalonSubscriptionLock(salonId, async (tx) => {
        const [salon] = await tx
          .select({ id: salons.id, name: salons.name, slug: salons.slug })
          .from(salons)
          .where(eq(salons.id, salonId))
          .limit(1);
        if (!salon) return fail(404, { error: "Salon nie istnieje" });

        // FOR UPDATE: wiersz bieżący zablokowany do końca transakcji (obok
        // blokady salonu) — drugie równoległe kliknięcie czeka i widzi już nowy plan.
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
            and(
              eq(salonSubscriptions.salonId, salonId),
              inArray(salonSubscriptions.status, [...CURRENT_LOCAL_STATUSES])
            )
          )
          .limit(1)
          .for("update");
        if (!current) return fail(404, { error: "Salon nie ma bieżącej subskrypcji" });
        if (hasRealStripeSubscription(current.stripeSubscriptionId)) return fail(409, CONFLICT.stripe);
        const hadScheduledChange = current.scheduledPlanId !== null || current.scheduledChangeAt !== null;

        // Celowo bez filtra is_active (inaczej niż przy obniżeniu planu):
        // administrator może ustawić plan wyłączony ze sprzedaży, a bramka
        // planu i odczyt dostępu nie patrzą na is_active.
        const plans = await tx
          .select({ id: subscriptionPlans.id, slug: subscriptionPlans.slug })
          .from(subscriptionPlans)
          .where(inArray(subscriptionPlans.slug, ["basic", "pro"]));
        const target = plans.find((p) => p.slug === targetSlug);
        // Brak planu w katalogu = błąd konfiguracji, nie błąd żądania → 500.
        if (!target) throw new Error("Admin salon plan: target plan missing in subscription_plans");
        if (current.planId === target.id) return fail(409, CONFLICT.samePlan);
        const fromSlug = plans.find((p) => p.id === current.planId)?.slug ?? null;

        // Zejście na plan z limitem osób (Basic przy włączonym przełączniku
        // planów) tylko, gdy salon się w nim mieści — ta sama reguła co przy
        // zakupie. O tym, kto zostaje, decyduje salon, nie administrator.
        // Liczenie pod blokadą limitu osób (ta sama co przy dodaniu osoby, po
        // blokadzie subskrypcji): równoległe dodanie na zakresie Pro czeka do
        // końca tej transakcji i czyta już plan Basic.
        if (planEmployeeLimit(targetSlug) !== null) await lockEmployeeSlots(tx, salonId);
        const staffOverLimit = await staffOverPlanLimit(tx, salonId, targetSlug);
        if (staffOverLimit) return { response: employeeLimitExceededForPlanResponse(staffOverLimit) } as const;

        // Warunki powtórzone w zapisie (obrona w głąb): zapis nie przejdzie dla
        // wiersza z prawdziwym Stripe ani z planem już docelowym.
        const [updated] = await tx
          .update(salonSubscriptions)
          .set({
            planId: target.id,
            ...(hadScheduledChange ? { scheduledPlanId: null, scheduledChangeAt: null } : {}),
          })
          .where(
            and(
              eq(salonSubscriptions.id, current.id),
              eq(salonSubscriptions.salonId, salonId),
              or(
                isNull(salonSubscriptions.stripeSubscriptionId),
                sql`starts_with(${salonSubscriptions.stripeSubscriptionId}, 'sim_')`
              ),
              ne(salonSubscriptions.planId, target.id)
            )
          )
          .returning({ id: salonSubscriptions.id });
        if (!updated) return fail(409, CONFLICT.samePlan);

        const entry: AdminSalonPlanEntry = {
          id: salon.id,
          name: salon.name,
          slug: salon.slug,
          plan: targetSlug,
          status: current.status,
          trialEndsAt: current.trialEndsAt,
          hasStripe: false,
          hasScheduledChange: false,
          pilotEndsAt: current.pilotEndsAt,
        };
        return { entry, fromSlug, clearedScheduledChange: hadScheduledChange } as const;
      });
    } catch (error) {
      if (isSubscriptionLockFailure(error)) return lockBusyResponse();
      throw error;
    }

    if ("response" in result) return result.response;

    // Ślad zmiany: bez e-maila administratora, sam identyfikator konta.
    logger.info("[Admin] Salon plan changed", {
      salonId,
      from: result.fromSlug,
      to: targetSlug,
      adminUserId: authResult.user.id,
      ...(result.clearedScheduledChange ? { clearedScheduledChange: true } : {}),
    });

    return NextResponse.json({ success: true, data: result.entry });
  } catch (error) {
    logger.error("[Admin] Salon plan change failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się zmienić planu" },
      { status: 500 }
    );
  }
}
