import { NextResponse } from "next/server";
import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { adminSalonPilotSchema, pilotEndsAtFrom } from "@/lib/admin-salon-pilot";
import { parseBody } from "@/lib/api-validation";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
import { DEMO_SALON_CODE, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { dayKeyInSalonZone } from "@/lib/salon-clock";
import { salonSubscriptions } from "@/lib/schema";
import { lockTrialRowInTx, trialEntryInTx, trialRowWriteCondition } from "@/lib/server/admin-trial";
import type { DbTx } from "@/lib/server/repository";
// Odczyt bieżącego wiersza i zapis pod blokadą salonu (jak przedłużenie okresu
// próbnego): bez przeplotu z potwierdzeniem zakupu i webhookiem.
import { isSubscriptionLockFailure, withSalonSubscriptionLock } from "@/lib/subscription-locks";
import { isPilotRunning } from "@/lib/subscription-predicates";

/**
 * Oznaczenie pilotażu salonu przez administratora platformy (`ADMIN_EMAILS`).
 * Salon pilotażowy ma w okresie próbnym zakres Pro i pełne AI planu Pro
 * (`resolveSalonAccess` → `SalonAccess.pilot` → `planScopeFor` / `aiPlanSlugFor`).
 *
 * Te same warunki co przedłużenie okresu próbnego (`lockTrialRowInTx`):
 * bieżący wiersz `trialing` (także po terminie bez zakupu), bez prawdziwej
 * subskrypcji Stripe; salon po zakupie → 409 NOT_IN_TRIAL, Stripe → 409
 * STRIPE_MANAGED, salon demonstracyjny → 409 DEMO_SALON.
 *
 * Włączenie (`enabled: true`, jeden zapis):
 * - administrator włącza pilotaż dopiero po akceptacji warunków przez salon
 *   (e-mail) i podaje dzień tej akceptacji (`acceptedOn`);
 * - `pilot_ends_at` = koniec dnia (Warszawa) dziś + 2 miesiące (`pilotEndsAtFrom`);
 * - `trial_ends_at` = późniejsza z dat: obecna i `pilot_ends_at` — okres
 *   próbny trwa co najmniej do końca pilotażu i nigdy się nie skraca;
 * - `pilot_set_at` = teraz, `pilot_set_by` = id konta administratora,
 *   `pilot_accepted_on` = dzień akceptacji;
 * - pilotaż przysługuje salonowi raz: ślad włączenia (`pilot_set_at`) na
 *   którymkolwiek wierszu subskrypcji salonu (trwający, wyłączony, po terminie,
 *   na starszym anulowanym wierszu) → 409 PILOT_ALREADY_USED. Inaczej
 *   wyłączenie i ponowne włączenie dawałoby nowe 2 miesiące i dłuższy okres
 *   próbny bez decyzji właściciela platformy (przedłużenie to osobna decyzja).
 *
 * Wyłączenie (`enabled: false`) trwającego pilotażu: `pilot_ends_at` = teraz
 * — pilotaż przestaje działać od następnego żądania (`isPilotRunning`, koniec
 * wyłączny), a wiersz pamięta, kiedy się skończył (z tego liczy się później
 * okno rabatu po pilotażu). Okresu próbnego nie skraca (salon zostaje
 * w zakresie Pro do `trial_ends_at`). `pilot_set_*` i `pilot_accepted_on`
 * zostają. Pilotaż nietrwający (bez oznaczenia albo już zakończony) → 409 NOT_PILOT.
 *
 * Ślad: kolumny wiersza (kto, kiedy, dzień akceptacji) i log
 * `[Admin] Salon pilot set` / `[Admin] Salon pilot ended` z id konta
 * administratora, salonem, datami i powodem (bez e-maila i telefonu, pilnuje schemat).
 */

const CONFLICT = {
  notPilot: { code: "NOT_PILOT", error: "Pilotaż salonu nie trwa (nie był włączony albo już się zakończył)" },
  changed: { code: "PILOT_NOT_CHANGED", error: "Stan subskrypcji zmienił się w trakcie zapisu. Odśwież listę" },
  demo: { code: DEMO_SALON_CODE, error: "Salon demonstracyjny ma stały okres próbny, zmiana jest wyłączona" },
} as const;

function fail(status: number, body: { error: string; code?: string }) {
  return { response: NextResponse.json({ success: false, ...body }, { status }) } as const;
}

/** Odmowa „pilotaż już wykorzystany” z dniem (Warszawa) wcześniejszego włączenia. */
function pilotAlreadyUsed(setAt: Date) {
  const [y, m, d] = dayKeyInSalonZone(setAt).split("-");
  return {
    code: "PILOT_ALREADY_USED",
    error: `Salon wykorzystał już pilotaż (włączony ${d}.${m}.${y}). Pilotaż przysługuje raz; przedłużenie to osobna decyzja`,
  };
}

/**
 * Najnowszy ślad włączenia pilotażu na dowolnym wierszu subskrypcji salonu
 * (także anulowanym), pod blokadą salonu i w kontekście RLS tego salonu.
 */
async function latestPilotSetAtInTx(tx: DbTx, salonId: string): Promise<Date | null> {
  const [used] = await tx
    .select({ pilotSetAt: salonSubscriptions.pilotSetAt })
    .from(salonSubscriptions)
    .where(and(eq(salonSubscriptions.salonId, salonId), isNotNull(salonSubscriptions.pilotSetAt)))
    .orderBy(desc(salonSubscriptions.pilotSetAt))
    .limit(1);
  return used?.pilotSetAt ?? null;
}

function laterOf(a: Date | null, b: Date): Date {
  return a && a.getTime() > b.getTime() ? a : b;
}

/**
 * POST /api/admin/salon-pilot — `{ salonId, enabled: true, acceptedOn, reason }`
 * albo `{ salonId, enabled: false, reason }`.
 * 200 z nowym stanem wiersza (kształt pozycji `GET /api/admin/salon-plans`);
 * 400 złe dane; 401/403 nie administrator; 404 brak salonu albo bieżącej
 * subskrypcji; 409 patrz `CONFLICT` i `TRIAL_ROW_REFUSALS`; 503 blokada zajęta; 500 błąd bazy.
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
  const now = new Date();
  const parsed = parseBody(adminSalonPilotSchema(now), rawBody);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
  const input = parsed.data;
  const { salonId, reason } = input;

  if (isDemoSalon(salonId)) {
    return NextResponse.json({ success: false, ...CONFLICT.demo }, { status: 409 });
  }

  const adminUserId = authResult.user.id;

  try {
    let result;
    try {
      // Prawo do salonu spoza sesji daje wyłącznie requirePlatformAdmin() na
      // początku POST; forSalon (w helperze) ustawia kontekst RLS tego salonu.
      result = await withSalonSubscriptionLock(salonId, async (tx) => {
        const lock = await lockTrialRowInTx(tx, salonId);
        if (!lock.ok) return fail(lock.refusal.status, lock.refusal.body);
        const { salon, current } = lock;

        if (input.enabled) {
          const usedAt = await latestPilotSetAtInTx(tx, salonId);
          if (usedAt) return fail(409, pilotAlreadyUsed(usedAt));
          const pilotEndsAt = pilotEndsAtFrom(now);
          const trialEndsAt = laterOf(current.trialEndsAt, pilotEndsAt);
          // Warunek w zapisie: wiersz nadal bez oznaczenia i bez śladu (obrona w głąb obok FOR UPDATE).
          const [written] = await tx
            .update(salonSubscriptions)
            .set({
              pilotEndsAt,
              pilotSetAt: now,
              pilotSetBy: adminUserId,
              pilotAcceptedOn: input.acceptedOn,
              trialEndsAt,
            })
            .where(
              trialRowWriteCondition(
                salonId,
                current,
                and(isNull(salonSubscriptions.pilotEndsAt), isNull(salonSubscriptions.pilotSetAt))
              )
            )
            .returning({ id: salonSubscriptions.id });
          if (!written) return fail(409, CONFLICT.changed);
          const entry = await trialEntryInTx(tx, salon, current, { trialEndsAt, pilotEndsAt });
          return {
            entry,
            log: {
              message: "[Admin] Salon pilot set",
              context: {
                pilotEndsAt: pilotEndsAt.toISOString(),
                acceptedOn: input.acceptedOn,
                trialFrom: current.trialEndsAt ? current.trialEndsAt.toISOString() : null,
                trialTo: trialEndsAt.toISOString(),
              },
            },
          } as const;
        }

        const plannedEndsAt = current.pilotEndsAt;
        if (plannedEndsAt === null || !isPilotRunning(plannedEndsAt, now)) return fail(409, CONFLICT.notPilot);
        // Koniec = teraz, nie NULL: pilotaż przestaje działać, a zostaje data końca.
        const [written] = await tx
          .update(salonSubscriptions)
          .set({ pilotEndsAt: now })
          .where(trialRowWriteCondition(salonId, current, gt(salonSubscriptions.pilotEndsAt, now)))
          .returning({ id: salonSubscriptions.id });
        if (!written) return fail(409, CONFLICT.changed);
        const entry = await trialEntryInTx(tx, salon, current, { trialEndsAt: current.trialEndsAt, pilotEndsAt: now });
        return {
          entry,
          log: {
            message: "[Admin] Salon pilot ended",
            context: { plannedEndsAt: plannedEndsAt.toISOString(), pilotEndsAt: now.toISOString() },
          },
        } as const;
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
    logger.info(result.log.message, { salonId, adminUserId, ...result.log.context, reason });

    return NextResponse.json({ success: true, data: result.entry });
  } catch (error) {
    logger.error("[Admin] Salon pilot change failed", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json({ success: false, error: "Nie udało się zmienić pilotażu" }, { status: 500 });
  }
}
