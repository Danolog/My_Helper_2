/**
 * Wspólna atrapa `@/lib/salon-write-access` dla plików setup testów
 * (`__tests__/setup.ts` — jednostkowe, `__tests__/pg/setup-salon-write-access.ts` — pg):
 * domyślnie salon ma pełny dostęp wg subskrypcji (tryb tylko do odczytu, decyzja D2),
 * bo salony z testów nie mają wierszy `salon_subscriptions`.
 *
 * Atrapa ma KAŻDY eksport modułu. Brak eksportu nie daje błędu przy imporcie, tylko
 * wyjątek vitest przy pierwszym wywołaniu — kod, który go woła, pada w środku przebiegu
 * (cron przypomnień SMS kończył się 500 na `readSalonWriteAccess`). Komplet pilnuje
 * `__tests__/lib/salon-write-access-test-mock.test.ts`.
 *
 * Prawdziwą bramkę sprawdzają testy z własnym `vi.mock("@/lib/salon-write-access", …)`,
 * który wygrywa z setupem, oraz `__tests__/lib/salon-write-access.test.ts` (vi.importActual).
 */
import { vi } from "vitest";
import type * as SalonWriteAccess from "@/lib/salon-write-access";
import type { SalonAccess } from "@/lib/subscription-predicates";

/** Pełny dostęp bez planu i terminu — stan, który atrapa zwraca dla każdego salonu. */
export const FULL_SALON_ACCESS: SalonAccess = { state: "active", mode: "full", planSlug: null, until: null, pilot: false };

/**
 * Pełny dostęp na planie Pro — domyślny stan salonów w testach pg
 * (`__tests__/pg/setup-salon-write-access.ts`). Przy włączonych planach salon
 * bez planu ma zakres Basic, a testy pg sprawdzają pełny produkt (magazyn,
 * pakiety, kody rabatowe, moduły) — jak salon testowy E2E na Pro. Zakres Basic
 * na bazie sprawdzają pliki z własną atrapą (`employee-limit`, `reception-not-bookable`).
 */
export const FULL_PRO_SALON_ACCESS: SalonAccess = { ...FULL_SALON_ACCESS, planSlug: "pro" };

/** Moduł atrapy: wszystkie eksporty `@/lib/salon-write-access`, każdy przepuszcza salon. */
export function salonWriteAccessFullMock(access: SalonAccess = FULL_SALON_ACCESS): typeof SalonWriteAccess {
  return {
    readSalonWriteAccess: vi.fn(async () => ({ ...access })),
    requireWritableSalon: vi.fn(async () => null),
    isOnlineBookingOpen: vi.fn(async () => true),
    salonFullAccessEndedAt: vi.fn(async () => null),
  };
}
