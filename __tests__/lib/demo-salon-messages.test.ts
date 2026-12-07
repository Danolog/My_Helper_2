/**
 * Salon demonstracyjny: żadna wiadomość do klientów i gości nie wychodzi.
 *
 * Scenariusz: ktoś rezerwuje wizytę na publicznej wizytówce demo z numerem
 * spoza puli testowej i z adresem e-mail, ma konto z subskrypcją push.
 * Dostawcy są skonfigurowani (token SMS, klucz e-mail, push odmrożony), więc
 * jedyną przeszkodą jest `isDemoSalon` w `sendSms`, `sendEmail`
 * i `sendPushNotification`. Każdy przypadek ma kontrolę: ten sam wywołany
 * kanał dla zwykłego salonu dochodzi do dostawcy (atrapy żyją).
 *
 * Prawdziwe szablony (potwierdzenie rezerwacji, przypomnienie) wołają
 * prawdziwe `sendSms` / `sendPushNotification`; atrapy to tylko `fetch`,
 * `web-push`, baza i odczyt subskrypcji.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const returning = vi.fn();
  const values = vi.fn(() => ({ returning }));
  const insert = vi.fn(() => ({ values }));
  return {
    returning,
    values,
    insert,
    webpushSend: vi.fn(),
    subscriptions: vi.fn(),
  };
});

// Salon testu wysyła SMS-y przez dostawcę (tryb "provider" z listy operatora).
vi.mock("@/lib/sms-provider-salons", async () =>
  (await import("../sms-provider-salons-mock")).smsProviderSalonsAllMock()
);
vi.mock("@/lib/db", () => ({ db: { insert: (...a: unknown[]) => h.insert(...(a as [])) } }));
vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return { forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }) };
});
vi.mock("@/lib/schema", () => ({ notifications: "notifications_table" }));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// Salon przepuszczony przez bramkę (moduł push włączony, pełny dostęp).
vi.mock("@/lib/server/salon-delivery-gate", () => ({ pushSalonBlock: async () => null }));

vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: (...a: unknown[]) => h.webpushSend(...a) },
}));
vi.mock("@/lib/server/system", () => ({
  getPushSubscriptionsForUser: (userId: string) => h.subscriptions(userId),
  deleteUndeliverablePushSubscriptions: vi.fn(async () => 0),
}));
// Push jest zamrożony w rejestrze; tu odmrażamy go, żeby blokadą był tylko salon demo.
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "pushNotifications" ? false : actual.isModuleFrozen(key),
  };
});

import { DEMO_SALON_ID as SCRIPTS_DEMO_SALON_ID } from "../../scripts/seed-demo-constants";
import {
  DEMO_SALON_BOOKING_MESSAGE,
  DEMO_SALON_CODE,
  DEMO_SALON_ID,
  DEMO_SALON_REVIEW_MESSAGE,
  demoSalonRefusal,
  isDemoSalon,
} from "@/lib/demo-salon";
import { EMAIL_DEMO_SALON_ERROR, sendEmail, sendPasswordResetEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import { PUSH_DEMO_SALON_ERROR, sendAppointmentReminderPush } from "@/lib/push";
import {
  SMS_DEMO_SALON_ERROR,
  sendAppointmentReminderSms,
  sendBookingConfirmationSms,
  sendSms,
  smsFailureReason,
} from "@/lib/sms";
import { isTestPhoneNumber } from "@/lib/test-phone";
import { VALID_AUTH, VALID_ENDPOINTS, VALID_P256DH } from "../fixtures/push-subscriptions";

const OTHER_SALON_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
// Spoza puli testowej (pula kończy się na 899), więc dla zwykłego salonu idzie do dostawcy.
const GUEST_PHONE = "+48 000 600 900";
const GUEST_EMAIL = "gosc@example.com";
const START = new Date("2026-12-10T10:00:00Z");

const mockFetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  h.insert.mockImplementation(() => ({ values: h.values }));
  h.values.mockImplementation(() => ({ returning: h.returning }));
  h.returning.mockResolvedValue([{ id: "notif-1" }]);
  h.subscriptions.mockResolvedValue([
    { id: "sub-1", endpoint: VALID_ENDPOINTS.chromeFcm, p256dh: VALID_P256DH, auth: VALID_AUTH },
  ]);
  h.webpushSend.mockResolvedValue({ statusCode: 201 });
  mockFetch.mockResolvedValue(
    new Response(JSON.stringify({ count: 1, list: [{ id: "provider-1" }] }), { status: 200 })
  );
  vi.stubGlobal("fetch", mockFetch);
  // Dostawcy skonfigurowani, poza hostingiem (bez gałęzi „brak dostawcy na hostingu”).
  vi.stubEnv("SMSAPI_TOKEN", "test-token");
  // Wysyłka przez dostawcę włączona (bramka SMS_PROVIDER_ENABLED, domyślnie wyłączona).
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("K_SERVICE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function bookingSms(salonId: string) {
  return sendBookingConfirmationSms({
    clientPhone: GUEST_PHONE,
    clientName: "Gość",
    serviceName: "Manicure",
    employeeName: "Lena",
    appointmentDate: START,
    salonName: "Pracownia",
    salonId,
  });
}

function reminderPush(salonId: string) {
  return sendAppointmentReminderPush({
    userId: "user-guest",
    clientName: "Gość",
    serviceName: "Manicure",
    employeeName: "Lena",
    appointmentDate: START,
    salonName: "Pracownia",
    salonId,
  });
}

// E-mail do klientki z salonId (jak faktura). Newsletter przekazuje salonId
// z recordNotification: false (test niżej); jego 409 przed odczytem odbiorców
// sprawdza __tests__/api/newsletters-send-demo.test.ts.
function clientEmail(salonId: string) {
  return sendEmail({ to: GUEST_EMAIL, subject: "Twoja faktura", html: "<p>Faktura w załączniku</p>", salonId });
}

describe("isDemoSalon", () => {
  it("rozpoznaje wyłącznie id salonu demo", () => {
    expect(isDemoSalon(DEMO_SALON_ID)).toBe(true);
    expect(isDemoSalon(OTHER_SALON_ID)).toBe(false);
    expect(isDemoSalon(DEMO_SALON_ID.toUpperCase())).toBe(true);
    expect(isDemoSalon("")).toBe(false);
    expect(isDemoSalon(null)).toBe(false);
    expect(isDemoSalon(undefined)).toBe(false);
  });

  it("skrypty seeda biorą id z aplikacji (jedno źródło)", () => {
    expect(SCRIPTS_DEMO_SALON_ID).toBe(DEMO_SALON_ID);
  });

  it("numer gościa w tym teście nie jest z puli testowej (blokada puli go nie zatrzyma)", () => {
    expect(isTestPhoneNumber(GUEST_PHONE)).toBe(false);
  });
});

describe("SMS — salon demo", () => {
  it("potwierdzenie rezerwacji: bez dostawcy i bez wpisu w notifications", async () => {
    const result = await bookingSms(DEMO_SALON_ID);

    expect(result).toEqual({ success: false, error: SMS_DEMO_SALON_ERROR, skipped: "demo_salon" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
    expect(smsFailureReason(result)).toBe("demo_salon");
  });

  it("przypomnienie: bez dostawcy", async () => {
    const result = await sendAppointmentReminderSms({
      clientPhone: GUEST_PHONE,
      clientName: "Gość",
      serviceName: "Manicure",
      employeeName: "Lena",
      appointmentDate: START,
      salonName: "Pracownia",
      salonId: DEMO_SALON_ID,
    });

    expect(result.skipped).toBe("demo_salon");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("zły numer w demo: też bez wpisu, a log nie niesie numeru", async () => {
    const result = await sendSms({ to: "12", message: "x", salonId: DEMO_SALON_ID });

    expect(result.skipped).toBe("demo_salon");
    expect(h.insert).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain("600");
  });

  it("kontrola: ten sam SMS dla zwykłego salonu idzie do dostawcy", async () => {
    const result = await bookingSms(OTHER_SALON_ID);

    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(h.insert).toHaveBeenCalledTimes(1);
  });
});

describe("E-mail — salon demo", () => {
  it("e-mail do klienta salonu demo: bez dostawcy i bez wpisu w notifications", async () => {
    const result = await clientEmail(DEMO_SALON_ID);

    expect(result).toEqual({ success: false, error: EMAIL_DEMO_SALON_ERROR, skipped: "demo_salon" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("e-mail jak z newslettera (salonId demo, recordNotification: false): też bez dostawcy", async () => {
    const result = await sendEmail({
      to: GUEST_EMAIL,
      subject: "Newsletter",
      html: "<p>x</p>",
      salonId: DEMO_SALON_ID,
      recordNotification: false,
    });

    expect(result).toEqual({ success: false, error: EMAIL_DEMO_SALON_ERROR, skipped: "demo_salon" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("e-mail konta (salonId: null) wychodzi normalnie — właścicielka demo dostaje reset hasła", async () => {
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ id: "email-1" }), { status: 200 }));
    const result = await sendPasswordResetEmail({ to: "wlascicielka@example.com", url: "https://app.example.com/r" });

    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("kontrola: ten sam e-mail dla zwykłego salonu idzie do dostawcy", async () => {
    mockFetch.mockResolvedValue(new Response(JSON.stringify({ id: "email-1" }), { status: 200 }));
    const result = await clientEmail(OTHER_SALON_ID);

    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe("Push — salon demo", () => {
  it("przypomnienie push do konta gościa: bez wysyłki, bez odczytu subskrypcji i bez wpisu", async () => {
    const result = await reminderPush(DEMO_SALON_ID);

    expect(result).toEqual({ success: false, sent: 0, failed: 0, error: PUSH_DEMO_SALON_ERROR });
    expect(h.webpushSend).not.toHaveBeenCalled();
    expect(h.subscriptions).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });

  it("kontrola: to samo przypomnienie dla zwykłego salonu wychodzi", async () => {
    const result = await reminderPush(OTHER_SALON_ID);

    expect(result.success).toBe(true);
    expect(h.webpushSend).toHaveBeenCalledTimes(1);
  });
});

describe("demoSalonRefusal — treść 409 dla publicznych zapisów w salonie demo", () => {
  it("domyślnie komunikat o rezerwacjach, kod DEMO_SALON", () => {
    expect(demoSalonRefusal()).toEqual({
      success: false,
      code: "DEMO_SALON",
      error: DEMO_SALON_BOOKING_MESSAGE,
    });
  });

  it("z własnym komunikatem (opinie)", () => {
    expect(demoSalonRefusal(DEMO_SALON_REVIEW_MESSAGE)).toEqual({
      success: false,
      code: DEMO_SALON_CODE,
      error: DEMO_SALON_REVIEW_MESSAGE,
    });
  });
});

describe("isDemoSalon — zapisy uuid, które przyjmuje Postgres", () => {
  const compact = DEMO_SALON_ID.replace(/-/g, "");

  it.each([
    ["w klamrach", `{${DEMO_SALON_ID}}`],
    ["w klamrach, wielkimi literami", `{${DEMO_SALON_ID.toUpperCase()}}`],
    ["32 znaki bez myślników", compact],
    ["32 znaki bez myślników, wielkimi literami", compact.toUpperCase()],
    ["myślniki co 4 znaki", compact.match(/.{4}/g)!.join("-")],
    ["klamry bez myślników", `{${compact}}`],
    ["spacje na brzegach", ` ${DEMO_SALON_ID} `],
  ])("%s → salon demo", (_label, id) => {
    expect(isDemoSalon(id)).toBe(true);
  });

  it.each([
    ["inny salon w klamrach", `{${OTHER_SALON_ID}}`],
    ["inny salon bez myślników", OTHER_SALON_ID.replace(/-/g, "")],
    ["o jeden znak krótszy", compact.slice(0, -1)],
    ["o jeden znak dłuższy", compact + "1"],
    ["same klamry i myślniki", "{-}"],
  ])("%s → nie salon demo", (_label, id) => {
    expect(isDemoSalon(id)).toBe(false);
  });
});
