import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { downgradeSubscriptionSchema, validateBody } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { salonSubscriptions } from "@/lib/schema";
import { PLAN_DOWNGRADE_CONTACT_TEXT } from "@/lib/support-contact";
// T3b: odczyt „active” i zapis pod blokadą salonu (jak confirm i webhook) —
// bez przeplotu z webhookiem zmieniającym stan tej subskrypcji.
import { isSubscriptionLockFailure, withSalonSubscriptionLock } from "@/lib/subscription-locks";

function lockBusyResponse() {
  return NextResponse.json(
    { success: false, code: "LOCK_BUSY", error: "Subskrypcja jest właśnie aktualizowana. Spróbuj ponownie za chwilę." },
    { status: 503 },
  );
}

function fail(status: number, error: string) {
  return { response: NextResponse.json({ success: false, error }, { status }) } as const;
}

/**
 * Zmiany planu nie ma w panelu: robi ją obsługa (przy subskrypcji Stripe
 * w Stripe i w bazie, bez proracji, od kolejnego okresu). Ten sam kod co
 * w trasie zakupu.
 */
function planChangeUnsupported() {
  return {
    response: NextResponse.json(
      {
        success: false,
        code: "PLAN_CHANGE_UNSUPPORTED",
        error: `Zmiany planu robi obsługa. ${PLAN_DOWNGRADE_CONTACT_TEXT}`,
      },
      { status: 409 },
    ),
  } as const;
}

/**
 * POST /api/subscriptions/downgrade
 *
 * Nie planuje już zmiany planu: każda aktywna subskrypcja (ze Stripe, z dawnej
 * symulacji `sim_*` i plan od administratora) dostaje 409
 * PLAN_CHANGE_UNSUPPORTED — zaplanowanej zmiany bez Stripe nic by nie wykonało,
 * a przy Stripe baza rozjechałaby się z ceną. Zapisu nie ma w żadnej ścieżce.
 * Trasa zostaje dla DELETE (czyszczenie zaplanowanej zmiany sprzed tej zasady).
 *
 * Request body: { targetPlanSlug: "basic" } (walidacja zostaje: 400 przy złym ciele)
 * 401 bez sesji, 404 bez salonu albo bez aktywnej subskrypcji, 409 dla aktywnej,
 * 503 LOCK_BUSY, 500 przy błędzie bazy.
 */
export async function POST(request: Request) {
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

    const rawBody: unknown = await request.json();
    const validationError = validateBody(downgradeSubscriptionSchema, rawBody);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }

    let result;
    try {
      result = await withSalonSubscriptionLock(salonId, async (tx) => {
        const [activeSub] = await tx
          .select({ id: salonSubscriptions.id })
          .from(salonSubscriptions)
          .where(
            and(
              eq(salonSubscriptions.salonId, salonId),
              eq(salonSubscriptions.status, "active"),
            ),
          );

        if (!activeSub) return fail(404, "Brak aktywnej subskrypcji");
        return planChangeUnsupported();
      });
    } catch (error) {
      if (isSubscriptionLockFailure(error)) return lockBusyResponse();
      throw error;
    }

    return result.response;
  } catch (error) {
    logger.error("[Subscriptions API] Downgrade error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się obsłużyć zmiany planu. Spróbuj ponownie później." },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/subscriptions/downgrade
 *
 * Cancels a scheduled downgrade, removing the pending plan change.
 */
export async function DELETE() {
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

    let result;
    try {
      result = await withSalonSubscriptionLock(salonId, async (tx) => {
        // Find the current active subscription with a scheduled downgrade
        const [activeSub] = await tx
          .select()
          .from(salonSubscriptions)
          .where(
            and(
              eq(salonSubscriptions.salonId, salonId),
              eq(salonSubscriptions.status, "active"),
            ),
          );

        if (!activeSub) return fail(404, "Brak aktywnej subskrypcji");
        if (!activeSub.scheduledPlanId) return fail(404, "Brak zaplanowanego obnizenia planu");

        // Clear the scheduled downgrade
        await tx
          .update(salonSubscriptions)
          .set({
            scheduledPlanId: null,
            scheduledChangeAt: null,
          })
          .where(eq(salonSubscriptions.id, activeSub.id));
        return { subscriptionId: activeSub.id } as const;
      });
    } catch (error) {
      if (isSubscriptionLockFailure(error)) return lockBusyResponse();
      throw error;
    }

    if ("response" in result) return result.response;

    logger.info("[Subscriptions API] Scheduled downgrade cancelled", { subscriptionId: result.subscriptionId });

    return NextResponse.json({
      success: true,
      message: "Zaplanowane obnizenie planu zostalo anulowane",
    });
  } catch (error) {
    logger.error("[Subscriptions API] Cancel downgrade error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udalo sie anulowac obnizenia planu" },
      { status: 500 },
    );
  }
}
