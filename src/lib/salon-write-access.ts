/**
 * Egzekwowanie trybu tylko do odczytu salonu (decyzja D2): każdy zapis danych
 * salonu i każda rezerwacja online przechodzi przez `requireWritableSalon`.
 * Bez pełnego dostępu wg subskrypcji (`getSalonAccess` → `mode !== "full"`:
 * okres próbny po terminie, subskrypcja anulowana po okresie, zaległa płatność
 * po okresie łaski, brak subskrypcji, błąd odczytu) trasa odpowiada 403
 * `SALON_READ_ONLY`.
 *
 * Wywołanie w trasie, zaraz po ustaleniu salonu (sesja, zasób albo salon
 * rezerwacji):
 *
 *   const salonReadOnly = await requireWritableSalon(salonId);
 *   if (salonReadOnly) return salonReadOnly;
 *
 * Strażnik `__tests__/lint/salon-write-access-guard.test.ts`: każda trasa
 * zapisu pod `src/app/api` woła tę funkcję albo stoi na jawnej liście
 * wyjątków z uzasadnieniem.
 *
 * Wąski wyjątek w trasie (lista `CONDITIONAL_GATES` strażnika): trasa woła
 * bramkę jak zwykle i dopiero przy odmowie przepuszcza jeden opisany przypadek
 * (np. `salonFullAccessEndedAt` — tylko wizyty umówione przed końcem pełnego
 * dostępu). Każdy inny zapis tej trasy dostaje odpowiedź bramki.
 */
import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import {
  SALON_READ_ONLY_CODE,
  salonReadOnlyMessage,
  type SalonReadOnlyBody,
  type SalonWriteAudience,
} from "@/lib/salon-read-only";
import { getSalonAccess, getSalonFullAccessEndedAt } from "@/lib/subscription";
import { SALON_ACCESS_UNAVAILABLE, type SalonAccess } from "@/lib/subscription-predicates";

/**
 * Stan dostępu salonu bez wyjątku: `getSalonAccess` nie rzuca, ale błąd
 * w nim (albo w jego zależnościach) też ma blokować zapis, a nie go przepuszczać.
 * Zapis jest dozwolony tylko przy `mode === "full"` — ta sama reguła
 * w `requireWritableSalon` i w bramce kreatora (`wizard-gate-server.ts`).
 */
export async function readSalonWriteAccess(salonId: string): Promise<SalonAccess> {
  try {
    return await getSalonAccess(salonId);
  } catch (error) {
    logger.error("Error checking salon write access", { error, salonId });
    return { ...SALON_ACCESS_UNAVAILABLE };
  }
}

/**
 * `null`, gdy salon ma pełny dostęp i zapis może iść dalej; inaczej gotowa
 * odpowiedź 403 `SALON_READ_ONLY` z polskim komunikatem dla `audience`
 * (`staff` — panel salonu, `public` — rezerwacja online gościa albo klientki).
 */
export async function requireWritableSalon(
  salonId: string,
  audience: SalonWriteAudience = "staff"
): Promise<NextResponse<SalonReadOnlyBody> | null> {
  const access = await readSalonWriteAccess(salonId);
  if (access.mode === "full") return null;

  logger.info("Salon write refused: read-only access", { salonId, state: access.state, audience });
  return NextResponse.json(
    { success: false, code: SALON_READ_ONLY_CODE, error: salonReadOnlyMessage(access.state, audience) },
    { status: 403 }
  );
}

/**
 * Chwila, w której salon w trybie tylko do odczytu stracił pełny dostęp
 * (koniec okresu próbnego, opłaconego okresu albo okresu łaski). `null`:
 * pełny dostęp, stan bez takiej daty (brak subskrypcji, błąd odczytu) albo
 * wyjątek przy odczycie — wąski wyjątek wtedy nie działa (fail-closed).
 */
export async function salonFullAccessEndedAt(salonId: string): Promise<Date | null> {
  try {
    return await getSalonFullAccessEndedAt(salonId);
  } catch (error) {
    logger.error("Error reading salon full access end", { error, salonId });
    return null;
  }
}

/**
 * Czy salon przyjmuje rezerwacje online (pełny dostęp wg subskrypcji). Błąd
 * odczytu → `false`. Strona salonu i rezerwacji chowa wtedy formularz;
 * odmowę przy zapisie i tak daje `requireWritableSalon`.
 */
export async function isOnlineBookingOpen(salonId: string): Promise<boolean> {
  return (await readSalonWriteAccess(salonId)).mode === "full";
}
