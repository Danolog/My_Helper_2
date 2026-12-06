/**
 * POST /api/onboarding/events — zdarzenia pomiaru kreatora (spec 1.1, 7.3).
 *
 * Kontrakt: tylko właściciel salonu (401 bez sesji, 404 konto bez salonu,
 * 403 inna rola — `requireSalonStaff({ roles: [] })`); salon wyłącznie z sesji
 * (`salonId` w treści → 400); nazwa i klucze `props` z zamkniętej listy
 * (400); salon demo → 204 bez zapisu; błąd bazy → 500 bez szczegółów;
 * limit żądań → 429 z `Retry-After`.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const SALON = "11111111-1111-4111-8111-111111111111";
const OTHER_SALON = "99999999-9999-4999-8999-999999999999";

const h = vi.hoisted(() => ({
  requireSalonStaff: vi.fn(),
  record: vi.fn(),
  rate: vi.fn(),
  logError: vi.fn(),
  writable: vi.fn(),
}));

vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: (...a: unknown[]) => h.writable(...a) }));

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: (...a: unknown[]) => h.requireSalonStaff(...a) }));
vi.mock("@/lib/server/onboarding-signup", () => ({ recordOnboardingEvent: (...a: unknown[]) => h.record(...a) }));
vi.mock("@/lib/rate-limit", () => ({
  apiRateLimit: { check: (...a: unknown[]) => h.rate(...a) },
  getClientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/logger", () => ({ logger: { error: h.logError, warn: vi.fn(), info: vi.fn() } }));

import { POST } from "@/app/api/onboarding/events/route";

function post(body: unknown) {
  return POST(createMockRequest("http://localhost:3000/api/onboarding/events", { method: "POST", body }) as never);
}

function denied(status: number) {
  return { error: NextResponse.json({ success: false, error: "denied" }, { status }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.rate.mockReturnValue({ success: true, remaining: 10, reset: 60_000 });
  h.requireSalonStaff.mockResolvedValue({ ctx: { salonId: SALON, role: "owner", userId: "user-a" } });
  h.record.mockResolvedValue(true);
  h.writable.mockResolvedValue(null);
});

describe("POST /api/onboarding/events", () => {
  it("403 — salon tylko do odczytu: SALON_READ_ONLY, bramka z salonem z sesji, bez zapisu", async () => {
    h.writable.mockResolvedValue(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "Salon tylko do odczytu" }, { status: 403 })
    );
    const res = await post({ name: "link_copied" });
    expect(res.status).toBe(403);
    expect(h.writable).toHaveBeenCalledWith(SALON);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("204 — zapis z salonem z sesji, wiersz z krokiem i props", async () => {
    const res = await post({ name: "wizard_step_completed", step: "uslugi", props: { method: "lista", count: 3 } });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(h.requireSalonStaff).toHaveBeenCalledWith({ roles: [] });
    expect(h.record).toHaveBeenCalledWith(SALON, {
      name: "wizard_step_completed",
      step: "uslugi",
      props: { method: "lista", count: 3 },
    });
  });

  it("204 — zdarzenie bez kroku i props", async () => {
    const res = await post({ name: "link_copied" });
    expect(res.status).toBe(204);
    expect(h.record).toHaveBeenCalledWith(SALON, { name: "link_copied", step: null, props: {} });
  });

  it("204 — salon demo: trasa odpowiada tak samo, zapis pominięty w module", async () => {
    h.record.mockResolvedValue(false);
    const res = await post({ name: "qr_downloaded" });
    expect(res.status).toBe(204);
  });

  it.each([
    ["nieznana nazwa", { name: "page_view" }],
    ["zdarzenie tylko serwera (salon_created)", { name: "salon_created", props: { has_source: true } }],
    ["zdarzenie tylko serwera (first_online_booking)", { name: "first_online_booking" }],
    ["klucz props spoza listy", { name: "wizard_started", props: { entry: "reczne", email: "a@b.pl" } }],
    ["salonId w treści", { name: "link_copied", salonId: OTHER_SALON }],
    ["salonId w props", { name: "wizard_completed", props: { schedule_set: true, salonId: OTHER_SALON } }],
    ["krok spoza listy", { name: "wizard_exited", step: "zdjecie" }],
  ])("400 — %s, bez zapisu", async (_n, body) => {
    const { status, body: json } = await parseResponse(await post(body));
    expect(status).toBe(400);
    expect(json).toMatchObject({ success: false, error: "Validation failed" });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("400 — nieprawidłowy JSON", async () => {
    const req = new Request("http://localhost:3000/api/onboarding/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{nie-json",
    });
    const res = await POST(req as never);
    expect(res.status).toBe(400);
    expect(h.record).not.toHaveBeenCalled();
  });

  it.each([
    [401, "bez sesji"],
    [403, "rola inna niż właściciel"],
    [404, "konto bez salonu"],
  ])("%s — %s, bez odczytu treści i zapisu", async (status, _n) => {
    h.requireSalonStaff.mockResolvedValue(denied(status));
    const res = await post({ name: "link_copied" });
    expect(res.status).toBe(status);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("500 — błąd bazy: ogólny komunikat, log bez treści błędu", async () => {
    h.record.mockRejectedValue(new Error("connection to 10.0.0.5 failed for salon"));
    const { status, body } = await parseResponse(await post({ name: "link_shared" }));

    expect(status).toBe(500);
    expect(body).toEqual({ success: false, error: "Failed to record event" });
    expect(JSON.stringify(h.logError.mock.calls)).not.toContain("10.0.0.5");
  });

  it("429 — limit żądań z Retry-After, bez sesji i zapisu", async () => {
    h.rate.mockReturnValue({ success: false, remaining: 0, reset: 30_000 });
    const res = await post({ name: "link_copied" });

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(h.requireSalonStaff).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });
});
