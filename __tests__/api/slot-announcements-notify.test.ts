// @vitest-environment node
/**
 * POST /api/slot-announcements/notify — „Powiadom klientki” na ekranie okienek.
 *
 * Bramka sesji (`requireSalonStaff`) ma własny test; tu atrapa zwraca gotową
 * odpowiedź bramki (401/403/404). Flagi: SLOT_NOTIFICATIONS i SLOT_ANNOUNCEMENTS
 * — obie dokładnie "on", inaczej 404 przed bramką. Zegar: sobota 5.12.2026,
 * 11:00 w Warszawie.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireSalonStaff: vi.fn(),
  requireWritableSalon: vi.fn(),
  loadFreeSlots: vi.fn(),
  notifySlotOffer: vi.fn(),
  quiet: vi.fn(),
  isDemo: vi.fn(),
  limit: vi.fn(),
}));

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: m.requireSalonStaff }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: m.requireWritableSalon }));
vi.mock("@/lib/server/free-slots", () => ({ loadFreeSlots: m.loadFreeSlots }));
vi.mock("@/lib/waiting-list", () => ({ isWaitingListSmsQuietTime: m.quiet }));
vi.mock("@/lib/demo-salon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/demo-salon")>()),
  isDemoSalon: m.isDemo,
}));
vi.mock("@/lib/slot-notifications/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/slot-notifications/send")>()),
  notifySlotOffer: m.notifySlotOffer,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: m.limit }) }));

import {
  DEMO_SALON_NOTIFY_MESSAGE,
  NOTIFY_RATE_LIMIT_MESSAGE,
  POST,
  QUIET_HOURS_MESSAGE,
  SLOT_PASSED_MESSAGE,
  SLOT_TAKEN_MESSAGE,
} from "@/app/api/slot-announcements/notify/route";
import { SlotOfferLinkError } from "@/lib/slot-notifications/send";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SERVICE = "11111111-1111-4111-8111-111111111111";
const EMP = "22222222-2222-4222-8222-222222222222";
const OTHER_EMP = "33333333-3333-4333-8333-333333333333";
const SALON_ROW = { id: SALON, name: "Studio", slug: "studio" };
const RESULT = { candidates: 3, sent: 1, skippedNoConsent: 1, skippedLimit: 1, failed: 0, skippedQuietHours: 0 };

function call(body: unknown) {
  return POST(
    new Request("http://localhost/api/slot-announcements/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

function deny(status: number, error: string) {
  return { error: NextResponse.json({ success: false, error }, { status }) };
}

const SLOT = { date: "2026-12-05", time: "14:00", serviceId: SERVICE, employeeId: EMP };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
  vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
  vi.stubEnv("SLOT_NOTIFICATIONS", "on");
  m.requireSalonStaff.mockResolvedValue({ ctx: { salonId: SALON, userId: "u1", role: "owner" } });
  m.requireWritableSalon.mockResolvedValue(null);
  m.quiet.mockReturnValue(false);
  m.isDemo.mockReturnValue(false);
  m.limit.mockResolvedValue({ success: true, remaining: 9, reset: 3_600_000 });
  m.loadFreeSlots.mockResolvedValue({
    found: true,
    salon: SALON_ROW,
    service: { id: SERVICE, name: "Manicure", duration: 60 },
    days: [{ date: "2026-12-05", slots: [{ time: "14:00", employeeId: EMP }] }],
  });
  m.notifySlotOffer.mockResolvedValue(RESULT);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("flagi", () => {
  it.each([
    ["SLOT_NOTIFICATIONS", ""],
    ["SLOT_NOTIFICATIONS", "true"],
    ["SLOT_ANNOUNCEMENTS", ""],
  ])("%s=%j → 404 przed bramką", async (name, value) => {
    vi.stubEnv(name, value);
    const res = await call(SLOT);
    expect(res.status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });
});

describe("bramka i salon", () => {
  it.each([
    [401, "Wymagane logowanie"],
    [403, "Brak uprawnien"],
    [404, "Salon not found"],
  ])("bramka %i → ta sama odpowiedź, bez wysyłki", async (status, error) => {
    m.requireSalonStaff.mockResolvedValue(deny(status, error));
    const res = await call(SLOT);
    expect(res.status).toBe(status);
    expect(m.notifySlotOffer).not.toHaveBeenCalled();
  });

  it("wysyła właściciel albo recepcja (role w bramce)", async () => {
    await call(SLOT);
    expect(m.requireSalonStaff).toHaveBeenCalledWith({ roles: ["receptionist"] });
  });

  it("salon demo → 409 DEMO_SALON, bez odczytu terminów", async () => {
    m.isDemo.mockReturnValue(true);
    const res = await call(SLOT);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "DEMO_SALON", error: DEMO_SALON_NOTIFY_MESSAGE });
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("salon tylko do odczytu → odpowiedź bramki zapisu", async () => {
    m.requireWritableSalon.mockResolvedValue(NextResponse.json({ success: false, code: "SALON_READ_ONLY" }, { status: 403 }));
    const res = await call(SLOT);
    expect(res.status).toBe(403);
    expect(m.notifySlotOffer).not.toHaveBeenCalled();
  });
});

describe("treść żądania (400)", () => {
  it.each([
    ["nie JSON", "{"],
    ["zła data", { ...SLOT, date: "2026-13-01" }],
    ["zła godzina", { ...SLOT, time: "25:00" }],
    ["zła usługa", { ...SLOT, serviceId: "x" }],
    ["zły pracownik", { ...SLOT, employeeId: "nie-uuid" }],
    ["nadmiarowe pole", { ...SLOT, salonId: SALON }],
    ["termin spoza najbliższych 3 dni", { ...SLOT, date: "2026-12-09" }],
  ])("%s → 400", async (_label, body) => {
    const res = await call(body);
    expect(res.status).toBe(400);
    expect(m.notifySlotOffer).not.toHaveBeenCalled();
  });
});

describe("termin (404/409)", () => {
  it("termin minął → 409", async () => {
    const res = await call({ ...SLOT, time: "09:00" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(SLOT_PASSED_MESSAGE);
  });

  it("godziny ciszy → 409, bez odczytu terminów", async () => {
    m.quiet.mockReturnValue(true);
    const res = await call(SLOT);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(QUIET_HOURS_MESSAGE);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
  });

  it("usługa spoza salonu → 404", async () => {
    m.loadFreeSlots.mockResolvedValue({ found: false, reason: "service" });
    expect((await call(SLOT)).status).toBe(404);
  });

  it.each([
    ["godzina zajęta", { ...SLOT, time: "15:00" }],
    ["wolna u innego pracownika", { ...SLOT, employeeId: OTHER_EMP }],
  ])("%s → 409 „nie jest już wolny”", async (_label, body) => {
    const res = await call(body);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(SLOT_TAKEN_MESSAGE);
    expect(m.notifySlotOffer).not.toHaveBeenCalled();
  });
});

describe("limit wysyłek salonu (429)", () => {
  it("limit wyczerpany → 429 z Retry-After, bez odczytu terminów i wysyłki", async () => {
    m.limit.mockResolvedValue({ success: false, remaining: 0, reset: 1_234_000 });
    const res = await call(SLOT);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("1234");
    expect((await res.json()).error).toBe(NOTIFY_RATE_LIMIT_MESSAGE);
    expect(m.loadFreeSlots).not.toHaveBeenCalled();
    expect(m.notifySlotOffer).not.toHaveBeenCalled();
  });

  it("klucz limitu: salon z sesji (nie IP ani treść żądania)", async () => {
    await call(SLOT);
    expect(m.limit).toHaveBeenCalledWith(SALON);
  });

  it.each([
    ["zła treść", { ...SLOT, date: "2026-13-01" }],
    ["termin minął", { ...SLOT, time: "09:00" }],
  ])("%s → odmowa przed limitem (nie zużywa wysyłki)", async (_label, body) => {
    await call(body);
    expect(m.limit).not.toHaveBeenCalled();
  });

  it("godziny ciszy → 409 przed limitem", async () => {
    m.quiet.mockReturnValue(true);
    expect((await call(SLOT)).status).toBe(409);
    expect(m.limit).not.toHaveBeenCalled();
  });
});

describe("wysyłka", () => {
  it("200: liczby z wysyłki; salon i konto z sesji, usługa z odczytu", async () => {
    const res = await call(SLOT);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: RESULT });
    expect(m.loadFreeSlots).toHaveBeenCalledWith(SALON, expect.objectContaining({ days: ["2026-12-05"], serviceId: SERVICE }));
    expect(m.notifySlotOffer).toHaveBeenCalledWith(
      expect.objectContaining({ salon: SALON_ROW, slot: SLOT, serviceName: "Manicure", sentBy: "u1" })
    );
  });

  it("bez usługi i pracownika (dowolna usługa) → 200, serviceName null", async () => {
    m.loadFreeSlots.mockResolvedValue({ found: true, salon: SALON_ROW, service: null, days: [{ date: "2026-12-05", slots: [{ time: "14:00", employeeId: EMP }] }] });
    const res = await call({ date: "2026-12-05", time: "14:00" });
    expect(res.status).toBe(200);
    expect(m.notifySlotOffer).toHaveBeenCalledWith(
      expect.objectContaining({ slot: { date: "2026-12-05", time: "14:00", serviceId: null, employeeId: null }, serviceName: null })
    );
  });

  it("brak adresu aplikacji → 503", async () => {
    m.notifySlotOffer.mockRejectedValue(new SlotOfferLinkError());
    expect((await call(SLOT)).status).toBe(503);
  });

  it("błąd bazy → 500 bez szczegółów", async () => {
    m.notifySlotOffer.mockRejectedValue(new Error("db down"));
    const res = await call(SLOT);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
  });
});
