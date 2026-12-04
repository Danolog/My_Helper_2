/**
 * Setup testów na prawdziwym Postgresie (`vitest.pg.config.ts`): domyślnie
 * salon ma pełny dostęp wg subskrypcji (tryb tylko do odczytu, decyzja D2).
 *
 * Salony z testów pg nie mają wierszy `salon_subscriptions`, więc prawdziwa
 * bramka `requireWritableSalon` odmówiłaby każdego zapisu (stan `none`).
 * Prawdziwą bramkę na bazie sprawdza `salon-read-only-booking.pg.test.ts`
 * własnym `vi.mock("@/lib/salon-write-access", …)`, który wygrywa z tym.
 */
import { vi } from "vitest";

vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
}));
