// @vitest-environment node
/**
 * GET /api/salons/[id]/free-slots — pasek „Wolne dziś i jutro”.
 *
 * Trasa publiczna (bez logowania, jak available-slots), więc 401 i 403 nie
 * występują: test sprawdza, że odpowiedź nie zależy od sesji. Flaga
 * SLOT_ANNOUNCEMENTS: tylko "on" otwiera trasę, inaczej 404. Odczyt danych
 * (`loadFreeSlots`) ma własny test; tu atrapa.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

const m = vi.hoisted(() => ({
  loadFreeSlots: vi.fn(),
  isOnlineBookingOpen: vi.fn(),
  checkAsync: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/lib/server/free-slots", () => ({ loadFreeSlots: m.loadFreeSlots }));
vi.mock("@/lib/salon-write-access", () => ({ isOnlineBookingOpen: m.isOnlineBookingOpen }));
vi.mock("@/lib/rate-limit", () => ({
  apiRateLimit: { checkAsync: m.checkAsync },
  getClientIp: () => "127.0.0.1",
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// Sesja nie jest czytana — atrapa tylko po to, by sprawdzić, że nikt jej nie woła.
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));

import { GET } from "@/app/api/salons/[id]/free-slots/route";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EMP = "11111111-1111-4111-8111-111111111111";

function call(id: string) {
  return GET(new Request(`http://localhost/api/salons/${id}/free-slots`), { params: Promise.resolve({ id }) });
}

function found(days: { date: string; slots: { time: string; employeeId: string }[] }[]) {
  return { found: true, salon: { id: SALON, name: "Salon", slug: "salon" }, service: null, days };
}

const MANY = ["09:00", "09:15", "09:30", "09:45", "10:00", "10:15", "10:30", "10:45"].map((time) => ({
  time,
  employeeId: EMP,
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
  m.checkAsync.mockResolvedValue({ success: true, remaining: 59, reset: 60000 });
  m.isOnlineBookingOpen.mockResolvedValue(true);
  m.loadFreeSlots.mockResolvedValue(found([{ date: "2026-12-05", slots: MANY }, { date: "2026-12-06", slots: [] }]));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/salons/[id]/free-slots", () => {
  it("200: dziś i jutro, najwyżej 6 najwcześniejszych godzin na dzień, bez danych salonu", async () => {
    const res = await call(SALON);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.days).toHaveLength(2);
    expect(json.data.days[0].slots.map((s: { time: string }) => s.time)).toEqual(MANY.slice(0, 6).map((s) => s.time));
    expect(json.data.days[1].slots).toEqual([]);
    expect(json.data.salon).toBeUndefined();
    const [salonId, options] = m.loadFreeSlots.mock.calls[0]!;
    expect(salonId).toBe(SALON);
    expect(options.serviceId).toBeNull();
    expect(options.days).toHaveLength(2);
  });

  it("publiczna: odpowiedź bez sesji (401/403 nie występują)", async () => {
    const res = await call(SALON);
    expect(res.status).toBe(200);
    expect(m.getSession).not.toHaveBeenCalled();
  });

  it("salon demonstracyjny: wolne terminy publiczne jak w available-slots", async () => {
    const res = await call(DEMO_SALON_ID);
    expect(res.status).toBe(200);
    expect(m.loadFreeSlots).toHaveBeenCalledWith(DEMO_SALON_ID, expect.anything());
  });

  it("rezerwacja online wstrzymana: puste dni (pasek znika)", async () => {
    m.isOnlineBookingOpen.mockResolvedValue(false);
    const json = await (await call(SALON)).json();
    expect(json.data.days.every((d: { slots: unknown[] }) => d.slots.length === 0)).toBe(true);
  });

  it("400: zły format id (przed bazą)", async () => {
    const res = await call("nie-uuid");
    expect(res.status).toBe(400);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("404: salon nie istnieje", async () => {
    m.loadFreeSlots.mockResolvedValue({ found: false, reason: "salon" });
    expect((await call(SALON)).status).toBe(404);
  });

  it.each([undefined, "", "On", "true"])("404: flaga wyłączona (%s) — bez odczytu bazy", async (value) => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", value);
    const res = await call(SALON);
    expect(res.status).toBe(404);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("429: limit zapytań z jednego adresu", async () => {
    m.checkAsync.mockResolvedValue({ success: false, remaining: 0, reset: 30000 });
    const res = await call(SALON);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
  });

  it("500: błąd bazy", async () => {
    m.loadFreeSlots.mockRejectedValue(new Error("db down"));
    const res = await call(SALON);
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
  });
});
