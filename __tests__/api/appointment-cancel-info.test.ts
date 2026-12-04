/**
 * GET /api/appointments/[id]/cancel-info — dane okna odwołania wizyty przez
 * salon. Ten plik pilnuje pól dodanych dla SMS z telefonu salonu po
 * odwołaniu: pracownik wizyty, gość bez konta (imię, telefon) i samo imię
 * klienta (treść SMS bez nazwiska) — oraz statusów 401/404/400/500.
 * Pracownik (rola ograniczona) dostaje dane okna tylko przy własnej wizycie:
 * cudza wizyta i konto bez rekordu employees dają 404 bez danych klienta
 * (ta sama reguła co GET /api/appointments/[id]).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const h = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getSalonContext: vi.fn(),
  forSalon: vi.fn(),
  /** Wyniki kolejnych tx.select(...) w transakcji trasy: [wizyta], [płatności]. */
  selectResults: [] as unknown[][],
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: h.requireAuth,
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: h.getSalonContext }));
vi.mock("@/lib/server/repository", () => ({ forSalon: h.forSalon }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { GET } from "@/app/api/appointments/[id]/cancel-info/route";

const SALON_ID = "salon-a";

/** Kontekst salonu z sesji; domyślnie właściciel. */
function salonCtx(role: "owner" | "receptionist" | "employee", employeeId: string | null) {
  return { salonId: SALON_ID, role, employeeId, userId: `user-${role}` };
}

/** Dane klienta i gościa, które nie mogą wyjść poza uprawnionego. */
const PII = ["+48000600701", "+48000600702", "Anna", "Kowalska", "Ola"];

/** Łańcuch zapytania Drizzle: .limit() i samo await zwracają ten sam wynik. */
function queryChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const method of ["from", "leftJoin", "where"]) chain[method] = () => chain;
  chain.limit = async () => result;
  chain.then = (resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

function appointmentRow(overrides: Record<string, unknown> = {}) {
  return {
    appointment: {
      id: "appt-1",
      status: "scheduled",
      employeeId: "emp-1",
      guestName: null,
      guestPhone: null,
      startTime: new Date(Date.now() + 48 * 3600_000),
      endTime: new Date(Date.now() + 49 * 3600_000),
      depositAmount: null,
      depositPaid: false,
      ...overrides,
    },
    client: { id: "c-1", firstName: "Anna", lastName: "Kowalska", phone: "+48000600701", email: null },
    employee: { id: "emp-1", firstName: "Marta", lastName: "Nowak" },
    service: { id: "s-1", name: "Strzyżenie", basePrice: "100.00" },
  };
}

async function call(id = "appt-1") {
  const res = await GET(new Request(`http://localhost/api/appointments/${id}/cancel-info`), {
    params: Promise.resolve({ id }),
  });
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.selectResults = [];
  h.requireAuth.mockResolvedValue({ userId: "owner-a" });
  h.getSalonContext.mockResolvedValue(salonCtx("owner", null));
  h.forSalon.mockImplementation(() => ({
    raw: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ select: () => queryChain(h.selectResults.shift() ?? []) }),
  }));
});

describe("GET /api/appointments/[id]/cancel-info", () => {
  it("200: pracownik, imię klienta bez nazwiska i pola gościa dla SMS", async () => {
    h.selectResults.push([appointmentRow()], []);

    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      appointmentId: "appt-1",
      status: "scheduled",
      employeeId: "emp-1",
      guestName: null,
      guestPhone: null,
      client: { id: "c-1", name: "Anna Kowalska", firstName: "Anna", phone: "+48000600701" },
    });
    expect(h.forSalon).toHaveBeenCalledWith(SALON_ID);
  });

  it("200: gość bez konta — guestName i guestPhone z wizyty, client null", async () => {
    h.selectResults.push([{ ...appointmentRow({ guestName: "Ola", guestPhone: "+48000600702" }), client: null }], []);

    const { body } = await call();

    expect(body.data.client).toBeNull();
    expect(body.data.guestName).toBe("Ola");
    expect(body.data.guestPhone).toBe("+48000600702");
  });

  it("401: bez sesji — bez odczytu bazy", async () => {
    h.requireAuth.mockResolvedValue(NextResponse.json({ success: false }, { status: 401 }));

    expect((await call()).status).toBe(401);
    expect(h.forSalon).not.toHaveBeenCalled();
  });

  it("404: konto bez salonu", async () => {
    h.getSalonContext.mockResolvedValue(null);

    expect((await call()).status).toBe(404);
    expect(h.forSalon).not.toHaveBeenCalled();
  });

  it("404: wizyty nie ma w salonie z sesji", async () => {
    h.selectResults.push([], []);

    const { status, body } = await call("appt-obcy");
    expect(status).toBe(404);
    expect(body.success).toBe(false);
  });

  it("400: wizyta już odwołana — bez danych klienta w odpowiedzi", async () => {
    h.selectResults.push([appointmentRow({ status: "cancelled" })], []);

    const { status, body } = await call();
    expect(status).toBe(400);
    expect(JSON.stringify(body)).not.toContain("+48000600701");
  });

  describe("rola wołającego", () => {
    /** Wizyta pracownika emp-1 z klientem i polami gościa. */
    function pushRowOf(employeeId: string | null) {
      h.selectResults.push(
        [appointmentRow({ employeeId, guestName: "Ola", guestPhone: "+48000600702" })],
        []
      );
    }

    function expectNoPii(body: unknown) {
      const text = JSON.stringify(body);
      for (const value of PII) expect(text).not.toContain(value);
    }

    it("404: pracownik przy cudzej wizycie — bez danych klienta i gościa", async () => {
      h.getSalonContext.mockResolvedValue(salonCtx("employee", "emp-2"));
      pushRowOf("emp-1");

      const { status, body } = await call();
      expect(status).toBe(404);
      expect(body.success).toBe(false);
      expectNoPii(body);
    });

    it("404: pracownik przy wizycie bez przypisanego pracownika", async () => {
      h.getSalonContext.mockResolvedValue(salonCtx("employee", "emp-2"));
      pushRowOf(null);

      const { status, body } = await call();
      expect(status).toBe(404);
      expectNoPii(body);
    });

    it("404: konto o roli ograniczonej bez rekordu employees (fail-closed)", async () => {
      h.getSalonContext.mockResolvedValue(salonCtx("employee", null));
      pushRowOf("emp-1");

      const { status, body } = await call();
      expect(status).toBe(404);
      expectNoPii(body);
    });

    it("404: cudza wizyta ma tę samą odpowiedź co nieistniejąca", async () => {
      h.getSalonContext.mockResolvedValue(salonCtx("employee", "emp-2"));
      pushRowOf("emp-1");
      const foreign = await call();

      h.selectResults = [[], []];
      const missing = await call("appt-brak");

      expect(foreign).toEqual(missing);
    });

    it("200: pracownik przy własnej wizycie dostaje dane okna", async () => {
      h.getSalonContext.mockResolvedValue(salonCtx("employee", "emp-1"));
      pushRowOf("emp-1");

      const { status, body } = await call();
      expect(status).toBe(200);
      expect(body.data).toMatchObject({
        employeeId: "emp-1",
        guestName: "Ola",
        guestPhone: "+48000600702",
        client: { firstName: "Anna", phone: "+48000600701" },
      });
    });

    it.each([
      ["właściciel bez rekordu pracownika", salonCtx("owner", null)],
      ["właściciel z własnym rekordem", salonCtx("owner", "emp-9")],
      ["recepcja", salonCtx("receptionist", "emp-9")],
    ])("200: %s widzi wizytę innego pracownika", async (_label, ctx) => {
      h.getSalonContext.mockResolvedValue(ctx);
      pushRowOf("emp-1");

      const { status, body } = await call();
      expect(status).toBe(200);
      expect(body.data.employeeId).toBe("emp-1");
      expect(body.data.guestPhone).toBe("+48000600702");
    });

    it("forSalon dostaje salon z kontekstu sesji", async () => {
      h.getSalonContext.mockResolvedValue(salonCtx("employee", "emp-1"));
      pushRowOf("emp-1");

      await call();
      expect(h.forSalon).toHaveBeenCalledWith(SALON_ID);
    });
  });

  it("500: błąd bazy — bez szczegółów błędu w odpowiedzi", async () => {
    h.forSalon.mockImplementation(() => ({
      raw: async () => {
        throw new Error("connection refused");
      },
    }));

    const { status, body } = await call();
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("connection refused");
    expect(h.logger.error).toHaveBeenCalled();
  });

  it("500: log tylko z nazwą i kodem błędu, bez treści zapytania i parametrów", async () => {
    h.forSalon.mockImplementation(() => ({
      raw: async () => {
        throw Object.assign(new Error("Failed query: select ...\nparams: Anna,+48000600701"), {
          cause: { code: "57014" },
        });
      },
    }));

    const { status } = await call();
    expect(status).toBe(500);
    expect(h.logger.error).toHaveBeenCalledTimes(1);
    const [message, meta] = h.logger.error.mock.calls[0]!;
    expect(message).toBe("[Appointments API] Database error");
    expect(meta).toEqual({ errorName: "Error", errorCode: "57014" });
    const logged = JSON.stringify(h.logger.error.mock.calls);
    expect(logged).not.toContain("Failed query");
    expect(logged).not.toContain("+48000600701");
  });
});
