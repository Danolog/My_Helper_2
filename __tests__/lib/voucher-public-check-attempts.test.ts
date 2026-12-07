/**
 * Limit prób publicznego podglądu salda („mam bon”): każda próba liczona atomowo (checkAsync),
 * licznik IP przed licznikiem salonu. Backend w pamięci (bez Upstash).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import {
  VOUCHER_PUBLIC_CHECK_IP_LIMIT,
  VOUCHER_PUBLIC_CHECK_SALON_LIMIT,
  consumePublicVoucherCheckIpAttempt,
  consumePublicVoucherCheckSalonAttempt,
  resetVoucherCodeAttemptsForTests,
} from "@/lib/server/voucher-code-attempts";

beforeEach(() => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  resetVoucherCodeAttemptsForTests();
});
afterEach(() => vi.unstubAllEnvs());

describe("publiczny limit prób kodu bonu", () => {
  it("IP: limit prób, potem odmowa z czasem do końca okna", async () => {
    for (let i = 0; i < VOUCHER_PUBLIC_CHECK_IP_LIMIT; i++) {
      expect(await consumePublicVoucherCheckIpAttempt("198.51.100.1")).toEqual({ allowed: true });
    }
    const blocked = await consumePublicVoucherCheckIpAttempt("198.51.100.1");
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterMs).toBeGreaterThan(0);
      expect(blocked.retryAfterMs).toBeLessThanOrEqual(15 * 60_000);
    }
    // Inny adres ma własny licznik.
    expect(await consumePublicVoucherCheckIpAttempt("198.51.100.2")).toEqual({ allowed: true });
  });

  it("IP: 3 × limit równoległych prób → dokładnie limit przepuszczonych", async () => {
    const results = await Promise.all(
      Array.from({ length: VOUCHER_PUBLIC_CHECK_IP_LIMIT * 3 }, () => consumePublicVoucherCheckIpAttempt("198.51.100.3"))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(VOUCHER_PUBLIC_CHECK_IP_LIMIT);
  });

  it("salon: próg produkcyjny to dokładnie 1000 (zmiana w którąkolwiek stronę = decyzja CTO)", () => {
    expect(VOUCHER_PUBLIC_CHECK_SALON_LIMIT).toBe(1000);
  });

  it("salon: limit niezależny od adresów; inny salon ma własny licznik", async () => {
    const results = await Promise.all(
      Array.from({ length: VOUCHER_PUBLIC_CHECK_SALON_LIMIT + 5 }, () => consumePublicVoucherCheckSalonAttempt("salon-a"))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(VOUCHER_PUBLIC_CHECK_SALON_LIMIT);
    expect(await consumePublicVoucherCheckSalonAttempt("salon-b")).toEqual({ allowed: true });
  });
});
