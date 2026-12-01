/**
 * Publiczne okno dat wolnych terminów: od dziś do dziś + 90 dni w strefie salonu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isWithinPublicSlotsWindow,
  PUBLIC_SLOTS_MAX_DAYS_AHEAD,
  PUBLIC_SLOTS_WINDOW_ERROR,
  publicSlotsWindow,
} from "@/lib/public-slots-window";

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("publicSlotsWindow", () => {
  it("od dziś do dziś + 90 dni", () => {
    expect(PUBLIC_SLOTS_MAX_DAYS_AHEAD).toBe(90);
    expect(publicSlotsWindow(new Date("2026-12-01T10:00:00Z"))).toEqual({ from: "2026-12-01", to: "2027-03-01" });
  });

  it("dziś w strefie salonu, nie procesu (23:30Z = już jutro w Warszawie)", () => {
    expect(publicSlotsWindow(new Date("2026-12-01T23:30:00Z")).from).toBe("2026-12-02");
  });

  it("domyślnie bieżąca chwila", () => {
    expect(publicSlotsWindow().from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("komunikat po polsku z liczbą dni", () => {
    expect(PUBLIC_SLOTS_WINDOW_ERROR).toBe("Wolne terminy można sprawdzić od dziś do 90 dni naprzód");
  });
});

describe("isWithinPublicSlotsWindow", () => {
  const now = new Date("2026-12-01T10:00:00Z");

  it.each([
    ["2026-12-01", true],
    ["2027-03-01", true],
    ["2026-11-30", false],
    ["2027-03-02", false],
  ])("%s → %s", (dayKey, expected) => {
    expect(isWithinPublicSlotsWindow(dayKey, now)).toBe(expected);
  });
});
