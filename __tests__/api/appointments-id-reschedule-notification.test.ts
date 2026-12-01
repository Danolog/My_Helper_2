/**
 * PUT /api/appointments/[id] z `notifyClient` — powiadomienie klienta o przeniesieniu.
 *
 * - Wysyłka po udanym zapisie, tylko gdy zapisany wiersz ma inny start albo
 *   pracownika, tego samego klienta, jest zaplanowany i zaczyna się po „teraz”
 *   (zegar zamrożony na NOW); argumenty z zapisanego wiersza.
 * - Bez flagi (dialog edycji, notatki) — bez wysyłki i bez pola `clientNotification`.
 * - Wynik wysyłki (także rzucony błąd) nie zmienia odpowiedzi 200.
 * - Flaga inna niż boolean → 400; 401, 403, 404 i 409 — bez wysyłki.
 *
 * Atrapą jest baza (forSalon), sesja, kontekst salonu i sama wysyłka
 * (`notifyClientAboutReschedule`); `rescheduledClientId` jest prawdziwy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";
import { createMockRequest, createRouteParams, makeAppointment, parseResponse } from "./helpers";

const SALON = "11111111-1111-4111-8111-111111111111";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const EMPLOYEE = "22222222-2222-4222-8222-222222222222";
const OTHER_EMPLOYEE = "77777777-7777-4777-8777-777777777777";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const OTHER_CLIENT = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  salonCtx: vi.fn(),
  refs: vi.fn(),
  findOne: vi.fn(),
  /** Kolejne wyniki tx.select (kolizje, blokady czasu). */
  selectResults: [] as unknown[][],
  /** Wynik tx.update(...).returning(). */
  updated: [] as Record<string, unknown>[],
  notify: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => h.auth(...a),
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: (...a: unknown[]) => h.salonCtx(...a) }));
vi.mock("@/lib/salon-refs", () => ({ assertSalonRefs: (...a: unknown[]) => h.refs(...a) }));
vi.mock("@/lib/server/repository", () => {
  const select = () => {
    const chain: Record<string, unknown> = {};
    for (const m of ["from", "where", "limit", "leftJoin", "innerJoin", "for", "orderBy"]) chain[m] = () => chain;
    chain.then = (resolve: (v: unknown) => unknown) => resolve(h.selectResults.shift() ?? []);
    return chain;
  };
  const update = () => {
    const chain: Record<string, unknown> = {};
    for (const m of ["set", "where", "returning"]) chain[m] = () => chain;
    chain.then = (resolve: (v: unknown) => unknown) => resolve(h.updated);
    return chain;
  };
  const tx = { select, update };
  return {
    forSalon: (salonId: string) => ({
      salonId,
      findOne: (...a: unknown[]) => h.findOne(...a),
      raw: (fn: (t: typeof tx) => unknown) => Promise.resolve().then(() => fn(tx)),
    }),
  };
});
vi.mock("@/lib/appointment-reschedule-notification", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/appointment-reschedule-notification")>();
  return { ...actual, notifyClientAboutReschedule: (...a: unknown[]) => h.notify(...a) };
});
vi.mock("@/lib/deposit-status-events", () => ({ recordDepositStatusEvent: vi.fn() }));
vi.mock("@/lib/refund", () => ({ refundAppointmentDeposits: vi.fn() }));
vi.mock("@/lib/salon-cancellation", () => ({
  AppointmentMarkedNoShowError: class extends Error {},
  buildSalonCancellationSms: vi.fn(),
  cancelAppointmentInTx: vi.fn(),
  expireCheckoutSessions: vi.fn(),
}));
vi.mock("@/lib/waiting-list", () => ({ notifyWaitingList: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { PUT } from "@/app/api/appointments/[id]/route";

const AUTH = { session: { id: "s-1" }, user: { id: "u-owner" } };
const OWNER_CTX = { salonId: SALON, userId: "u-owner", role: "owner", employeeId: null };
const EMPLOYEE_CTX = { salonId: SALON, userId: "u-emp", role: "employee", employeeId: EMPLOYEE };

const OLD_START = "2026-12-07T09:00:00.000Z";
const OLD_END = "2026-12-07T10:00:00.000Z";
const NEW_START = "2026-12-08T13:30:00.000Z";
const NEW_END = "2026-12-08T14:30:00.000Z";

/** „Teraz” w trasie: przed OLD_START i NEW_START. */
const NOW = new Date("2026-12-01T12:00:00.000Z");
const PAST_START = "2026-11-30T09:00:00.000Z";
const PAST_END = "2026-11-30T10:00:00.000Z";

const SENT = { notified: true, sms: "sent", push: "skipped" };

const existing = (overrides: Record<string, unknown> = {}) =>
  makeAppointment({
    id: APPOINTMENT,
    salonId: SALON,
    clientId: CLIENT,
    employeeId: EMPLOYEE,
    startTime: new Date(OLD_START),
    endTime: new Date(OLD_END),
    ...overrides,
  });

/** Wiersz po zapisie: `existing` z nadpisanymi polami. */
function savedRow(overrides: Record<string, unknown> = {}) {
  return existing({ startTime: new Date(NEW_START), endTime: new Date(NEW_END), ...overrides });
}

function put(body: unknown) {
  return PUT(
    createMockRequest(`http://localhost/api/appointments/${APPOINTMENT}`, { method: "PUT", body }),
    createRouteParams(APPOINTMENT)
  );
}

type Body = {
  success: boolean;
  error?: string;
  clientNotification?: Record<string, unknown> | null;
};

beforeEach(() => {
  vi.clearAllMocks();
  // Tylko Date: trasa liczy „teraz” przez new Date(); timery i mikrozadania bez zmian.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.auth.mockResolvedValue(AUTH);
  h.salonCtx.mockResolvedValue(OWNER_CTX);
  h.refs.mockResolvedValue(null);
  h.findOne.mockResolvedValue(existing());
  h.selectResults = [];
  h.updated = [savedRow()];
  h.notify.mockResolvedValue(SENT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PUT /api/appointments/[id] — powiadomienie o przeniesieniu (200)", () => {
  it("notifyClient: true i nowy termin → wysyłka z danymi zapisanego wiersza, wynik w odpowiedzi", async () => {
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, employeeId: EMPLOYEE, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith({
      salonId: SALON,
      appointmentId: APPOINTMENT,
      clientId: CLIENT,
      newStartTime: new Date(NEW_START),
    });
    expect(body.clientNotification).toEqual(SENT);
  });

  it("zmiana samego pracownika też jest przeniesieniem", async () => {
    h.updated = [existing({ employeeId: OTHER_EMPLOYEE })];
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: OLD_START, endTime: OLD_END, employeeId: OTHER_EMPLOYEE, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(body.clientNotification).toEqual(SENT);
  });

  it("notifyClient: false → bez wysyłki i bez pola clientNotification", async () => {
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, employeeId: EMPLOYEE, notifyClient: false })
    );

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty("clientNotification");
  });

  it("brak flagi (dialog edycji) → bez wysyłki i bez pola clientNotification", async () => {
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, employeeId: EMPLOYEE })
    );

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty("clientNotification");
  });

  it("termin i pracownik bez zmian (np. sama notatka) → bez wysyłki, clientNotification: null", async () => {
    h.updated = [existing({ notes: "kawa" })];
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: OLD_START, endTime: OLD_END, employeeId: EMPLOYEE, notes: "kawa", notifyClient: true })
    );

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.clientNotification).toBeNull();
  });

  it("wizyta bez klienta → bez wysyłki, clientNotification: null", async () => {
    h.findOne.mockResolvedValue(existing({ clientId: null }));
    h.updated = [savedRow({ clientId: null })];
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.clientNotification).toBeNull();
  });

  it("nowy start w przeszłości → bez wysyłki, clientNotification: null", async () => {
    h.updated = [savedRow({ startTime: new Date(PAST_START), endTime: new Date(PAST_END) })];
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: PAST_START, endTime: PAST_END, employeeId: EMPLOYEE, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.clientNotification).toBeNull();
  });

  it("wizyta z przeszłości przeniesiona na przyszły termin → wysyłka", async () => {
    h.findOne.mockResolvedValue(existing({ startTime: new Date(PAST_START), endTime: new Date(PAST_END) }));
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, employeeId: EMPLOYEE, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ newStartTime: new Date(NEW_START) }));
    expect(body.clientNotification).toEqual(SENT);
  });

  it("zmiana klienta w tym samym żądaniu → bez wysyłki, clientNotification: null", async () => {
    h.updated = [savedRow({ clientId: OTHER_CLIENT })];
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, employeeId: EMPLOYEE, clientId: OTHER_CLIENT, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(h.notify).not.toHaveBeenCalled();
    expect(body.clientNotification).toBeNull();
  });

  it("wysyłka nieudana → 200, przeniesienie zapisane, notified: false w odpowiedzi", async () => {
    const failed = { notified: false, sms: "failed", push: "skipped" };
    h.notify.mockResolvedValue(failed);
    const { status, body } = await parseResponse<Body & { data: Record<string, unknown> }>(
      await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.startTime).toBe(NEW_START);
    expect(body.clientNotification).toEqual(failed);
  });

  it("wysyłka rzuca → 200, oba kanały failed, log bez treści błędu", async () => {
    h.notify.mockRejectedValue(new Error("tel. +48600100200"));
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: true })
    );

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.clientNotification).toEqual({ notified: false, sms: "failed", push: "failed" });
    expect(h.logger.error).toHaveBeenCalledWith(
      "[Appointments API] Reschedule notification threw",
      expect.objectContaining({ appointmentId: APPOINTMENT })
    );
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain("+48600100200");
  });
});

describe("PUT /api/appointments/[id] — notifyClient: błędy bez wysyłki", () => {
  it.each([["true"], [1], [null]])("notifyClient = %j → 400", async (value) => {
    const { status, body } = await parseResponse<Body>(
      await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: value })
    );

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("401 bez sesji", async () => {
    h.auth.mockResolvedValue(NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 }));
    const res = await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: true });

    expect(res.status).toBe(401);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("403: pracownik przepisuje wizytę na innego pracownika", async () => {
    h.salonCtx.mockResolvedValue(EMPLOYEE_CTX);
    const res = await put({ startTime: NEW_START, endTime: NEW_END, employeeId: OTHER_EMPLOYEE, notifyClient: true });

    expect(res.status).toBe(403);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("404: wizyta nie istnieje", async () => {
    h.findOne.mockResolvedValue(null);
    const res = await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: true });

    expect(res.status).toBe(404);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("409: kolizja z inną wizytą — nic nie zapisane, bez wysyłki", async () => {
    h.selectResults = [[{ id: "88888888-8888-4888-8888-888888888888" }]];
    const res = await put({ startTime: NEW_START, endTime: NEW_END, notifyClient: true });

    expect(res.status).toBe(409);
    expect(h.notify).not.toHaveBeenCalled();
  });
});
