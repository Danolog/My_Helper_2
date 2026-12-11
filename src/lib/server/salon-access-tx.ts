import { desc, eq } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { salonSubscriptions, subscriptionPlans } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";
import {
  SALON_ACCESS_UNAVAILABLE,
  pickSalonAccessRow,
  resolveSalonAccess,
  type SalonAccess,
  type SalonSubscriptionAccessRow,
} from "@/lib/subscription-predicates";

/** Wiersz subskrypcji salonu z nazwą planu, z którego liczy się dostęp. */
export type SalonAccessRow = SalonSubscriptionAccessRow & { planName: string };

/**
 * Zapytanie o wszystkie wiersze subskrypcji salonu z planem, od najnowszego (przy tym samym
 * `createdAt` decyduje `id`, malejąco). Biegnie w podanej transakcji; jedno źródło dla
 * `readSalonAccess` (src/lib/subscription.ts, własna transakcja) i `readSalonAccessInTx`.
 */
export function selectSalonAccessRows(tx: DbTx, salonId: string): Promise<SalonAccessRow[]> {
  return tx
    .select({
      planSlug: subscriptionPlans.slug,
      planName: subscriptionPlans.name,
      status: salonSubscriptions.status,
      trialEndsAt: salonSubscriptions.trialEndsAt,
      currentPeriodStart: salonSubscriptions.currentPeriodStart,
      currentPeriodEnd: salonSubscriptions.currentPeriodEnd,
      createdAt: salonSubscriptions.createdAt,
      pilotEndsAt: salonSubscriptions.pilotEndsAt,
    })
    .from(salonSubscriptions)
    .innerJoin(subscriptionPlans, eq(salonSubscriptions.planId, subscriptionPlans.id))
    .where(eq(salonSubscriptions.salonId, salonId))
    .orderBy(desc(salonSubscriptions.createdAt), desc(salonSubscriptions.id));
}

/**
 * Dostęp salonu (`resolveSalonAccess`, te same reguły co `getSalonAccess`) odczytany w transakcji
 * wołającego, bez drugiego połączenia z puli. Wołający trzyma już transakcję `forSalon(salonId)`
 * tego samego salonu (RLS). Odczyt idzie w punkcie zapisu (savepoint), więc jego błąd nie psuje
 * transakcji wołającego. Błąd odczytu → `unavailable` (tryb tylko do odczytu), bez wyjątku:
 * brak pełnego dostępu, czyli odmowa (fail-closed).
 */
export async function readSalonAccessInTx(tx: DbTx, salonId: string): Promise<SalonAccess> {
  try {
    const rows = await tx.transaction((sp) => selectSalonAccessRows(sp, salonId));
    if (pickSalonAccessRow(rows)?.status === "trialing" && !pickSalonAccessRow(rows)?.trialEndsAt) {
      // Stan niespójny (każdy trial ma datę końca) — widoczny w logach.
      logger.warn("Trialing subscription without trial end date", { salonId });
    }
    return resolveSalonAccess(rows, new Date());
  } catch (error) {
    logger.error("Error reading salon subscription access in transaction", { error, salonId });
    return { ...SALON_ACCESS_UNAVAILABLE };
  }
}
