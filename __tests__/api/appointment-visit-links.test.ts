// @vitest-environment node
/**
 * POST/DELETE /api/appointments/[id]/visit-links — link „Twoja wizyta”, sposób A
 * (panel salonu przy SMS-ie) i ręczne unieważnienie.
 *
 * Krawędzie mockowane: bramka personelu (salon z sesji), bramka trybu tylko do
 * odczytu, forSalon (zapis salonu kontekstu RLS), limiter, wydanie i
 * unieważnienie tokenu (logika w __tests__/lib/visit-link.test.ts).
 *
 * POST: 400 zły id / zła treść; 401/403 z bramki (inny salon w treści); flaga
 * wyłączona → 200 `visitLink: null` bez zapytań; tryb tylko do odczytu → 200
 * `visitLink: null` bez tokenu (nie 403 — karta SMS woła trasę sama); 404
 * wizyta spoza salonu albo cudza dla pracownika; 429 z Retry-After; 500 bez
 * szczegółów. DELETE działa zawsze — także przy wyłączonej fladze i w trybie
 * tylko do odczytu (bramka niewołana).
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SALON_A = "11111111-1111-4111-8111-111111111111";
const SALON_B = "33333333-3333-4333-8333-333333333333";
const APPT = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  guard: vi.fn(),
  requireWritableSalon: vi.fn(async () => null as Response | null),
  limit: vi.fn(async () => ({ success: true, remaining: 59, reset: 60_000 })),
  issue: vi.fn(),
  revokeManual: vi.fn(async () => 2),
  rows: [] as unknown[],
  rlsSalons: [] as string[],
  logEvent: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: m.guard }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: m.requireWritableSalon }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: m.limit }) }));
vi.mock("@/lib/visit-link", async (orig) => ({
  ...(await orig<typeof import("@/lib/visit-link")>()),
  issueVisitTokenInTx: m.issue,
  revokeVisitTokensManuallyInTx: m.revokeManual,
}));
vi.mock("@/lib/visit-link-view", () => ({ logVisitLinkEvent: m.logEvent }));
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => ({
    raw: (fn: (tx: unknown) => unknown) => {
      m.rlsSalons.push(salonId);
      const chain: Record<string, unknown> = {};
      for (const k of ["select", "from", "where"]) chain[k] = () => chain;
      chain.limit = async () => m.rows;
      return fn(chain);
    },
  }),
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { DELETE, POST } from "@/app/api/appointments/[id]/visit-links/route";

type Ctx = { salonId: string; role: string; employeeId: string | null; userId: string };
const owner: Ctx = { salonId: SALON_A, role: "owner", employeeId: null, userId: "u-1" };

function asStaff(ctx: Ctx = owner) {
  m.guard.mockImplementation(async (opts?: { requestedSalonId?: string | null }) => {
    if (opts?.requestedSalonId && opts.requestedSalonId !== ctx.salonId) {
      return { error: NextResponse.json({ success: false, error: "Brak dostępu" }, { status: 403 }) };
    }
    return { ctx };
  });
}

const params = (id = APPT) => ({ params: Promise.resolve({ id }) });
const post = (body?: unknown, id = APPT) =>
  POST(
    new Request(`http://localhost/api/appointments/${id}/visit-links`, {
      method: "POST",
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }),
    params(id)
  );
const del = (id = APPT) => DELETE(new Request(`http://localhost/api/appointments/${id}/visit-links`, { method: "DELETE" }), params(id));

beforeEach(() => {
  vi.clearAllMocks();
  m.rows = [{ employeeId: "emp-1" }];
  m.rlsSalons.length = 0;
  m.requireWritableSalon.mockResolvedValue(null);
  m.issue.mockResolvedValue({ token: "AbCdEfGhIjKlMnOpQr_-12", tokenId: "tok-1", url: "https://app.example.pl/w/AbCdEfGhIjKlMnOpQr_-12" });
  vi.stubEnv("VISIT_LINK_ENABLED", "true");
  asStaff();
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/appointments/[id]/visit-links", () => {
  it("200: wydaje token (źródło panel) w kontekście salonu z sesji", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { visitLink: "https://app.example.pl/w/AbCdEfGhIjKlMnOpQr_-12" } });
    expect(m.issue).toHaveBeenCalledWith(expect.anything(), { salonId: SALON_A, appointmentId: APPT, source: "panel" });
    expect(m.rlsSalons).toEqual([SALON_A]);
    expect(m.logEvent).toHaveBeenCalledWith("issued_panel", { appointmentId: APPT, salonId: SALON_A, tokenId: "tok-1" });
    expect(JSON.stringify(m.logEvent.mock.calls)).not.toContain("AbCdEfGhIjKlMnOpQr_-12");
  });

  it("200: salonId w treści = salon sesji → przechodzi", async () => {
    expect((await post({ salonId: SALON_A })).status).toBe(200);
  });

  it("200 visitLink: null, gdy wizyta w stanie końcowym (wydanie zwraca null)", async () => {
    m.issue.mockResolvedValue(null);
    const res = await post();
    expect(await res.json()).toEqual({ success: true, data: { visitLink: null } });
    expect(m.logEvent).not.toHaveBeenCalled();
  });

  it("flaga wyłączona → 200 visitLink: null, bez bramki trybu, limitu i zapytań", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "");
    const res = await post();
    expect(await res.json()).toEqual({ success: true, data: { visitLink: null } });
    expect(m.requireWritableSalon).not.toHaveBeenCalled();
    expect(m.limit).not.toHaveBeenCalled();
    expect(m.rlsSalons).toEqual([]);
  });

  it("tryb tylko do odczytu → 200 visitLink: null, bez tokenu", async () => {
    m.requireWritableSalon.mockResolvedValue(NextResponse.json({ code: "SALON_READ_ONLY" }, { status: 403 }));
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { visitLink: null } });
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("400: id nie jest UUID", async () => {
    expect((await post(undefined, "nie-uuid")).status).toBe(400);
    expect(m.guard).not.toHaveBeenCalled();
  });

  it.each([["nie-json"], [JSON.stringify({ salonId: "x" })]])("400: zła treść %s", async (raw) => {
    expect((await post(raw)).status).toBe(400);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("401: bez sesji (bramka)", async () => {
    m.guard.mockResolvedValue({ error: NextResponse.json({ success: false }, { status: 401 }) });
    expect((await post()).status).toBe(401);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("403: salonId innego salonu w treści", async () => {
    expect((await post({ salonId: SALON_B })).status).toBe(403);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("404: wizyta spoza salonu sesji", async () => {
    m.rows = [];
    expect((await post()).status).toBe(404);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("404: cudza wizyta dla pracownika z ograniczonym dostępem", async () => {
    asStaff({ salonId: SALON_A, role: "employee", employeeId: "emp-2", userId: "u-2" });
    m.rows = [{ employeeId: "emp-1" }];
    expect((await post()).status).toBe(404);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("429: limit wydań salonu z Retry-After", async () => {
    m.limit.mockResolvedValueOnce({ success: false, remaining: 0, reset: 30_000 });
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(m.limit).toHaveBeenCalledWith(SALON_A);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("500: błąd bazy bez szczegółów", async () => {
    m.issue.mockRejectedValue(new Error("db down secret-detail"));
    const res = await post();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret-detail");
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain("secret-detail");
  });
});

describe("DELETE /api/appointments/[id]/visit-links", () => {
  it("200: unieważnia wszystkie, log z liczbą", async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { revoked: 2 } });
    expect(m.revokeManual).toHaveBeenCalledWith(expect.anything(), SALON_A, APPT);
    expect(m.logEvent).toHaveBeenCalledWith("revoked", { appointmentId: APPT, salonId: SALON_A, reason: "manual", count: 2 });
  });

  it("działa przy wyłączonej fladze i w trybie tylko do odczytu (bramka niewołana)", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "false");
    m.requireWritableSalon.mockResolvedValue(NextResponse.json({}, { status: 403 }));
    expect((await del()).status).toBe(200);
    expect(m.requireWritableSalon).not.toHaveBeenCalled();
  });

  it("400 zły id; 401 bez sesji; 404 wizyta spoza salonu; 500 błąd", async () => {
    expect((await del("x")).status).toBe(400);
    m.guard.mockResolvedValueOnce({ error: NextResponse.json({}, { status: 401 }) });
    expect((await del()).status).toBe(401);
    m.rows = [];
    expect((await del()).status).toBe(404);
    m.rows = [{ employeeId: "emp-1" }];
    m.revokeManual.mockRejectedValueOnce(new Error("x"));
    expect((await del()).status).toBe(500);
  });
});
