/**
 * DELETE /api/appointments/[id] — powiadomienie klienta o odwołaniu przez salon.
 *
 * - Wysyłka po zatwierdzonym anulowaniu (poza transakcją), tylko gdy salon
 *   zaznaczył `notifyClient` albo zadatek wrócił online, wizyta ma klienta
 *   i zaczyna się po „teraz” (zegar zamrożony na NOW); argumenty z wiersza
 *   spod blokady (termin, wariant i kwota zadatku).
 * - `clientNotified` zgodne z prawdą (true tylko, gdy coś wyszło),
 *   `clientNotification` = wynik kanałów albo `null`, gdy wysyłki nie podjęto;
 *   zaznaczone „Powiadom” przy wizycie, która już się zaczęła → wynik z
 *   `reason: "appointment_started"` (bez wysyłki).
 * - Zadatek online, którego zwrot się nie udał (wyjątek, `success: false`) →
 *   treść jak „manual” (bez obietnicy zwrotu); `depositVariant` w odpowiedzi bez zmian.
 * - Bez wpisu `pending` w notifications (trasa nie robi tx.insert).
 * - Wynik wysyłki (także rzucony błąd) nie zmienia odpowiedzi 200.
 * - Flaga CANCELLATION_SMS_ENABLED (prawdziwy moduł, atrapy sms/push):
 *   brak = tylko push, "true" = SMS i push.
 * - 400, 401, 403, 404 — bez wysyłki.
 *
 * Atrapą jest baza (forSalon), sesja, kontekst salonu, transakcja anulowania,
 * zwrot, lista oczekujących i sama wysyłka (domyślnie).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";
import { createRouteParams, makeAppointment, parseResponse } from "./helpers";

const SALON = "11111111-1111-4111-8111-111111111111";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const EMPLOYEE = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const PHONE = "+48600100200";
const EMAIL = "anna.klientka@example.com";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  salonCtx: vi.fn(),
  /** Kolejne wyniki tx.select. */
  selectResults: [] as unknown[],
  insert: vi.fn(),
  cancelInTx: vi.fn(),
  refund: vi.fn(),
  notify: vi.fn(),
  /** Prawdziwa `notifyClientAboutCancellation` — do testów flagi SMS. */
  realNotify: null as null | ((...a: unknown[]) => Promise<unknown>),
  sendSms: vi.fn(),
  sendPush: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => h.auth(...a),
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: (...a: unknown[]) => h.salonCtx(...a) }));
vi.mock("@/lib/server/repository", () => {
  const select = () => {
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit", "leftJoin", "innerJoin", "for", "orderBy"]) chain[m] = () => chain;
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
      const next = h.selectResults.shift() ?? [];
      return next instanceof Error ? reject(next) : resolve(next);
    };
    return chain;
  };
  const insert = (table: unknown) => {
    h.insert(table);
    const chain: Record<string, unknown> = {};
    for (const m of ["values", "returning"]) chain[m] = () => chain;
    chain.then = (resolve: (v: unknown) => unknown) => resolve([]);
    return chain;
  };
  const tx = { select, insert };
  return {
    forSalon: (salonId: string) => ({
      salonId,
      raw: (fn: (t: typeof tx) => unknown) => Promise.resolve().then(() => fn(tx)),
    }),
  };
});
vi.mock("@/lib/salon-cancellation", () => ({
  AppointmentMarkedNoShowError: class extends Error {},
  cancelAppointmentInTx: (...a: unknown[]) => h.cancelInTx(...a),
  expireCheckoutSessions: vi.fn(),
}));
vi.mock("@/lib/refund", () => ({ refundAppointmentDeposits: (...a: unknown[]) => h.refund(...a) }));
vi.mock("@/lib/waiting-list", () => ({
  notifyWaitingList: vi.fn().mockResolvedValue({ notified: 0, smsCount: 0, pushCount: 0, errors: 0 }),
}));
vi.mock("@/lib/appointment-cancellation-notification", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/appointment-cancellation-notification")>();
  h.realNotify = actual.notifyClientAboutCancellation as (...a: unknown[]) => Promise<unknown>;
  return { ...actual, notifyClientAboutCancellation: (...a: unknown[]) => h.notify(...a) };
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
  return { ...actual, isModuleFrozen: () => false };
});
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { DELETE } from "@/app/api/appointments/[id]/route";

const AUTH = { session: { id: "s-1" }, user: { id: "u-owner" } };
const OWNER_CTX = { salonId: SALON, userId: "u-owner", role: "owner", employeeId: null };

/** „Teraz” w trasie: przed START. */
const NOW = new Date("2026-12-01T12:00:00.000Z");
/** Wtorek 8 grudnia 2026, 14:30 w Warszawie. */
const START = new Date("2026-12-08T13:30:00.000Z");
const PAST_START = new Date("2026-11-30T09:00:00.000Z");

const SENT = { notified: true, sms: "skipped", push: "sent" };

type Details = {
  clientNotified: boolean;
  clientNotification: Record<string, unknown> | null;
  depositRefunded: boolean;
  depositVariant: string;
};
type Body = { success: boolean; code?: string; data?: Record<string, unknown>; cancellationDetails: Details };

function appt(overrides: Record<string, unknown> = {}) {
  return makeAppointment({
    id: APPOINTMENT,
    salonId: SALON,
    employeeId: EMPLOYEE,
    clientId: CLIENT,
    startTime: START,
    endTime: new Date(START.getTime() + 3600e3),
    ...overrides,
  });
}

/** Odczyt sprzed transakcji, wynik transakcji i nazwa salonu. */
function arrange(
  opts: { overrides?: Record<string, unknown>; client?: boolean; variant?: string; depositAmount?: string | null } = {}
) {
  const overrides = opts.overrides ?? {};
  const withClient = opts.client ?? true;
  h.selectResults = [
    [
      {
        appointment: appt(overrides),
        client: withClient ? { id: CLIENT } : null,
        employee: null,
        service: null,
      },
    ],
    [{ name: "Studio Ania" }],
  ];
  h.cancelInTx.mockResolvedValue({
    cancelled: appt({ ...overrides, status: "cancelled" }),
    depositPaid: opts.variant === "online" || opts.variant === "manual",
    depositAmount: opts.depositAmount ?? null,
    variant: opts.variant ?? "none",
    failedPayments: [],
  });
}

function del(query = "", id = APPOINTMENT) {
  return DELETE(
    new Request(`http://localhost:3000/api/appointments/${id}${query}`, { method: "DELETE" }),
    createRouteParams(id)
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.auth.mockResolvedValue(AUTH);
  h.salonCtx.mockResolvedValue(OWNER_CTX);
  h.selectResults = [];
  h.notify.mockResolvedValue(SENT);
  h.refund.mockResolvedValue({ success: true, refunded: true, refundId: "re_1", amount: 50, message: "ok" });
  h.sendSms.mockResolvedValue({ success: true, notificationId: "n-1" });
  h.sendPush.mockResolvedValue({ success: true, sent: 1, failed: 0 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("DELETE /api/appointments/[id] — powiadomienie o odwołaniu (200)", () => {
  it("notifyClient=true i wizyta w przyszłości → wysyłka z danymi spod blokady, wynik w odpowiedzi", async () => {
    arrange();
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith({
      salonId: SALON,
      appointmentId: APPOINTMENT,
      clientId: CLIENT,
      startTime: START,
      depositVariant: "none",
      depositAmount: 0,
    });
    expect(body.cancellationDetails.clientNotified).toBe(true);
    expect(body.cancellationDetails.clientNotification).toEqual(SENT);
  });

  it("bez wpisu pending w notifications — trasa nic nie wstawia", async () => {
    arrange();
    await del("?notifyClient=true");

    expect(h.insert).not.toHaveBeenCalled();
  });

  it("bez notifyClient i bez zwrotu → bez wysyłki, clientNotified false, clientNotification null", async () => {
    arrange();
    const { status, body } = await parseResponse<Body>(await del());

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.cancellationDetails.clientNotified).toBe(false);
    expect(body.cancellationDetails.clientNotification).toBeNull();
  });

  it("bez notifyClient, ale zadatek wrócił online → wysyłka ze zdaniem o zwrocie (warunek bez zmian)", async () => {
    arrange({ variant: "online", depositAmount: "50.00", overrides: { depositAmount: "50.00", depositPaid: true } });
    const { status, body } = await parseResponse<Body>(await del());

    expect(status).toBe(200);
    expect(h.refund).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ depositVariant: "online", depositAmount: 50, startTime: START })
    );
    expect(body.cancellationDetails).toMatchObject({ depositRefunded: true, clientNotified: true });
  });

  it("zadatek wpłacony do salonu → wariant manual i kwota w wysyłce", async () => {
    arrange({ variant: "manual", depositAmount: "30.00", overrides: { depositAmount: "30.00", depositPaid: true } });
    h.refund.mockResolvedValue({ success: true, refunded: false, message: "manual" });
    await del("?notifyClient=true");

    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ depositVariant: "manual", depositAmount: 30 }));
  });

  it("push nie dotarł (failed), SMS wyłączony → 200, clientNotified false, wynik kanałów w odpowiedzi", async () => {
    arrange();
    const failed = { notified: false, sms: "skipped", push: "failed" };
    h.notify.mockResolvedValue(failed);
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ status: "cancelled" });
    expect(body.cancellationDetails.clientNotified).toBe(false);
    expect(body.cancellationDetails.clientNotification).toEqual(failed);
  });

  it("klient bez konta (oba kanały skipped) → clientNotified false", async () => {
    arrange();
    h.notify.mockResolvedValue({ notified: false, sms: "skipped", push: "skipped" });
    const { body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(body.cancellationDetails.clientNotified).toBe(false);
  });

  it("wysyłka rzuca → 200, oba kanały failed, ślad kroku, log bez treści błędu", async () => {
    arrange();
    h.notify.mockRejectedValue(new Error(`tel. ${PHONE}`));
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.cancellationDetails.clientNotified).toBe(false);
    expect(body.cancellationDetails.clientNotification).toEqual({ notified: false, sms: "failed", push: "failed" });
    expect(h.logger.error).toHaveBeenCalledWith(
      "[Appointments API] Cancellation notification threw",
      expect.objectContaining({ appointmentId: APPOINTMENT })
    );
    expect(h.logger.warn).toHaveBeenCalledWith(
      "[Appointments API] anulowanie zatwierdzone, skutek pominięty: client_notification",
      expect.objectContaining({ appointmentId: APPOINTMENT, step: "client_notification" })
    );
    expect(JSON.stringify([h.logger.error.mock.calls, h.logger.warn.mock.calls])).not.toContain(PHONE);
  });

  it("wizyta w przeszłości, „Powiadom” zaznaczone (także ze zwrotem) → bez wysyłki, powód appointment_started", async () => {
    arrange({
      variant: "online",
      depositAmount: "50.00",
      overrides: { startTime: PAST_START, endTime: new Date(PAST_START.getTime() + 3600e3) },
    });
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.cancellationDetails.clientNotified).toBe(false);
    expect(body.cancellationDetails.clientNotification).toEqual({
      notified: false,
      sms: "skipped",
      push: "skipped",
      reason: "appointment_started",
    });
  });

  it("wizyta w przeszłości bez „Powiadom” (tylko zwrot) → bez wysyłki, clientNotification null", async () => {
    arrange({
      variant: "online",
      depositAmount: "50.00",
      overrides: { startTime: PAST_START, endTime: new Date(PAST_START.getTime() + 3600e3) },
    });
    const { status, body } = await parseResponse<Body>(await del());

    expect(status).toBe(200);
    expect(h.refund).toHaveBeenCalledTimes(1);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.cancellationDetails.clientNotification).toBeNull();
  });

  it("start równy „teraz” → bez wysyłki (granica), powód appointment_started", async () => {
    arrange({ overrides: { startTime: NOW, endTime: new Date(NOW.getTime() + 3600e3) } });
    const { body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(h.notify).not.toHaveBeenCalled();
    expect(body.cancellationDetails.clientNotification).toMatchObject({ reason: "appointment_started" });
  });

  it("zadatek online, zwrot rzuca → treść jak „manual” (bez obietnicy zwrotu), odpowiedź bez zmian", async () => {
    arrange({ variant: "online", depositAmount: "50.00", overrides: { depositAmount: "50.00", depositPaid: true } });
    h.refund.mockRejectedValue(new Error("stripe down"));
    const { status, body } = await parseResponse<Body & { cancellationDetails: { refundFailed: boolean } }>(
      await del("?notifyClient=true")
    );

    expect(status).toBe(200);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ depositVariant: "manual", depositAmount: 50 }));
    expect(body.cancellationDetails).toMatchObject({ depositVariant: "online", refundFailed: true, depositRefunded: false });
  });

  it("zadatek online, zwrot success:false (także częściowy) → treść jak „manual”", async () => {
    arrange({ variant: "online", depositAmount: "50.00", overrides: { depositAmount: "50.00", depositPaid: true } });
    h.refund.mockResolvedValue({ success: false, refunded: true, amount: 20, failedAmount: 30, message: "partial" });
    const { status, body } = await parseResponse<Body & { cancellationDetails: { refundFailed: boolean } }>(
      await del("?notifyClient=true")
    );

    expect(status).toBe(200);
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ depositVariant: "manual", depositAmount: 50 }));
    expect(body.cancellationDetails).toMatchObject({ depositVariant: "online", refundFailed: true });
  });

  it("wizyta bez klienta → bez wysyłki, clientNotification null", async () => {
    arrange({ client: false, overrides: { clientId: null } });
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.cancellationDetails.clientNotification).toBeNull();
  });
});

describe("DELETE — flaga CANCELLATION_SMS_ENABLED (prawdziwy moduł powiadomień)", () => {
  /** Po odczytach trasy: klient, salon (moduł) i konto ze zweryfikowanym e-mailem. */
  function arrangeRealNotify() {
    arrange();
    h.selectResults.push([{ phone: PHONE, email: EMAIL }], [{ name: "Studio Ania", phone: null }], [{ id: "u-1" }]);
    h.notify.mockImplementation((...a: unknown[]) => h.realNotify!(...a));
  }

  it("brak flagi → tylko push, bez SMS", async () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", undefined);
    arrangeRealNotify();
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(200);
    expect(h.sendSms).not.toHaveBeenCalled();
    expect(h.sendPush).toHaveBeenCalledTimes(1);
    expect(body.cancellationDetails.clientNotification).toEqual({ notified: true, sms: "skipped", push: "sent" });
  });

  it('flaga "true" → SMS i push', async () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", "true");
    arrangeRealNotify();
    const { body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(h.sendSms).toHaveBeenCalledWith(
      expect.objectContaining({ clientPhone: PHONE, startTime: START, depositVariant: "none", clientId: CLIENT })
    );
    expect(body.cancellationDetails.clientNotification).toEqual({ notified: true, sms: "sent", push: "sent" });
  });

  it('flaga "true", SMS odrzucony i brak subskrypcji push → clientNotified false', async () => {
    vi.stubEnv("CANCELLATION_SMS_ENABLED", "true");
    arrangeRealNotify();
    h.sendSms.mockResolvedValue({ success: false, error: "Nie udało się wysłać SMS." });
    h.sendPush.mockResolvedValue({ success: false, sent: 0, failed: 0, error: "No subscriptions" });
    const { body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(body.cancellationDetails.clientNotified).toBe(false);
    expect(body.cancellationDetails.clientNotification).toEqual({ notified: false, sms: "failed", push: "skipped" });
  });
});

describe("DELETE — błędy bez wysyłki", () => {
  it("400: zły identyfikator", async () => {
    const res = await del("?notifyClient=true", "nie-uuid");

    expect(res.status).toBe(400);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("400: wizyta już odwołana", async () => {
    h.selectResults = [[{ appointment: appt({ status: "cancelled" }), client: { id: CLIENT }, employee: null, service: null }]];
    const { status, body } = await parseResponse<Body>(await del("?notifyClient=true"));

    expect(status).toBe(400);
    expect(body.code).toBe("APPOINTMENT_CANCELLED");
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("401: bez sesji", async () => {
    h.auth.mockResolvedValue(NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 }));
    const res = await del("?notifyClient=true");

    expect(res.status).toBe(401);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("403: odmowa z warstwy autoryzacji", async () => {
    h.auth.mockResolvedValue(NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 }));
    const res = await del("?notifyClient=true");

    expect(res.status).toBe(403);
    expect(h.cancelInTx).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("404: wizyta nie istnieje", async () => {
    h.selectResults = [[]];
    const res = await del("?notifyClient=true");

    expect(res.status).toBe(404);
    expect(h.notify).not.toHaveBeenCalled();
  });
});
