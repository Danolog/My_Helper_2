import { NextResponse } from "next/server";
import { adminTrialExtensionSchema, trialEndsAtForDay } from "@/lib/admin-trial-extension";
import { parseBody } from "@/lib/api-validation";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
import { DEMO_SALON_CODE, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { salonSubscriptions } from "@/lib/schema";
import {
  TRIAL_ROW_REFUSALS,
  lockTrialRowInTx,
  trialEndsBefore,
  trialEntryInTx,
  trialRowWriteCondition,
} from "@/lib/server/admin-trial";
// Odczyt bieżącego wiersza i zapis pod blokadą salonu (jak przełącznik planu):
// bez przeplotu z potwierdzeniem zakupu i webhookiem, które biorą tę samą blokadę.
import { isSubscriptionLockFailure, withSalonSubscriptionLock } from "@/lib/subscription-locks";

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

// NOT_IN_TRIAL i 404: wspólne odmowy z `lockTrialRowInTx` (src/lib/server/admin-trial.ts).
// STRIPE_MANAGED: ten sam kod, tekst tej trasy (sprzed wydzielenia rdzenia).
const CONFLICT = {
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
        const lock = await lockTrialRowInTx(tx, salonId);
        if (!lock.ok) {
          if (lock.refusal === TRIAL_ROW_REFUSALS.stripe) return fail(409, CONFLICT.stripe);
          return fail(lock.refusal.status, lock.refusal.body);
        }
        const { salon, current } = lock;
        if (current.trialEndsAt && current.trialEndsAt.getTime() >= newTrialEndsAt.getTime()) {
          return fail(409, CONFLICT.notExtended);
        }

        // Warunki powtórzone w zapisie (obrona w głąb): tylko ten wiersz
        // trialing, bez Stripe, i tylko gdy nowa data jest późniejsza.
        const [updated] = await tx
          .update(salonSubscriptions)
          .set({ trialEndsAt: newTrialEndsAt })
          .where(trialRowWriteCondition(salonId, current, trialEndsBefore(newTrialEndsAt)))
          .returning({ id: salonSubscriptions.id });
        if (!updated) return fail(409, CONFLICT.notExtended);

        const entry = await trialEntryInTx(tx, salon, current, {
          trialEndsAt: newTrialEndsAt,
          pilotEndsAt: current.pilotEndsAt,
        });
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
