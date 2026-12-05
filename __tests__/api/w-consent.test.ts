// @vitest-environment node
/**
 * POST /api/w/consent — potwierdzenie zgody przyciskiem na stronie „Twoja wizyta”.
 * Token wyłącznie w treści; 400/404/409/429/500 jak POST /api/w/cancel; logika
 * (tylko link od salonu, tylko zgody sms tej wizyty) w confirmVisitConsentByToken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  strict: vi.fn(async () => ({ success: true, remaining: 4, reset: 60_000 })),
  confirm: vi.fn(),
  isVisitLinkIpBlocked: vi.fn(async () => ({ blocked: false, retryAfterS: 1 })),
  recordVisitLinkFailure: vi.fn(async () => ({ blocked: false, retryAfterS: 1 })),
  logVisitLinkEvent: vi.fn(),
  requireWritableSalon: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => {
  const ok = { success: true, remaining: 9, reset: 60_000 };
  const limiter = { check: () => ok, checkAsync: async () => ok, peekAsync: async () => ok };
  return { strictRateLimit: { checkAsync: m.strict }, createRateLimit: () => limiter, getClientIp: () => "203.0.113.7" };
});
vi.mock("@/lib/visit-link-view", async (orig) => ({
  ...(await orig<typeof import("@/lib/visit-link-view")>()),
  confirmVisitConsentByToken: m.confirm,
  isVisitLinkIpBlocked: m.isVisitLinkIpBlocked,
  recordVisitLinkFailure: m.recordVisitLinkFailure,
  logVisitLinkEvent: m.logVisitLinkEvent,
}));
vi.mock("@/lib/server/system", () => ({ resolveVisitToken: vi.fn() }));
vi.mock("@/lib/server/repository", () => ({ forSalon: vi.fn() }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: m.requireWritableSalon }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { POST } from "@/app/api/w/consent/route";

const TOKEN = "AbCdEfGhIjKlMnOpQr_-12";

async function post(body: unknown) {
  const res = await POST(
    new Request("http://localhost/api/w/consent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, headers: res.headers };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VISIT_LINK_ENABLED", "true");
  m.confirm.mockResolvedValue({ kind: "confirmed", count: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/w/consent", () => {
  it("200: potwierdzono, token z treści; bez bramki trybu tylko do odczytu", async () => {
    const r = await post({ token: TOKEN });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(m.confirm).toHaveBeenCalledWith(TOKEN);
    expect(m.requireWritableSalon).not.toHaveBeenCalled();
  });

  it.each([["zły JSON", "{"], ["brak tokenu", {}], ["token nie-string", { token: 5 }]])("400: %s", async (_l, body) => {
    expect((await post(body)).status).toBe(400);
    expect(m.confirm).not.toHaveBeenCalled();
  });

  it("404: nieaktywny link (albo wyłączony rejestr) → licznik nieudanych", async () => {
    m.confirm.mockResolvedValue({ kind: "invalid" });
    const r = await post({ token: TOKEN });
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("VISIT_LINK_INVALID");
    expect(m.recordVisitLinkFailure).toHaveBeenCalled();
  });

  it("404: flaga linku wyłączona, logika niewołana", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "");
    expect((await post({ token: TOKEN })).status).toBe(404);
    expect(m.confirm).not.toHaveBeenCalled();
  });

  it("409: nic do potwierdzenia (link z rezerwacji online, brak zgody, wygasła)", async () => {
    m.confirm.mockResolvedValue({ kind: "none" });
    expect((await post({ token: TOKEN })).status).toBe(409);
  });

  it("429: strictRateLimit z Retry-After", async () => {
    m.strict.mockResolvedValueOnce({ success: false, remaining: 0, reset: 30_000 });
    const r = await post({ token: TOKEN });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
  });

  it("429: IP zablokowane po nieudanych próbach", async () => {
    m.isVisitLinkIpBlocked.mockResolvedValueOnce({ blocked: true, retryAfterS: 99 });
    expect((await post({ token: TOKEN })).status).toBe(429);
    expect(m.confirm).not.toHaveBeenCalled();
  });

  it("500: błąd bazy bez szczegółów", async () => {
    m.confirm.mockRejectedValue(new Error("connection lost"));
    const r = await post({ token: TOKEN });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("connection lost");
  });
});
