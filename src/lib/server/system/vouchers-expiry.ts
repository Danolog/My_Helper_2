/**
 * Wyjście systemowe (PR bony B2): zamówienia bonów bez potwierdzonej wpłaty starsze niż
 * `VOUCHER_ORDER_EXPIRY_HOURS` (72 h) we wszystkich salonach. Cron nie ma sesji ani salonu,
 * więc listy czyta pula systemowa.
 *
 * Dwa odczyty, bo przebieg pomija salony tylko do odczytu (dostęp liczy aplikacja, nie SQL):
 * 1. `findSalonsWithExpiredVoucherOrders`: salony z przeterminowanymi zamówieniami i ich liczba;
 * 2. `findExpiredVoucherOrders(salonIds)`: zamówienia tylko wskazanych salonów (pełny dostęp),
 *    z limitem liczonym po tym filtrze. Gdyby limit obejmował wszystkie salony, najstarsze
 *    zamówienia salonów tylko do odczytu (które nie wygasają) zajmowałyby go w każdym przebiegu
 *    i salony z pełnym dostępem nie dostawałyby wygaśnięć (recenzja PR #743, zmiana 1).
 *
 * Tylko odczyt: id bonu, id salonu i liczby, bez danych kupującej. Wygaśnięcie każdego bonu robi
 * `expireVoucherOrder` przez `forSalon(salonId)` (rola aplikacji, RLS salonu), z ponownym
 * sprawdzeniem stanu i wieku po zablokowaniu wiersza. Bon opłacony między odczytem listy a jego
 * wygaśnięciem zostaje więc aktywny (warunek Ethana, PR #740 pkt 1).
 *
 * Skutek trasy, która woła te wyjścia, jest nieodwracalny w wielu salonach (anulowanie zamówień),
 * więc ich importerzy są na liście DOKŁADNIE migawki L7.
 */
import { and, asc, eq, inArray, lt, min, sql } from "drizzle-orm";
import { vouchers } from "@/lib/schema";
import { VOUCHER_ORDER_EXPIRY_HOURS } from "@/lib/vouchers/sale-texts";
import { dbSystem } from "./db-system";

/** Ile zamówień najwyżej bierze jeden przebieg; reszta czeka na kolejny (cron co godzinę). */
const VOUCHER_EXPIRY_BATCH_LIMIT = 200;

export interface ExpiredVoucherOrderRef {
  salonId: string;
  voucherId: string;
}

export interface SalonExpiredVoucherOrders {
  salonId: string;
  /** Liczba zamówień salonu do wygaszenia (wszystkie, bez limitu przebiegu). */
  count: number;
}

/** Zamówienie `pending_payment` złożone ponad 72 h temu (zegar bazy). */
function expiredOrderCondition() {
  return and(
    eq(vouchers.status, "pending_payment"),
    lt(vouchers.orderedAt, sql`now() - make_interval(hours => ${VOUCHER_ORDER_EXPIRY_HOURS}::int)`)
  );
}

/** Salony z przeterminowanymi zamówieniami (salon z najstarszym zamówieniem pierwszy). */
export async function findSalonsWithExpiredVoucherOrders(): Promise<SalonExpiredVoucherOrders[]> {
  return dbSystem
    .select({ salonId: vouchers.salonId, count: sql<number>`count(*)::int` })
    .from(vouchers)
    .where(expiredOrderCondition())
    .groupBy(vouchers.salonId)
    .orderBy(asc(min(vouchers.orderedAt)));
}

/**
 * Przeterminowane zamówienia tylko podanych salonów, najstarsze pierwsze, najwyżej `limit`.
 * Pusta lista salonów → pusta lista bez zapytania. `limit` inny niż domyślny tylko w testach.
 */
export async function findExpiredVoucherOrders(
  salonIds: readonly string[],
  limit: number = VOUCHER_EXPIRY_BATCH_LIMIT
): Promise<ExpiredVoucherOrderRef[]> {
  if (salonIds.length === 0) return [];
  return dbSystem
    .select({ salonId: vouchers.salonId, voucherId: vouchers.id })
    .from(vouchers)
    .where(and(expiredOrderCondition(), inArray(vouchers.salonId, [...salonIds])))
    .orderBy(asc(vouchers.orderedAt))
    .limit(limit);
}
