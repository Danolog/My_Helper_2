/**
 * Okna cronów przypomnień: górna granica to dokładnie czas przypomnienia
 * (60 min, 24 h przed wizytą), dolna łapie wizyty umówione później.
 * Obie granice włącznie, jak `gte`/`lte` w zapytaniu wyboru wizyt.
 */
import { describe, it, expect } from "vitest";
import { REMINDER_WINDOW_OFFSETS, reminderWindow, type ReminderWindowKind } from "@/lib/reminder-windows";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2026-12-07T10:00:00.000Z");

/** Ten sam warunek co zapytanie: start_time >= from AND start_time <= to. */
function picked(kind: ReminderWindowKind, startsInMs: number): boolean {
  const { from, to } = reminderWindow(kind, NOW);
  const start = NOW.getTime() + startsInMs;
  return start >= from.getTime() && start <= to.getTime();
}

describe("reminderWindow", () => {
  it("1h (SMS i push): now+30 min .. now+60 min", () => {
    for (const kind of ["sms1h", "push1h"] as const) {
      const { from, to } = reminderWindow(kind, NOW);
      expect(from.toISOString()).toBe("2026-12-07T10:30:00.000Z");
      expect(to.toISOString()).toBe("2026-12-07T11:00:00.000Z");
    }
  });

  it("24h: now+20 h .. now+24 h", () => {
    const { from, to } = reminderWindow("push24h", NOW);
    expect(from.toISOString()).toBe("2026-12-08T06:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-08T10:00:00.000Z");
  });

  it("nie zmienia przekazanej daty", () => {
    const now = new Date(NOW);
    reminderWindow("push24h", now);
    expect(now.getTime()).toBe(NOW.getTime());
  });

  it("stałe: górna granica to czas przypomnienia, dolna przed nią", () => {
    expect(REMINDER_WINDOW_OFFSETS.sms1h).toEqual({ fromMs: 30 * MIN, toMs: 60 * MIN });
    expect(REMINDER_WINDOW_OFFSETS.push1h).toEqual({ fromMs: 30 * MIN, toMs: 60 * MIN });
    expect(REMINDER_WINDOW_OFFSETS.push24h).toEqual({ fromMs: 20 * HOUR, toMs: 24 * HOUR });
  });

  describe.each(["sms1h", "push1h"] as const)("%s — granice", (kind) => {
    it("wizyta dokładnie za 60 min → wchodzi", () => expect(picked(kind, 60 * MIN)).toBe(true));
    it("wizyta za 61 min → jeszcze nie", () => expect(picked(kind, 61 * MIN)).toBe(false));
    it("wizyta za 60 min i 1 ms → jeszcze nie", () => expect(picked(kind, 60 * MIN + 1)).toBe(false));
    it("wizyta za 55 min (cron co 5 min) → wchodzi", () => expect(picked(kind, 55 * MIN)).toBe(true));
    it("wizyta dokładnie za 30 min → wchodzi", () => expect(picked(kind, 30 * MIN)).toBe(true));
    it("wizyta za 29 min → poza oknem", () => expect(picked(kind, 29 * MIN)).toBe(false));
    it("wizyta za 90 min (dawne okno) → poza oknem", () => expect(picked(kind, 90 * MIN)).toBe(false));
  });

  describe("push24h — granice", () => {
    it("wizyta dokładnie za 24 h → wchodzi", () => expect(picked("push24h", 24 * HOUR)).toBe(true));
    it("wizyta za 24 h i 1 min → jeszcze nie", () => expect(picked("push24h", 24 * HOUR + MIN)).toBe(false));
    it("wizyta za 23,5 h (cron co 30 min) → wchodzi", () => expect(picked("push24h", 23.5 * HOUR)).toBe(true));
    it("wizyta dokładnie za 20 h → wchodzi", () => expect(picked("push24h", 20 * HOUR)).toBe(true));
    it("wizyta za 19 h 59 min → poza oknem", () => expect(picked("push24h", 19 * HOUR + 59 * MIN)).toBe(false));
    it("wizyta za 27 h (dawne okno) → poza oknem", () => expect(picked("push24h", 27 * HOUR)).toBe(false));
  });
});
