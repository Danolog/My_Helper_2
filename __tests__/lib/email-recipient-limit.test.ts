/**
 * Limit e-maili z formularzy publicznych na adres odbiorcy (PR #740, bezpieczeństwo e-maili).
 * Backend w pamięci (bez Upstash), czas przez sztuczny zegar.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  allowEmailToRecipient,
  normalizeRecipientEmail,
  RECIPIENT_DAILY_LIMIT,
  RECIPIENT_HOURLY_LIMIT,
  resetRecipientLimitsForTests,
} from "@/lib/email-recipient-limit";

const HOUR_MS = 60 * 60 * 1000;

async function attempts(email: string, n: number): Promise<boolean[]> {
  const out: boolean[] = [];
  for (let i = 0; i < n; i++) out.push(await allowEmailToRecipient(email));
  return out;
}

describe("normalizeRecipientEmail", () => {
  it.each([
    ["  Anna@Example.PL ", "anna@example.pl"],
    ["anna+bon1@example.pl", "anna@example.pl"],
    ["a.n.n.a+x@GoogleMail.com", "anna@gmail.com"],
    ["a.nna@example.pl", "a.nna@example.pl"],
    ["+tylko@example.pl", "+tylko@example.pl"],
    ["bez-malpy", "bez-malpy"],
  ])("%s → %s", (raw, normalized) => {
    expect(normalizeRecipientEmail(raw)).toBe(normalized);
  });
});

describe("allowEmailToRecipient", () => {
  beforeEach(() => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
    resetRecipientLimitsForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("3 wysyłki na godzinę, czwarta odrzucona; po godzinie znowu wolno", async () => {
    expect(RECIPIENT_HOURLY_LIMIT).toBe(3);
    expect(await attempts("anna@example.pl", 4)).toEqual([true, true, true, false]);
    vi.advanceTimersByTime(HOUR_MS + 1);
    expect(await allowEmailToRecipient("anna@example.pl")).toBe(true);
  });

  it("warianty tej samej skrzynki dzielą licznik; inny adres ma własny", async () => {
    expect(await allowEmailToRecipient("anna@gmail.com")).toBe(true);
    expect(await allowEmailToRecipient("A.nna+1@gmail.com")).toBe(true);
    expect(await allowEmailToRecipient(" ANNA+2@googlemail.com")).toBe(true);
    expect(await allowEmailToRecipient("anna+3@gmail.com")).toBe(false);
    expect(await allowEmailToRecipient("ola@gmail.com")).toBe(true);
  });

  it("10 wysyłek na dobę; odmowy godzinowe nie zużywają doby", async () => {
    expect(RECIPIENT_DAILY_LIMIT).toBe(10);
    const results: boolean[] = [];
    for (let hour = 0; hour < 4; hour++) {
      // 5 prób na godzinę: 3 przechodzą limit godzinowy, 2 odmowy nie liczą się do doby.
      results.push(...(await attempts("anna@example.pl", 5)));
      vi.advanceTimersByTime(HOUR_MS + 1);
    }
    expect(results.filter(Boolean)).toHaveLength(RECIPIENT_DAILY_LIMIT);
    // Godzina 4: trzecia wysyłka godziny byłaby 11. w dobie.
    expect(results.slice(15)).toEqual([true, false, false, false, false]);
    expect(await allowEmailToRecipient("anna@example.pl")).toBe(false);
    vi.advanceTimersByTime(24 * HOUR_MS);
    expect(await allowEmailToRecipient("anna@example.pl")).toBe(true);
  });
});
