/**
 * PUT /api/appointments/[id]: przeniesienie wizyty tylko w grafiku pracownika
 * (godziny zmiany z work_schedules, czas salonu Europe/Warsaw przy procesie
 * w UTC). Wcześniej sprawdzał to tylko kalendarz w przeglądarce
 * (canMoveAppointmentTo); trasa sprawdzała kolizje i nieobecności.
 *
 * Kolejne select w transakcji: kolizje z wizytami, nieobecności, grafik.
 * Wiersze-fikstury przechodzą przez WHERE trasy (`sqlMatches`), więc grafik
 * innego pracownika nie trafia do sprawdzenia.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PUT } from "@/app/api/appointments/[id]/route";
import { createChainMock, createMockRequest, parseResponse } from "./helpers";
import { sqlMatches } from "./sql-predicate";

const SALON = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE = "22222222-2222-4222-8222-222222222222";
const OTHER_EMPLOYEE = "22222222-2222-4222-8222-999999999999";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";

const h = vi.hoisted(() => ({
  /** Wyniki kolejnych select (db i tx): każdy filtrowany przez WHERE trasy. */
  queue: [] as Record<string, unknown>[][],
  selectCalls: 0,
  /** Numer wywołania select, które rzuca (0 = żadne). */
  failAt: 0,
  insert: vi.fn(),
  update: vi.fn(),
  findOne: vi.fn(),
  salonCtx: vi.fn(),
  session: vi.fn(),
  calc: vi.fn(),
}));

function filteringChain(rows: Record<string, unknown>[]) {
  const c = createChainMock([]);
  let where: unknown;
  c.where = vi.fn((w: unknown) => {
    where = w;
    return c;
  });
  c.then = (resolve: (v: unknown[]) => unknown) =>
    resolve(where === undefined ? rows : rows.filter((r) => sqlMatches(where as Parameters<typeof sqlMatches>[0], r)));
  return c;
}

function nextSelect() {
  h.selectCalls++;
  if (h.failAt === h.selectCalls) throw new Error("db down");
  return filteringChain(h.queue.shift() ?? []);
}

// Blokadę rezerwacji online sprawdzają osobne testy (online-booking-block*).
vi.mock("@/lib/online-booking-block", () => ({ onlineBookingBlockResponse: async () => null }));
vi.mock("@/lib/db", () => {
  const select = () => nextSelect();
  return {
    db: {
      select,
      insert: (...a: unknown[]) => h.insert(...a),
      update: (...a: unknown[]) => h.update(...a),
    },
  };
});

vi.mock("@/lib/server/repository", () => {
  const tx = {
    select: () => nextSelect(),
    insert: (...a: unknown[]) => h.insert(...a),
    update: (...a: unknown[]) => h.update(...a),
  };
  return {
    forSalon: (salonId: string) => ({
      salonId,
      findOne: (...a: unknown[]) => h.findOne(...a),
      raw: (fn: (t: typeof tx) => unknown) => fn(tx),
    }),
  };
});

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: vi.fn().mockResolvedValue({ session: { user: { id: "owner-user" } }, user: { id: "owner-user" } }),
  isAuthError: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/salon-context", () => ({ getSalonContext: (...a: unknown[]) => h.salonCtx(...a) }));
vi.mock("@/lib/salon-refs", () => ({ assertSalonRefs: vi.fn(async () => null) }));
vi.mock("@/lib/session", () => ({ getOptionalSession: (...a: unknown[]) => h.session(...a) }));
vi.mock("@/lib/rate-limit", () => {
  const ok = { check: () => ({ success: true, remaining: 10, reset: 60000 }) };
  return { strictRateLimit: ok, apiRateLimit: ok, getClientIp: () => "127.0.0.1" };
});
vi.mock("@/lib/deposit-calculation", () => ({ calculateExpectedDeposit: (...a: unknown[]) => h.calc(...a) }));
vi.mock("@/lib/sms", () => ({ sendBookingConfirmationSms: vi.fn() }));
vi.mock("@/lib/waiting-list", () => ({ notifyWaitingList: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const SCHEDULE_CONFLICT = "Termin wykracza poza godziny pracy pracownika (9:00–17:00). Wybierz inną godzinę";
const DAY_OFF = "Pracownik nie pracuje w tym dniu. Wybierz inny dzień";
const TUESDAY = 2;
const SUNDAY = 0;

/** Wpis grafiku: kolumna do WHERE + pola zwracane. */
const shift = (dayOfWeek: number, startTime = "09:00", endTime = "17:00", employee = EMPLOYEE) => ({
  employee_id: employee,
  dayOfWeek,
  startTime,
  endTime,
});
const block = (start: string, end: string) => ({
  id: "bbbbbbbb-0000-4000-8000-000000000001",
  employee_id: EMPLOYEE,
  salon_id: SALON,
  start_time: new Date(start),
  end_time: new Date(end),
  blockType: "vacation",
  reason: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TZ", "UTC");
  h.queue.length = 0;
  h.selectCalls = 0;
  h.failAt = 0;
  h.salonCtx.mockResolvedValue({ salonId: SALON, role: "owner" });
  h.update.mockReturnValue(createChainMock([{ id: APPOINTMENT }]));
  // Istniejąca wizyta: wtorek 2026-12-01, 12:00–13:00 w Warszawie (11:00Z–12:00Z).
  h.findOne.mockResolvedValue({
    id: APPOINTMENT,
    salonId: SALON,
    employeeId: EMPLOYEE,
    status: "scheduled",
    startTime: new Date("2026-12-01T11:00:00Z"),
    endTime: new Date("2026-12-01T12:00:00Z"),
    notes: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function put(body: Record<string, unknown>) {
  return PUT(
    createMockRequest(`http://localhost:3000/api/appointments/${APPOINTMENT}`, { method: "PUT", body }),
    { params: Promise.resolve({ id: APPOINTMENT }) }
  );
}
const move = (startTime: string, endTime: string, extra: Record<string, unknown> = {}) =>
  put({ startTime, endTime, ...extra });

describe("PUT /api/appointments/[id] — grafik pracownika", () => {
  it("proces naprawdę działa w UTC", () => {
    expect(new Date("2026-12-01T08:00:00Z").getHours()).toBe(8);
  });

  it("w grafiku (9:00–10:00 w Warszawie = 08:00Z) → 200, zapis", async () => {
    h.queue.push([], [], [shift(TUESDAY)]);
    const res = await move("2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z");
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.selectCalls).toBe(3);
  });

  it("koniec równo z końcem zmiany (16:00–17:00) → 200", async () => {
    h.queue.push([], [], [shift(TUESDAY)]);
    expect((await move("2026-12-01T15:00:00Z", "2026-12-01T16:00:00Z")).status).toBe(200);
  });

  it.each([
    ["17:00–18:00 w Warszawie (16:00Z — według zegara UTC byłoby w grafiku)", "2026-12-01T16:00:00Z", "2026-12-01T17:00:00Z"],
    ["8:30–9:30 w Warszawie", "2026-12-01T07:30:00Z", "2026-12-01T08:30:00Z"],
    ["16:30–17:30 w Warszawie (wychodzi poza koniec zmiany)", "2026-12-01T15:30:00Z", "2026-12-01T16:30:00Z"],
  ])("poza godzinami: %s → 409 z komunikatem, bez zapisu", async (_n, start, end) => {
    h.queue.push([], [], [shift(TUESDAY)]);
    const { status, body } = await parseResponse<{ success: boolean; error: string }>(await move(start, end));
    expect(status).toBe(409);
    expect(body).toEqual({ success: false, error: SCHEDULE_CONFLICT });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("dzień bez zmiany (środa) → 409 dzień wolny", async () => {
    h.queue.push([], [], [shift(TUESDAY)]);
    const { status, body } = await parseResponse<{ error: string }>(
      await move("2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z")
    );
    expect(status).toBe(409);
    expect(body.error).toBe(DAY_OFF);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("w nieobecności (urlop) w godzinach zmiany → 409 nieobecności, grafik nieodpytywany", async () => {
    h.queue.push([], [block("2026-12-01T07:00:00Z", "2026-12-01T17:00:00Z")], [shift(TUESDAY)]);
    const { status, body } = await parseResponse<{ error: string }>(
      await move("2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z")
    );
    expect(status).toBe(409);
    expect(body.error).toBe("Pracownik ma urlop w tym terminie");
    expect(h.selectCalls).toBe(2);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("inny pracownik bez grafiku tego dnia (pracuje tylko w poniedziałki) → 409 dzień wolny", async () => {
    // Grafik obecnego pracownika obejmuje termin — liczy się grafik NOWEGO.
    h.queue.push([], [], [shift(TUESDAY), shift(1, "09:00", "17:00", OTHER_EMPLOYEE)]);
    const { status, body } = await parseResponse<{ error: string }>(await put({ employeeId: OTHER_EMPLOYEE }));
    expect(status).toBe(409);
    expect(body.error).toBe(DAY_OFF);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("inny pracownik, w którego grafiku termin się mieści → 200", async () => {
    h.queue.push([], [], [shift(1), shift(TUESDAY, "10:00", "14:00", OTHER_EMPLOYEE)]);
    expect((await put({ employeeId: OTHER_EMPLOYEE })).status).toBe(200);
  });

  it("pracownik bez żadnego grafiku → bez ograniczeń (jak siatka kalendarza), 200", async () => {
    h.queue.push([], [], [shift(TUESDAY, "09:00", "17:00", OTHER_EMPLOYEE)]);
    expect((await move("2026-12-01T21:00:00Z", "2026-12-01T22:00:00Z")).status).toBe(200);
  });

  it("samo endTime wydłużone poza zmianę (12:00–17:30) → 409", async () => {
    h.queue.push([], [], [shift(TUESDAY)]);
    expect((await put({ endTime: "2026-12-01T16:30:00Z" })).status).toBe(409);
  });

  it("rola pracownika przenosi własną wizytę poza swój grafik → 409", async () => {
    h.salonCtx.mockResolvedValue({ salonId: SALON, role: "employee", employeeId: EMPLOYEE, userId: "emp-user" });
    h.queue.push([], [], [shift(TUESDAY)]);
    expect((await move("2026-12-01T17:00:00Z", "2026-12-01T18:00:00Z")).status).toBe(409);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("przywrócenie anulowanej wizyty leżącej poza grafikiem → 409", async () => {
    h.findOne.mockResolvedValue({
      id: APPOINTMENT,
      salonId: SALON,
      employeeId: EMPLOYEE,
      status: "cancelled",
      startTime: new Date("2026-12-01T18:00:00Z"),
      endTime: new Date("2026-12-01T19:00:00Z"),
      notes: null,
    });
    h.queue.push([], [], [shift(TUESDAY)]);
    expect((await put({ status: "scheduled" })).status).toBe(409);
  });

  it("błąd zapytania o grafik → 500, bez zapisu", async () => {
    h.queue.push([], []);
    h.failAt = 3;
    const res = await move("2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z");
    expect(res.status).toBe(500);
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe("PUT /api/appointments/[id] — grafik w dni zmiany czasu (niedziela 9–17)", () => {
  it.each([
    ["2026-03-29, 07:00Z = 9:00 CEST", "2026-03-29T07:00:00Z", "2026-03-29T08:00:00Z", 200],
    ["2026-03-29, 15:00Z = 17:00 CEST", "2026-03-29T15:00:00Z", "2026-03-29T16:00:00Z", 409],
    ["2026-10-25, 08:00Z = 9:00 CET", "2026-10-25T08:00:00Z", "2026-10-25T09:00:00Z", 200],
    ["2026-10-25, 07:00Z = 8:00 CET", "2026-10-25T07:00:00Z", "2026-10-25T08:00:00Z", 409],
  ])("%s → %i", async (_n, start, end, expected) => {
    h.queue.push([], [], [shift(SUNDAY)]);
    expect((await move(start, end)).status).toBe(expected);
  });
});

describe("PUT /api/appointments/[id] — bez zmiany terminu grafik nieodpytywany", () => {
  // Istniejąca wizyta 12:00–13:00 we wtorek; grafik obejmujący tylko środę
  // odrzuciłby każdy termin wtorkowy, gdyby był odpytany.
  const wednesdayOnly = [shift(3)];

  it("sama notatka (dialog wysyła też ten sam termin i pracownika) → 200, tylko kolizje", async () => {
    h.queue.push([], [], wednesdayOnly);
    const res = await put({
      startTime: "2026-12-01T11:00:00Z",
      endTime: "2026-12-01T12:00:00Z",
      employeeId: EMPLOYEE,
      notes: "kawa",
    });
    expect(res.status).toBe(200);
    expect(h.selectCalls).toBe(1);
  });

  it("sama zmiana statusu (scheduled → confirmed) → 200, tylko kolizje", async () => {
    h.queue.push([], [], wednesdayOnly);
    expect((await put({ status: "confirmed" })).status).toBe(200);
    expect(h.selectCalls).toBe(1);
  });

  it("anulacja → 200, tylko kolizje", async () => {
    h.queue.push([], [], wednesdayOnly);
    expect((await put({ status: "cancelled" })).status).toBe(200);
    expect(h.selectCalls).toBe(1);
  });
});
