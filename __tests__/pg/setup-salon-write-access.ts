/**
 * Setup testów na prawdziwym Postgresie (`vitest.pg.config.ts`): domyślnie
 * salon ma pełny dostęp wg subskrypcji (tryb tylko do odczytu, decyzja D2).
 *
 * Salony z testów pg nie mają wierszy `salon_subscriptions`, więc prawdziwa
 * bramka `requireWritableSalon` odmówiłaby każdego zapisu (stan `none`).
 * Prawdziwą bramkę na bazie sprawdza `salon-read-only-booking.pg.test.ts`
 * własnym `vi.mock("@/lib/salon-write-access", …)`, który wygrywa z tym.
 * Atrapa wspólna z setupem testów jednostkowych (`../salon-write-access-full-mock.ts`).
 */
import { vi } from "vitest";

vi.mock("@/lib/salon-write-access", async () =>
  (await import("../salon-write-access-full-mock")).salonWriteAccessFullMock()
);
