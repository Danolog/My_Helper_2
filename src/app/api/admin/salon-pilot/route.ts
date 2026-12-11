import { NextResponse } from "next/server";
import { isNotNull, isNull } from "drizzle-orm";
import { adminSalonPilotSchema, pilotEndsAtFrom } from "@/lib/admin-salon-pilot";
import { parseBody } from "@/lib/api-validation";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
import { DEMO_SALON_CODE, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { salonSubscriptions } from "@/lib/schema";
import { lockTrialRowInTx, trialEntryInTx, trialRowWriteCondition } from "@/lib/server/admin-trial";
// Odczyt bieżącego wiersza i zapis pod blokadą salonu (jak przedłużenie okresu
// próbnego): bez przeplotu z potwierdzeniem zakupu i webhookiem.
import { isSubscriptionLockFailure, withSalonSubscriptionLock } from "@/lib/subscription-locks";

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
 * - wiersz z oznaczeniem (także po terminie) → 409 ALREADY_PILOT: przedłużenie
 *   pilotażu to osobna decyzja, najpierw wyłączenie.
 *
 * Wyłączenie (`enabled: false`): `pilot_ends_at` = NULL; od następnego
 * żądania tanie AI okresu próbnego. Okresu próbnego nie skraca (salon zostaje
 * w zakresie Pro do `trial_ends_at`). `pilot_set_*` i `pilot_accepted_on`
 * zostają jako ślad ostatniego włączenia. Wiersz bez oznaczenia → 409 NOT_PILOT.
 *
 * Ślad: kolumny wiersza (kto, kiedy, dzień akceptacji) i log
 * `[Admin] Salon pilot set` / `[Admin] Salon pilot cleared` z id konta
 * administratora, salonem, datami i powodem (bez e-maila i telefonu, pilnuje schemat).
 */

const CONFLICT = {
  alreadyPilot: {
    code: "ALREADY_PILOT",
    error: "Salon ma już oznaczenie pilotażu. Aby zmienić termin, najpierw wyłącz pilotaż",
  },
  notPilot: { code: "NOT_PILOT", error: "Salon nie ma oznaczenia pilotażu" },
  changed: { code: "PILOT_NOT_CHANGED", error: "Stan subskrypcji zmienił się w trakcie zapisu. Odśwież listę" },
  demo: { code: DEMO_SALON_CODE, error: "Salon demonstracyjny ma stały okres próbny, zmiana jest wyłączona" },
} as const;

function fail(status: number, body: { error: string; code?: string }) {
  return { response: NextResponse.json({ success: false, ...body }, { status }) } as const;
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
          if (current.pilotEndsAt !== null) return fail(409, CONFLICT.alreadyPilot);
          const pilotEndsAt = pilotEndsAtFrom(now);
          const trialEndsAt = laterOf(current.trialEndsAt, pilotEndsAt);
          // Warunek w zapisie: wiersz nadal bez oznaczenia (obrona w głąb obok FOR UPDATE).
          const [written] = await tx
            .update(salonSubscriptions)
            .set({
              pilotEndsAt,
              pilotSetAt: now,
              pilotSetBy: adminUserId,
              pilotAcceptedOn: input.acceptedOn,
              trialEndsAt,
            })
            .where(trialRowWriteCondition(salonId, current, isNull(salonSubscriptions.pilotEndsAt)))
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

        if (current.pilotEndsAt === null) return fail(409, CONFLICT.notPilot);
        const [written] = await tx
          .update(salonSubscriptions)
          .set({ pilotEndsAt: null })
          .where(trialRowWriteCondition(salonId, current, isNotNull(salonSubscriptions.pilotEndsAt)))
          .returning({ id: salonSubscriptions.id });
        if (!written) return fail(409, CONFLICT.changed);
        const entry = await trialEntryInTx(tx, salon, current, { trialEndsAt: current.trialEndsAt, pilotEndsAt: null });
        return {
          entry,
          log: {
            message: "[Admin] Salon pilot cleared",
            context: { pilotEndsAt: current.pilotEndsAt.toISOString() },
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
