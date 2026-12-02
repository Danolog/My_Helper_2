/**
 * GET /api/appointments/[id]/cancel-info — dane okna odwołania wizyty przez
 * salon. Ten plik pilnuje pól dodanych dla SMS z telefonu salonu po
 * odwołaniu: pracownik wizyty, gość bez konta (imię, telefon) i samo imię
 * klienta (treść SMS bez nazwiska) — oraz statusów 401/404/400/500.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const h = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getUserSalonId: vi.fn(),
  forSalon: vi.fn(),
  /** Wyniki kolejnych tx.select(...) w transakcji trasy: [wizyta], [płatności]. */
  selectResults: [] as unknown[][],
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: h.requireAuth,
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: h.getUserSalonId }));
vi.mock("@/lib/server/repository", () => ({ forSalon: h.forSalon }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { GET } from "@/app/api/appointments/[id]/cancel-info/route";

const SALON_ID = "salon-a";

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
  h.getUserSalonId.mockResolvedValue(SALON_ID);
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
    h.getUserSalonId.mockResolvedValue(null);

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
});
