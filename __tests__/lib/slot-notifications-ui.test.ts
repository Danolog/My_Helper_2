// @vitest-environment node
/**
 * Teksty powiadomień o okienkach w panelu: wynik wysyłki dla personelu,
 * ostrzeżenie „numer na karcie zmieniony po zgodzie” w rejestrze zgód
 * i flaga SLOT_NOTIFICATIONS.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { contactChangedNote, type ConsentEntry } from "@/components/clients/client-consent-registry";
import { slotNotifyResultText } from "@/components/slot-announcements/slot-announcements-screen";
import { isSlotNotificationsOn, SLOT_NOTIFICATIONS_ON_VALUE } from "@/lib/features";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isSlotNotificationsOn", () => {
  it("dokładnie \"on\" razem z SLOT_ANNOUNCEMENTS", () => {
    expect(SLOT_NOTIFICATIONS_ON_VALUE).toBe("on");
    vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
    vi.stubEnv("SLOT_NOTIFICATIONS", "on");
    expect(isSlotNotificationsOn()).toBe(true);
  });

  it.each([
    ["on", ""],
    ["on", "ON"],
    ["on", "true"],
    ["", "on"],
    ["off", "on"],
  ])("SLOT_ANNOUNCEMENTS=%j, SLOT_NOTIFICATIONS=%j → wyłączona", (announcements, notifications) => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", announcements);
    vi.stubEnv("SLOT_NOTIFICATIONS", notifications);
    expect(isSlotNotificationsOn()).toBe(false);
  });
});

describe("slotNotifyResultText", () => {
  it("nikt nie czeka", () => {
    expect(slotNotifyResultText({ candidates: 0, sent: 0, skippedNoConsent: 0, skippedLimit: 0, failed: 0, skippedQuietHours: 0 })).toBe(
      "Nikt nie czeka na ten termin — nie wysłano wiadomości."
    );
  });

  it("same niezerowe pozycje", () => {
    expect(slotNotifyResultText({ candidates: 5, sent: 2, skippedNoConsent: 2, skippedLimit: 1, failed: 0, skippedQuietHours: 0 })).toBe(
      "Wysłano: 2, bez zgody: 2, limit wiadomości wykorzystany: 1."
    );
    expect(slotNotifyResultText({ candidates: 1, sent: 0, skippedNoConsent: 0, skippedLimit: 0, failed: 1, skippedQuietHours: 0 })).toBe(
      "Wysłano: 0, nie doszło: 1."
    );
  });

  it("wysyłka przerwana przez ciszę 21:00 → liczba wstrzymanych", () => {
    expect(slotNotifyResultText({ candidates: 4, sent: 1, skippedNoConsent: 0, skippedLimit: 0, failed: 0, skippedQuietHours: 3 })).toBe(
      "Wysłano: 1, wstrzymane o 21:00: 3."
    );
  });
});

describe("contactChangedNote", () => {
  const NOW = new Date("2026-12-05T12:00:00Z");
  const base: ConsentEntry = {
    id: "c1",
    purpose: "okienka",
    channel: "sms",
    source: "rezerwacja",
    contentVersion: "okienka.zgoda.v1",
    grantedAt: "2026-12-01T12:00:00Z",
    confirmedAt: "2026-12-01T12:05:00Z",
    confirmedVia: "sms",
    withdrawnAt: null,
    withdrawnSource: null,
    contactMatchesCard: false,
  };

  it("aktywna zgoda, numer zmieniony → ostrzeżenie o numerze", () => {
    expect(contactChangedNote(base, NOW)).toMatch(/^Numer na karcie zmieniony po zgodzie/);
  });

  it("e-mail → ostrzeżenie o adresie", () => {
    expect(contactChangedNote({ ...base, channel: "email" }, NOW)).toMatch(/^Adres e-mail na karcie zmieniony po zgodzie/);
  });

  it.each([
    ["kontakt zgodny", { contactMatchesCard: true }],
    ["cel bez kanału", { contactMatchesCard: null, channel: null }],
    ["zgoda wycofana", { withdrawnAt: "2026-12-02T12:00:00Z" }],
    ["zgoda niepotwierdzona", { confirmedAt: null, confirmedVia: null }],
  ])("%s → bez ostrzeżenia", (_label, patch) => {
    expect(contactChangedNote({ ...base, ...patch }, NOW)).toBeNull();
  });

  it("starsza odpowiedź bez pola → bez ostrzeżenia", () => {
    const { contactMatchesCard: _omitted, ...legacy } = base;
    expect(contactChangedNote(legacy, NOW)).toBeNull();
  });
});
