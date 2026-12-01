/**
 * Powiadomienie klienta o przeniesieniu wizyty (`src/lib/appointment-reschedule-notification.ts`,
 * szablon SMS w `src/lib/sms.ts`, opis komunikatu w `src/lib/reschedule-notification-result.ts`).
 *
 * - Treść SMS i push: nazwa salonu, nowy dzień tygodnia, data i godzina w strefie
 *   Europe/Warsaw; SMS w GSM-7 (bez ogonków), push z polskimi znakami; nazwa
 *   wyglądająca na adres pominięta.
 * - Kiedy powiadamiać: zmiana startu albo pracownika, klient, status zaplanowany.
 * - Kanały: stany sent/skipped/failed (numer testowy i brak dostawcy SMS = skipped,
 *   brak konta lub subskrypcji = skipped), błąd nie wychodzi poza funkcję.
 * - Logi: bez numeru telefonu, e-maila i treści wiadomości.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  /** Kolejne wyniki tx.select: klient, salon, konto. */
  selectResults: [] as unknown[],
  sendSms: vi.fn(),
  sendPush: vi.fn(),
  frozen: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/server/repository", () => {
  const select = () => {
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit"]) chain[m] = () => chain;
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
      const next = h.selectResults.shift() ?? [];
      return next instanceof Error ? reject(next) : resolve(next);
    };
    return chain;
  };
  return { forSalon: () => ({ raw: (fn: (t: unknown) => unknown) => Promise.resolve().then(() => fn({ select })) }) };
});
vi.mock("@/lib/sms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sms")>();
  return { ...actual, sendAppointmentRescheduledSms: (...a: unknown[]) => h.sendSms(...a) };
});
vi.mock("@/lib/push", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/push")>();
  return { ...actual, sendPushNotification: (...a: unknown[]) => h.sendPush(...a) };
});
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isModuleFrozen: (...a: unknown[]) => h.frozen(...a) };
});
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import {
  buildAppointmentRescheduledPush,
  notifyClientAboutReschedule,
  rescheduledClientId,
} from "@/lib/appointment-reschedule-notification";
import {
  RESCHEDULE_NOTIFICATION_FAILED_TEXT,
  rescheduleNotificationDescription,
} from "@/lib/reschedule-notification-result";
import { buildAppointmentRescheduledSms, SMS_PROVIDER_UNAVAILABLE_ERROR, SMS_TEST_PHONE_ERROR } from "@/lib/sms";

const SALON = "11111111-1111-4111-8111-111111111111";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const PHONE = "+48600100200";
const EMAIL = "anna.klientka@example.com";
/** Wtorek 8 grudnia 2026, 14:30 w Warszawie (CET, UTC+1). */
const NEW_START = new Date("2026-12-08T13:30:00.000Z");

const INPUT = { salonId: SALON, appointmentId: APPOINTMENT, clientId: CLIENT, newStartTime: NEW_START };

beforeEach(() => {
  vi.clearAllMocks();
  h.selectResults = [];
  h.frozen.mockReturnValue(false);
  h.sendSms.mockResolvedValue({ success: true, notificationId: "n-1" });
  h.sendPush.mockResolvedValue({ success: true, sent: 1, failed: 0 });
});

/** Klient z telefonem i e-mailem, salon, konto ze zweryfikowanym e-mailem. */
function queueRecipient(client: Record<string, unknown> = { phone: PHONE, email: EMAIL }, account: unknown[] = [{ id: "u-1" }]) {
  h.selectResults = [[client], [{ name: "Studio Ania" }], account];
}

describe("treść wiadomości", () => {
  it("SMS: salon, dzień tygodnia, data i godzina w Europe/Warsaw, GSM-7", () => {
    expect(buildAppointmentRescheduledSms({ salonName: "Studio Ania", newStartTime: NEW_START })).toBe(
      "Zmiana terminu: Twoja wizyta w Studio Ania zostala przeniesiona na wtorek, 8 grudnia, godz. 14:30. " +
        "W razie pytan skontaktuj sie z salonem."
    );
  });

  it("SMS: polska nazwa salonu bez ogonków, godzina letnia (CEST)", () => {
    const summer = new Date("2026-07-01T07:05:00.000Z");
    expect(buildAppointmentRescheduledSms({ salonName: "Łódzka Róża", newStartTime: summer })).toContain(
      "w Lodzka Roza zostala przeniesiona na sroda, 1 lipca, godz. 09:05."
    );
  });

  it("SMS: nazwa wyglądająca na adres albo pusta → bez fragmentu salonu", () => {
    for (const salonName of ["uroda.pl", "", null]) {
      expect(buildAppointmentRescheduledSms({ salonName, newStartTime: NEW_START })).toMatch(
        /^Zmiana terminu: Twoja wizyta zostala przeniesiona na wtorek, 8 grudnia, godz\. 14:30\./
      );
    }
  });

  it("push: polskie znaki, salon, nowy termin", () => {
    expect(buildAppointmentRescheduledPush({ salonName: "Łódzka Róża", newStartTime: NEW_START })).toEqual({
      title: "Zmiana terminu wizyty",
      body: "Łódzka Róża: Twoja wizyta została przeniesiona na wtorek, 8 grudnia, godz. 14:30.",
    });
  });

  it("push: nazwa wyglądająca na adres → bez prefiksu salonu", () => {
    expect(buildAppointmentRescheduledPush({ salonName: "https://x.pl", newStartTime: NEW_START }).body).toBe(
      "Twoja wizyta została przeniesiona na wtorek, 8 grudnia, godz. 14:30."
    );
  });
});

describe("rescheduledClientId — kiedy powiadamiać", () => {
  const before = { startTime: new Date("2026-12-07T09:00:00Z"), employeeId: "e-1" };
  const after = (o: Record<string, unknown> = {}) => ({
    startTime: NEW_START,
    employeeId: "e-1",
    clientId: CLIENT,
    status: "scheduled",
    ...o,
  });

  it("nowy start → klient", () => expect(rescheduledClientId(before, after())).toBe(CLIENT));
  it("nowy pracownik przy tym samym starcie → klient", () =>
    expect(rescheduledClientId(before, after({ startTime: before.startTime, employeeId: "e-2" }))).toBe(CLIENT));
  it("wizyta potwierdzona → klient", () => expect(rescheduledClientId(before, after({ status: "confirmed" }))).toBe(CLIENT));
  it("start jako tekst ISO równy dacie → bez zmiany", () =>
    expect(rescheduledClientId(before, after({ startTime: before.startTime.toISOString() }))).toBeNull());
  it("bez klienta → null", () => expect(rescheduledClientId(before, after({ clientId: null }))).toBeNull());
  it.each(["cancelled", "completed", "no_show"])("status %s → null", (status) =>
    expect(rescheduledClientId(before, after({ status }))).toBeNull()
  );
});

describe("notifyClientAboutReschedule — kanały", () => {
  it("SMS i push wysłane → notified, argumenty bez zbędnych danych", async () => {
    queueRecipient();
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "sent" });

    expect(h.sendSms).toHaveBeenCalledWith({
      clientPhone: PHONE,
      salonName: "Studio Ania",
      newStartTime: NEW_START,
      salonId: SALON,
      clientId: CLIENT,
    });
    expect(h.sendPush).toHaveBeenCalledWith(
      "u-1",
      expect.objectContaining({
        title: "Zmiana terminu wizyty",
        body: "Studio Ania: Twoja wizyta została przeniesiona na wtorek, 8 grudnia, godz. 14:30.",
        tag: `appointment-rescheduled-${APPOINTMENT}`,
        salonId: SALON,
        clientId: CLIENT,
        data: expect.objectContaining({ url: `/appointments/${APPOINTMENT}` }),
      })
    );
  });

  it("brak dostawcy SMS na hostingu → sms skipped (bez wyjątku), push wysłany", async () => {
    queueRecipient();
    h.sendSms.mockResolvedValue({ success: false, error: SMS_PROVIDER_UNAVAILABLE_ERROR });
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: true, sms: "skipped", push: "sent" });
  });

  it("numer testowy → sms skipped", async () => {
    queueRecipient({ phone: PHONE, email: null });
    h.sendSms.mockResolvedValue({ success: false, error: SMS_TEST_PHONE_ERROR, skipped: "test_phone" });
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
  });

  it("odrzucony SMS → failed z logiem; rzucony błąd SMS → failed", async () => {
    queueRecipient({ phone: PHONE, email: null });
    h.sendSms.mockResolvedValue({ success: false, error: "Nie udało się wysłać SMS." });
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "failed", push: "skipped" });
    expect(h.logger.warn).toHaveBeenCalledWith("[Reschedule notification] SMS nie został przyjęty", {
      appointmentId: APPOINTMENT,
    });

    queueRecipient({ phone: PHONE, email: null });
    h.sendSms.mockRejectedValue(new Error("boom"));
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "failed", push: "skipped" });
  });

  it("klient bez telefonu i e-maila → oba skipped, bez wysyłki", async () => {
    h.selectResults = [[{ phone: null, email: null }], [{ name: "Studio Ania" }]];
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
    expect(h.sendSms).not.toHaveBeenCalled();
    expect(h.sendPush).not.toHaveBeenCalled();
  });

  it("brak konta ze zweryfikowanym e-mailem → push skipped", async () => {
    queueRecipient({ phone: PHONE, email: EMAIL }, []);
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "skipped" });
    expect(h.sendPush).not.toHaveBeenCalled();
  });

  it("brak subskrypcji push → skipped; inny błąd push → failed", async () => {
    queueRecipient({ phone: null, email: EMAIL });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 0, error: "No subscriptions" });
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });

    queueRecipient({ phone: null, email: EMAIL });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 2 });
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "failed" });
  });

  it("moduł push wyłączony → push skipped bez odczytu konta", async () => {
    h.frozen.mockReturnValue(true);
    h.selectResults = [[{ phone: PHONE, email: EMAIL }], [{ name: "Studio Ania" }]];
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "skipped" });
    expect(h.sendPush).not.toHaveBeenCalled();
  });

  it("klient usunięty z kartoteki → oba skipped", async () => {
    h.selectResults = [[]];
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
  });

  it("błąd odczytu klienta → oba failed, funkcja nie rzuca", async () => {
    h.selectResults = [new Error("connection reset")];
    await expect(notifyClientAboutReschedule(INPUT)).resolves.toEqual({ notified: false, sms: "failed", push: "failed" });
    expect(h.logger.error).toHaveBeenCalledWith(
      "[Reschedule notification] odczyt danych klienta nie powiódł się",
      expect.objectContaining({ appointmentId: APPOINTMENT })
    );
  });

  it("logi bez numeru, e-maila i treści wiadomości", async () => {
    queueRecipient();
    h.sendSms.mockResolvedValue({ success: false, error: "x" });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 1 });
    await notifyClientAboutReschedule(INPUT);

    const logged = JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);
    expect(logged).not.toContain(PHONE);
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain("Studio Ania");
    expect(h.logger.info).toHaveBeenCalledWith("[Reschedule notification] wynik", {
      appointmentId: APPOINTMENT,
      notified: false,
      sms: "failed",
      push: "failed",
    });
  });
});

describe("rescheduleNotificationDescription — komunikat w kalendarzu", () => {
  it("bez zamówienia albo bez wyniku → brak opisu", () => {
    expect(rescheduleNotificationDescription(false, { notified: true, sms: "sent", push: "sent" })).toBeUndefined();
    expect(rescheduleNotificationDescription(true, null)).toBeUndefined();
    expect(rescheduleNotificationDescription(true, undefined)).toBeUndefined();
  });

  it("wysłane → kanały, które faktycznie wyszły", () => {
    expect(rescheduleNotificationDescription(true, { notified: true, sms: "sent", push: "sent" })).toBe(
      "Klient otrzymał powiadomienie o nowym terminie (SMS i push)"
    );
    expect(rescheduleNotificationDescription(true, { notified: true, sms: "sent", push: "failed" })).toBe(
      "Klient otrzymał powiadomienie o nowym terminie (SMS)"
    );
    expect(rescheduleNotificationDescription(true, { notified: true, sms: "skipped", push: "sent" })).toBe(
      "Klient otrzymał powiadomienie o nowym terminie (push)"
    );
  });

  it("nic nie wyszło → informacja o niepowodzeniu", () => {
    expect(rescheduleNotificationDescription(true, { notified: false, sms: "failed", push: "skipped" })).toBe(
      RESCHEDULE_NOTIFICATION_FAILED_TEXT
    );
  });
});
