/**
 * Wyjście systemowe (PR bony B2): lista zamówień bonów bez potwierdzonej wpłaty starszych niż
 * `VOUCHER_ORDER_EXPIRY_HOURS` (72 h) we wszystkich salonach. Cron nie ma sesji ani salonu,
 * więc samą listę czyta pula systemowa.
 *
 * Tylko odczyt: zwraca id bonu i id salonu, bez danych kupującej. Wygaśnięcie każdego bonu robi
 * `expireVoucherOrder` przez `forSalon(salonId)` (rola aplikacji, RLS salonu), z ponownym
 * sprawdzeniem stanu i wieku po zablokowaniu wiersza. Bon opłacony między odczytem listy a jego
 * wygaśnięciem zostaje więc aktywny (warunek Ethana, PR #740 pkt 1).
 *
 * Skutek trasy, która woła to wyjście, jest nieodwracalny w wielu salonach (anulowanie zamówień),
 * więc jej importerzy są na liście DOKŁADNIE migawki L7.
 */
import { and, asc, eq, lt, sql } from "drizzle-orm";
import { vouchers } from "@/lib/schema";
import { VOUCHER_ORDER_EXPIRY_HOURS } from "@/lib/vouchers/sale-texts";
import { dbSystem } from "./db-system";

/** Ile zamówień najwyżej bierze jeden przebieg; reszta czeka na kolejny (cron co godzinę). */
const VOUCHER_EXPIRY_BATCH_LIMIT = 200;

export interface ExpiredVoucherOrderRef {
  salonId: string;
  voucherId: string;
}

/** Zamówienia `pending_payment` złożone ponad 72 h temu (zegar bazy), najstarsze pierwsze. */
export async function findExpiredVoucherOrders(): Promise<ExpiredVoucherOrderRef[]> {
  return dbSystem
    .select({ salonId: vouchers.salonId, voucherId: vouchers.id })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.status, "pending_payment"),
        lt(vouchers.orderedAt, sql`now() - make_interval(hours => ${VOUCHER_ORDER_EXPIRY_HOURS}::int)`)
      )
    )
    .orderBy(asc(vouchers.orderedAt))
    .limit(VOUCHER_EXPIRY_BATCH_LIMIT);
}
