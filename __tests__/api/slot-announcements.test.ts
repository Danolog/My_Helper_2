// @vitest-environment node
/**
 * GET /api/slot-announcements — ekran „Ogłoś okienko” w panelu.
 *
 * Salon wyłącznie z sesji (`requireSalonStaff`; jej statusy 401/403/404 ma
 * własny test — tu atrapa zwraca gotową odpowiedź bramki). Flaga
 * SLOT_ANNOUNCEMENTS: tylko "on", inaczej 404 przed bramką i bazą.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireSalonStaff: vi.fn(),
  loadFreeSlots: vi.fn(),
  listActiveServices: vi.fn(),
}));

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: m.requireSalonStaff }));
vi.mock("@/lib/server/free-slots", () => ({
  loadFreeSlots: m.loadFreeSlots,
  listActiveServices: m.listActiveServices,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/api/slot-announcements/route";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_SALON = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SERVICE = "11111111-1111-4111-8111-111111111111";
const EMP = "22222222-2222-4222-8222-222222222222";

function call(query = "") {
  return GET(new Request(`http://localhost/api/slot-announcements${query}`));
}

function deny(status: number, error: string) {
  return { error: NextResponse.json({ success: false, error }, { status }) };
}

const DAYS = [
  { date: "2026-12-05", slots: [{ time: "14:00", employeeId: EMP }] },
  { date: "2026-12-06", slots: [] },
  { date: "2026-12-07", slots: [] },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
  m.requireSalonStaff.mockResolvedValue({ ctx: { salonId: SALON, userId: "u1", role: "owner" } });
  m.loadFreeSlots.mockResolvedValue({
    found: true,
    salon: { id: SALON, name: "Studio", slug: "studio" },
    service: null,
    days: DAYS,
  });
  m.listActiveServices.mockResolvedValue([{ id: SERVICE, name: "Manicure", duration: 60 }]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/slot-announcements", () => {
  it("200: salon z sesji, trzy dni, lista usług, „dowolna” usługa", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({
      salon: { id: SALON, name: "Studio", slug: "studio" },
      service: null,
      services: [{ id: SERVICE, name: "Manicure", duration: 60 }],
      days: DAYS,
    });
    const [salonId, options] = m.loadFreeSlots.mock.calls[0]!;
    expect(salonId).toBe(SALON);
    expect(options).toMatchObject({ serviceId: null });
    expect(options.days).toHaveLength(3);
    expect(m.listActiveServices).toHaveBeenCalledWith(SALON);
  });

  it("200: wybrana usługa trafia do odczytu", async () => {
    await call(`?serviceId=${SERVICE}`);
    expect(m.loadFreeSlots.mock.calls[0]![1]).toMatchObject({ serviceId: SERVICE });
  });

  it("salon zawsze z sesji — parametr salonId z adresu nie ma znaczenia", async () => {
    await call(`?salonId=${OTHER_SALON}`);
    expect(m.loadFreeSlots.mock.calls[0]![0]).toBe(SALON);
  });

  it("bramka bez opcji ról: każdy członek personelu salonu", async () => {
    await call();
    expect(m.requireSalonStaff).toHaveBeenCalledWith();
  });

  it("400: zły format serviceId", async () => {
    const res = await call("?serviceId=abc");
    expect(res.status).toBe(400);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("401: bez sesji", async () => {
    m.requireSalonStaff.mockResolvedValue(deny(401, "Wymagane logowanie"));
    expect((await call()).status).toBe(401);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("403: konto z kilkoma rekordami pracownika", async () => {
    m.requireSalonStaff.mockResolvedValue(deny(403, "Brak uprawnien"));
    expect((await call()).status).toBe(403);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("404: konto bez salonu", async () => {
    m.requireSalonStaff.mockResolvedValue(deny(404, "Salon not found"));
    expect((await call()).status).toBe(404);
  });

  it("404: usługa spoza salonu albo nieaktywna", async () => {
    m.loadFreeSlots.mockResolvedValue({ found: false, reason: "service" });
    const res = await call(`?serviceId=${SERVICE}`);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Usługa nie znaleziona");
  });

  it.each([undefined, "", "ON", "1"])("404: flaga wyłączona (%s) — przed bramką i bazą", async (value) => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", value);
    expect((await call()).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("500: błąd bazy", async () => {
    m.loadFreeSlots.mockRejectedValue(new Error("db down"));
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
  });
});
