/**
 * Liczby dni paska okresu próbnego w panelu subskrypcji (trialDayCounts).
 *
 * Błąd z testu właściciela (03.12): okres 3–17 grudnia pokazywał „0 z 15 dni”.
 * `createdAt` nadaje baza na początku transakcji, a `trialEndsAt` liczy
 * aplikacja kilka milisekund później jako „teraz + 14 dni”, więc różnica jest
 * odrobinę dłuższa niż 14 dni i zaokrąglenie w górę dawało 15.
 */
import { describe, expect, it } from "vitest";
import { trialDayCounts } from "@/app/dashboard/subscription/_types";
import { TRIAL_DAYS } from "@/lib/constants";

const DAY_MS = 24 * 60 * 60 * 1000;
const CREATED = new Date("2026-12-03T09:15:00.000Z");
/** Koniec liczony przez aplikację chwilę po `now()` bazy. */
const ENDS = new Date(CREATED.getTime() + TRIAL_DAYS * DAY_MS + 37);

function counts(now: Date, ends: Date = ENDS) {
  return trialDayCounts(CREATED.toISOString(), ends.toISOString(), now);
}

describe("trialDayCounts", () => {
  it("okres próbny ma 14 dni (TRIAL_DAYS)", () => {
    expect(TRIAL_DAYS).toBe(14);
  });

  it("zaraz po założeniu, z przesunięciem o milisekundy: 0 z 14 dni, zostało 14", () => {
    expect(counts(new Date(CREATED.getTime() + 500))).toEqual({
      daysRemaining: 14,
      totalDays: 14,
      usedDays: 0,
    });
  });

  it("dzień po założeniu: 1 z 14 dni, zostało 13", () => {
    expect(counts(new Date(CREATED.getTime() + DAY_MS + 1000))).toEqual({
      daysRemaining: 13,
      totalDays: 14,
      usedDays: 1,
    });
  });

  it("przesunięcie w drugą stronę (koniec o milisekundy krótszy): nadal 14 dni", () => {
    const ends = new Date(CREATED.getTime() + TRIAL_DAYS * DAY_MS - 37);
    expect(counts(new Date(CREATED.getTime() + 500), ends).totalDays).toBe(14);
  });

  it("po terminie: 14 z 14 dni, zostało 0 (bez wartości ujemnych)", () => {
    expect(counts(new Date(ENDS.getTime() + 3 * DAY_MS))).toEqual({
      daysRemaining: 0,
      totalDays: 14,
      usedDays: 14,
    });
  });

  it("indywidualna data końca (przedłużony okres 30 dni): 30 dni łącznie", () => {
    const ends = new Date(CREATED.getTime() + 30 * DAY_MS);
    expect(counts(new Date(CREATED.getTime() + 10 * DAY_MS), ends)).toEqual({
      daysRemaining: 20,
      totalDays: 30,
      usedDays: 10,
    });
  });

  it("koniec przed początkiem (dane niespójne): długość nie mniejsza niż pozostałe dni, wykorzystane ≥ 0", () => {
    const now = new Date(CREATED.getTime() - 5 * DAY_MS);
    const result = counts(now, new Date(CREATED.getTime() + 2 * DAY_MS));
    expect(result.totalDays).toBeGreaterThanOrEqual(result.daysRemaining);
    expect(result.usedDays).toBeGreaterThanOrEqual(0);
  });

  it("ten sam początek i koniec: co najmniej 1 dzień (bez dzielenia przez zero)", () => {
    const result = counts(new Date(CREATED.getTime() + DAY_MS), CREATED);
    expect(result).toEqual({ daysRemaining: 0, totalDays: 1, usedDays: 1 });
  });
});
