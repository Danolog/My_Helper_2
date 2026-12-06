/**
 * Powiadomienie klienta o odwołaniu wizyty przez salon
 * (`src/lib/appointment-cancellation-notification.ts`, szablon SMS w `src/lib/sms.ts`,
 * opis komunikatu w `src/components/appointments/cancel-appointment-texts.ts`).
 *
 * - Treść SMS i push: nazwa salonu, dzień tygodnia, data i godzina odwołanej
 *   wizyty w strefie Europe/Warsaw, zdanie o zadatku według wariantu (zwrot
 *   online / zadatek u salonu / bez zadatku); SMS w GSM-7 (bez ogonków), push
 *   z polskimi znakami; nazwa wyglądająca na adres pominięta.
 * - Flaga CANCELLATION_SMS_ENABLED: tylko "true" włącza SMS, brak = tylko push.
 * - Kanały: stany sent/skipped/failed (numer testowy i brak dostawcy SMS = skipped,
 *   brak konta lub subskrypcji = skipped), błąd nie wychodzi poza funkcję.
 * - Logi: bez numeru telefonu, e-maila i treści wiadomości.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
  return { ...actual, sendAppointmentCancelledSms: (...a: unknown[]) => h.sendSms(...a) };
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
  buildAppointmentCancelledPush,
  isCancellationSmsEnabled,
  notifyClientAboutCancellation,
} from "@/lib/appointment-cancellation-notification";
import { appointmentStartedNotificationResult, notificationDepositVariant } from "@/lib/cancellation-notification-result";
import { buildAppointmentCancelledSms, SMS_PROVIDER_UNAVAILABLE_ERROR, SMS_TEST_PHONE_ERROR } from "@/lib/sms";

const SALON = "11111111-1111-4111-8111-111111111111";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const PHONE = "+48600100200";
const EMAIL = "anna.klientka@example.com";
const SALON_PHONE = "+48 600 700 800";
/** Wtorek 8 grudnia 2026, 14:30 w Warszawie (CET, UTC+1). */
const START = new Date("2026-12-08T13:30:00.000Z");

const INPUT = {
  salonId: SALON,
  appointmentId: APPOINTMENT,
  clientId: CLIENT,
  startTime: START,
  depositVariant: "online" as const,
  depositAmount: 50,
};

const SMS_HEAD = 'Odwolanie wizyty: Twoja wizyta w salonie "Studio Ania" (wtorek, 8 grudnia, godz. 14:30) zostala odwolana przez salon.';
const PUSH_HEAD = "Studio Ania: Twoja wizyta (wtorek, 8 grudnia, godz. 14:30) została odwołana przez salon.";

beforeEach(() => {
  vi.clearAllMocks();
  // Kanał SMS włączony we wszystkich testach kanałów; stan wyłączony — osobny blok.
  vi.stubEnv("CANCELLATION_SMS_ENABLED", "true");
  h.selectResults = [];
  h.frozen.mockReturnValue(false);
  h.sendSms.mockResolvedValue({ success: true, notificationId: "n-1" });
  h.sendPush.mockResolvedValue({ success: true, sent: 1, failed: 0 });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Klient z telefonem i e-mailem, salon z telefonem, konto ze zweryfikowanym e-mailem. */
function queueRecipient(client: Record<string, unknown> = { phone: PHONE, email: EMAIL }, account: unknown[] = [{ id: "u-1" }]) {
  h.selectResults = [[client], [{ name: "Studio Ania", phone: SALON_PHONE }], account];
}

describe("wariant treści (notificationDepositVariant)", () => {
  it("online i zwrot się nie udał → manual; online i zwrot udany → online", () => {
    expect(notificationDepositVariant("online", true)).toBe("manual");
    expect(notificationDepositVariant("online", false)).toBe("online");
  });

  it("manual i none bez zmian, niezależnie od wyniku zwrotu", () => {
    expect(notificationDepositVariant("manual", true)).toBe("manual");
    expect(notificationDepositVariant("manual", false)).toBe("manual");
    expect(notificationDepositVariant("none", true)).toBe("none");
    expect(notificationDepositVariant("none", false)).toBe("none");
  });

  it("nieudany zwrot online → push i SMS bez obietnicy zwrotu, z kontaktem do salonu", () => {
    const depositVariant = notificationDepositVariant("online", true);
    const push = buildAppointmentCancelledPush({ salonName: "Studio Ania", startTime: START, depositVariant, depositAmount: 50 });
    const sms = buildAppointmentCancelledSms({
      salonName: "Studio Ania",
      salonPhone: SALON_PHONE,
      startTime: START,
      depositVariant,
      depositAmount: 50,
    });

    expect(push.body).toBe(`${PUSH_HEAD} W sprawie zwrotu zadatku 50.00 PLN skontaktuj się z salonem.`);
    expect(push.body).not.toContain("wróci");
    expect(sms).not.toMatch(/wroci/i);
    expect(sms).toContain("skontaktuj sie z salonem.");
    expect(sms).not.toContain(SALON_PHONE);
  });

  it("wizyta już się zaczęła → oba kanały skipped z powodem, za każdym razem nowy obiekt", () => {
    const result = appointmentStartedNotificationResult();
    expect(result).toEqual({ notified: false, sms: "skipped", push: "skipped", reason: "appointment_started" });
    expect(appointmentStartedNotificationResult()).not.toBe(result);
  });
});

describe("treść SMS (buildAppointmentCancelledSms)", () => {
  const sms = (patch: Partial<Parameters<typeof buildAppointmentCancelledSms>[0]> = {}) =>
    buildAppointmentCancelledSms({
      salonName: "Studio Ania",
      salonPhone: SALON_PHONE,
      startTime: START,
      depositVariant: "none",
      depositAmount: 0,
      ...patch,
    });

  it("zadatek zwrócony online → zdanie o zwrocie w całości (jak dotąd), bez telefonu", () => {
    expect(sms({ depositVariant: "online", depositAmount: 50 })).toBe(
      `${SMS_HEAD} Zadatek 50.00 PLN wroci w calosci w ciagu 5-10 dni roboczych.`
    );
  });

  it("zadatek wpłacony do salonu → kontakt w sprawie zwrotu, bez telefonu salonu (regulamin dostawcy)", () => {
    expect(sms({ depositVariant: "manual", depositAmount: 30 })).toBe(
      `${SMS_HEAD} W sprawie zwrotu zadatku 30.00 PLN skontaktuj sie z salonem.`
    );
  });

  it("bez zadatku → kontakt w sprawie nowego terminu, bez telefonu salonu", () => {
    expect(sms()).toBe(`${SMS_HEAD} W sprawie nowego terminu skontaktuj sie z salonem.`);
  });

  it.each([[null], [""], ["zadzwoń: www.uroda.pl"], ["12"], [SALON_PHONE]])("telefon salonu %j → bez fragmentu z numerem", (salonPhone) => {
    expect(sms({ salonPhone })).toBe(`${SMS_HEAD} W sprawie nowego terminu skontaktuj sie z salonem.`);
  });

  it("polska nazwa salonu bez ogonków, godzina letnia (CEST)", () => {
    const summer = new Date("2026-07-01T07:05:00.000Z");
    expect(sms({ salonName: "Łódzka Róża", startTime: summer })).toMatch(
      /^Odwolanie wizyty: Twoja wizyta w salonie "Lodzka Roza" \(sroda, 1 lipca, godz\. 09:05\) zostala odwolana przez salon\./
    );
  });

  it("nazwa wyglądająca na adres albo pusta → bez fragmentu salonu", () => {
    for (const salonName of ["uroda.pl", "", null]) {
      expect(sms({ salonName })).toMatch(/^Odwolanie wizyty: Twoja wizyta \(wtorek, 8 grudnia, godz\. 14:30\) zostala/);
    }
  });

  it("wyłącznie ASCII (GSM-7 bez ogonków), bez linku", () => {
    const text = sms({ salonName: "Salon Źródło 💇", depositVariant: "manual", depositAmount: 30 });
    expect(text).toMatch(/^[\x20-\x7e]+$/);
    expect(text).not.toMatch(/https?:|www\.|\/book/);
  });
});

describe("treść push (buildAppointmentCancelledPush)", () => {
  it("polskie znaki, salon, termin, zdanie o zwrocie online", () => {
    expect(
      buildAppointmentCancelledPush({ salonName: "Studio Ania", startTime: START, depositVariant: "online", depositAmount: 50 })
    ).toEqual({
      title: "Wizyta odwołana",
      body: `${PUSH_HEAD} Zadatek 50.00 PLN wróci w całości w ciągu 5–10 dni roboczych.`,
    });
  });

  it("zadatek u salonu i bez zadatku → kontakt z salonem (bez telefonu)", () => {
    expect(
      buildAppointmentCancelledPush({ salonName: "Studio Ania", startTime: START, depositVariant: "manual", depositAmount: 30 })
        .body
    ).toBe(`${PUSH_HEAD} W sprawie zwrotu zadatku 30.00 PLN skontaktuj się z salonem.`);
    expect(
      buildAppointmentCancelledPush({ salonName: "Studio Ania", startTime: START, depositVariant: "none", depositAmount: 0 }).body
    ).toBe(`${PUSH_HEAD} W sprawie nowego terminu skontaktuj się z salonem.`);
  });

  it("nazwa wyglądająca na adres → bez prefiksu salonu", () => {
    expect(
      buildAppointmentCancelledPush({ salonName: "https://x.pl", startTime: START, depositVariant: "none", depositAmount: 0 })
        .body
    ).toBe("Twoja wizyta (wtorek, 8 grudnia, godz. 14:30) została odwołana przez salon. W sprawie nowego terminu skontaktuj się z salonem.");
  });
});

describe("CANCELLATION_SMS_ENABLED — kanał SMS za flagą", () => {
  it.each([[undefined], [""], ["false"], ["TRUE"], ["1"], ["on"]])("wartość %j → SMS wyłączony", (value) => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", value);
    expect(isCancellationSmsEnabled()).toBe(false);
  });

  it('"true" → SMS włączony', () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", "true");
    expect(isCancellationSmsEnabled()).toBe(true);
  });

  it("flaga przeniesienia nie włącza SMS o odwołaniu", () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", undefined);
    vi.stubEnv("RESCHEDULE_SMS_ENABLED", "true");
    expect(isCancellationSmsEnabled()).toBe(false);
  });

  it("brak zmiennej → bez wywołania SMS, push wysłany", async () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", undefined);
    queueRecipient();
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: true, sms: "skipped", push: "sent" });
    expect(h.sendSms).not.toHaveBeenCalled();
    expect(h.sendPush).toHaveBeenCalledTimes(1);
  });

  it("brak zmiennej i brak konta push → nikt nie powiadomiony, bez SMS", async () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", undefined);
    queueRecipient({ phone: PHONE, email: EMAIL }, []);
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
    expect(h.sendSms).not.toHaveBeenCalled();
  });

  it('"true" → SMS wysłany obok push', async () => {
    queueRecipient();
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "sent" });
    expect(h.sendSms).toHaveBeenCalledTimes(1);
  });
});

describe("notifyClientAboutCancellation — kanały", () => {
  it("SMS i push wysłane → notified, argumenty: salon, telefon salonu, termin, wariant zadatku", async () => {
    queueRecipient();
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "sent" });

    expect(h.sendSms).toHaveBeenCalledWith({
      clientPhone: PHONE,
      salonName: "Studio Ania",
      salonPhone: SALON_PHONE,
      startTime: START,
      depositVariant: "online",
      depositAmount: 50,
      salonId: SALON,
      clientId: CLIENT,
    });
    expect(h.sendPush).toHaveBeenCalledWith(
      "u-1",
      expect.objectContaining({
        title: "Wizyta odwołana",
        body: `${PUSH_HEAD} Zadatek 50.00 PLN wróci w całości w ciągu 5–10 dni roboczych.`,
        tag: `appointment-cancelled-${APPOINTMENT}`,
        salonId: SALON,
        clientId: CLIENT,
        data: expect.objectContaining({ type: "appointment_cancelled", url: `/appointments/${APPOINTMENT}` }),
      })
    );
  });

  it("brak dostawcy SMS na hostingu → sms skipped (bez wyjątku), push wysłany", async () => {
    queueRecipient();
    h.sendSms.mockResolvedValue({ success: false, error: SMS_PROVIDER_UNAVAILABLE_ERROR });
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: true, sms: "skipped", push: "sent" });
  });

  it("numer testowy → sms skipped", async () => {
    queueRecipient({ phone: PHONE, email: null });
    h.sendSms.mockResolvedValue({ success: false, error: SMS_TEST_PHONE_ERROR, skipped: "test_phone" });
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
  });

  it("odrzucony SMS → failed z logiem; rzucony błąd SMS → failed", async () => {
    queueRecipient({ phone: PHONE, email: null });
    h.sendSms.mockResolvedValue({ success: false, error: "Nie udało się wysłać SMS." });
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "failed", push: "skipped" });
    expect(h.logger.warn).toHaveBeenCalledWith("[Cancellation notification] SMS nie został przyjęty", {
      appointmentId: APPOINTMENT,
    });

    queueRecipient({ phone: PHONE, email: null });
    h.sendSms.mockRejectedValue(new Error("boom"));
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "failed", push: "skipped" });
  });

  it("klient bez telefonu i e-maila → oba skipped, bez wysyłki", async () => {
    h.selectResults = [[{ phone: null, email: null }], [{ name: "Studio Ania", phone: null }]];
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
    expect(h.sendSms).not.toHaveBeenCalled();
    expect(h.sendPush).not.toHaveBeenCalled();
  });

  it("brak konta ze zweryfikowanym e-mailem → push skipped", async () => {
    queueRecipient({ phone: PHONE, email: EMAIL }, []);
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "skipped" });
    expect(h.sendPush).not.toHaveBeenCalled();
  });

  it("brak subskrypcji push → skipped; inny błąd push → failed; rzucony błąd push → failed", async () => {
    queueRecipient({ phone: null, email: EMAIL });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 0, error: "No subscriptions" });
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });

    queueRecipient({ phone: null, email: EMAIL });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 2 });
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "failed" });

    queueRecipient({ phone: null, email: EMAIL });
    h.sendPush.mockRejectedValue(new Error("webpush"));
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "failed" });
  });

  it("moduł push wyłączony → push skipped bez odczytu konta", async () => {
    h.frozen.mockReturnValue(true);
    h.selectResults = [[{ phone: PHONE, email: EMAIL }], [{ name: "Studio Ania", phone: null }]];
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: true, sms: "sent", push: "skipped" });
    expect(h.sendPush).not.toHaveBeenCalled();
  });

  it("klient usunięty z kartoteki → oba skipped", async () => {
    h.selectResults = [[]];
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "skipped", push: "skipped" });
  });

  it("błąd odczytu klienta → oba failed, funkcja nie rzuca", async () => {
    h.selectResults = [new Error("connection reset")];
    await expect(notifyClientAboutCancellation(INPUT)).resolves.toEqual({ notified: false, sms: "failed", push: "failed" });
    expect(h.logger.error).toHaveBeenCalledWith(
      "[Cancellation notification] odczyt danych klienta nie powiódł się",
      expect.objectContaining({ appointmentId: APPOINTMENT })
    );
  });

  it("logi bez numeru, e-maila, nazwy salonu i treści wiadomości", async () => {
    queueRecipient();
    h.sendSms.mockResolvedValue({ success: false, error: "x" });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 1 });
    await notifyClientAboutCancellation(INPUT);

    const logged = JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);
    expect(logged).not.toContain(PHONE);
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain("Studio Ania");
    expect(logged).not.toContain(SALON_PHONE);
    expect(logged).not.toContain("odwołana");
    expect(h.logger.info).toHaveBeenCalledWith("[Cancellation notification] wynik", {
      appointmentId: APPOINTMENT,
      notified: false,
      sms: "failed",
      push: "failed",
    });
  });
});

describe("push o odwołaniu: data i godzina na zegarze salonu przy procesie w UTC", () => {
  beforeEach(() => {
    vi.stubEnv("TZ", "UTC");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["lato (CEST)", "2026-07-07T08:00:00Z", "wtorek, 7 lipca, godz. 10:00"],
    ["29.03.2026, zmiana na czas letni", "2026-03-29T08:00:00Z", "niedziela, 29 marca, godz. 10:00"],
    ["25.10.2026, zmiana na czas zimowy", "2026-10-25T09:00:00Z", "niedziela, 25 października, godz. 10:00"],
    ["granica doby: 00:30 w Warszawie", "2026-07-07T22:30:00Z", "środa, 8 lipca, godz. 00:30"],
  ])("%s", (_label, iso, expected) => {
    expect(new Date(iso).getHours()).toBe(new Date(iso).getUTCHours());
    const push = buildAppointmentCancelledPush({
      salonName: "Studio Ania",
      startTime: new Date(iso),
      depositVariant: "none",
      depositAmount: 0,
    });
    expect(push.body).toContain(expected);
  });
});
