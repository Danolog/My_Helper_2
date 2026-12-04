// @vitest-environment node
/**
 * POST /api/w/cancel — odwołanie wizyty z linku „Twoja wizyta”, bez logowania.
 *
 * - token wyłącznie w treści żądania: token w adresie/zapytaniu bez
 *   treści → 400, logika odwołania niewołana;
 * - 400 zły JSON / brak pola; 404 VISIT_LINK_INVALID — jedna odpowiedź dla
 *   wyłączonej flagi i każdego nieaktywnego tokenu; 409 wizyta rozpoczęta;
 *   429 (strictRateLimit, blokada IP po nieudanych, przekroczenie przy tej
 *   próbie) z Retry-After; 500 bez szczegółów;
 * - przy wyłączonych zadatkach odpowiedź bez słowa „zadatek”;
 * - tryb tylko do odczytu salonu NIE blokuje (wpis EXCEPTIONS strażnika):
 *   trasa nie woła requireWritableSalon.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  strict: vi.fn(async () => ({ success: true, remaining: 4, reset: 60_000 })),
  cancelVisitByToken: vi.fn(),
  isVisitLinkIpBlocked: vi.fn(async () => ({ blocked: false, retryAfterS: 1 })),
  recordVisitLinkFailure: vi.fn(async () => ({ blocked: false, retryAfterS: 1 })),
  logVisitLinkEvent: vi.fn(),
  isDepositEnabled: vi.fn(() => false),
  requireWritableSalon: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => {
  const ok = { success: true, remaining: 9, reset: 60_000 };
  const limiter = { check: () => ok, checkAsync: async () => ok, peekAsync: async () => ok };
  return {
    strictRateLimit: { checkAsync: m.strict },
    createRateLimit: () => limiter,
    getClientIp: () => "203.0.113.7",
  };
});
vi.mock("@/lib/push", () => ({ sendPushNotification: vi.fn() }));
vi.mock("@/lib/waiting-list", () => ({ notifyWaitingList: vi.fn() }));
vi.mock("@/lib/visit-link-view", async (orig) => ({
  ...(await orig<typeof import("@/lib/visit-link-view")>()),
  cancelVisitByToken: m.cancelVisitByToken,
  isVisitLinkIpBlocked: m.isVisitLinkIpBlocked,
  recordVisitLinkFailure: m.recordVisitLinkFailure,
  logVisitLinkEvent: m.logVisitLinkEvent,
}));
vi.mock("@/lib/server/system", () => ({ resolveVisitToken: vi.fn() }));
vi.mock("@/lib/server/repository", () => ({ forSalon: vi.fn() }));
vi.mock("@/lib/features", () => ({ isDepositEnabled: m.isDepositEnabled }));
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: m.requireWritableSalon,
  isOnlineBookingOpen: vi.fn(),
  salonFullAccessEndedAt: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { POST } from "@/app/api/w/cancel/route";
import { VISIT_LINK_INVALID_CODE, VISIT_LINK_INVALID_MESSAGE } from "@/lib/visit-link-view";

const TOKEN = "AbCdEfGhIjKlMnOpQr_-12";
const URL_ = "http://localhost/api/w/cancel";

function post(body: unknown, url = URL_) {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

async function json(res: Response) {
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, headers: res.headers };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VISIT_LINK_ENABLED", "true");
  m.cancelVisitByToken.mockResolvedValue({ kind: "cancelled", depositPaid: false, appointmentId: "a", salonId: "s", tokenId: "t" });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/w/cancel", () => {
  it("200: odwołanie, token przekazany z treści; bez bramki trybu tylko do odczytu", async () => {
    const r = await json(await post({ token: TOKEN }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true });
    expect(m.cancelVisitByToken).toHaveBeenCalledWith(TOKEN);
    expect(m.requireWritableSalon).not.toHaveBeenCalled();
    expect(JSON.stringify(r.body).toLowerCase()).not.toContain("zadatek");
  });

  it("token w adresie (ścieżka/zapytanie) bez treści → 400, logika niewołana", async () => {
    const res = await POST(new Request(`${URL_}?token=${TOKEN}`, { method: "POST" }));
    expect(res.status).toBe(400);
    expect(m.cancelVisitByToken).not.toHaveBeenCalled();
    const r2 = await json(await post({}, `${URL_}?token=${TOKEN}`));
    expect(r2.status).toBe(400);
    expect(m.cancelVisitByToken).not.toHaveBeenCalled();
  });

  it("klient wysyła token wyłącznie w treści — adres żądania bez tokenu", async () => {
    const src = await import("node:fs").then((fs) =>
      fs.readFileSync(`${process.cwd()}/src/app/w/[token]/_components/cancel-visit.tsx`, "utf8")
    );
    expect(src).toContain('mutationFetch("/api/w/cancel", {');
    expect(src).toContain("body: JSON.stringify({ token })");
    expect(src).not.toMatch(/\/api\/w\/cancel(\?|\/|\$\{)/);
  });

  it.each([["nie-json"], [JSON.stringify({ token: 123 })], [JSON.stringify({ token: "x".repeat(201) })], [JSON.stringify([])]])(
    "400: zła treść %s",
    async (raw) => {
      const r = await json(await post(raw));
      expect(r.status).toBe(400);
      expect(m.cancelVisitByToken).not.toHaveBeenCalled();
    }
  );

  it("404 przy wyłączonej fladze = ta sama odpowiedź co nieaktywny token; bez liczenia prób", async () => {
    m.cancelVisitByToken.mockResolvedValue({ kind: "invalid" });
    const inactive = await json(await post({ token: TOKEN }));
    vi.stubEnv("VISIT_LINK_ENABLED", "false");
    vi.clearAllMocks();
    const off = await json(await post({ token: TOKEN }));
    expect(inactive.status).toBe(404);
    expect(off.status).toBe(404);
    expect(off.body).toEqual(inactive.body);
    expect(off.body).toEqual({ success: false, code: VISIT_LINK_INVALID_CODE, error: VISIT_LINK_INVALID_MESSAGE });
    expect(m.cancelVisitByToken).not.toHaveBeenCalled();
    expect(m.recordVisitLinkFailure).not.toHaveBeenCalled();
  });

  it("404 nieaktywny token liczy nieudaną próbę IP", async () => {
    m.cancelVisitByToken.mockResolvedValue({ kind: "invalid" });
    expect((await post({ token: "zly-ksztalt" })).status).toBe(404);
    expect(m.recordVisitLinkFailure).toHaveBeenCalledWith("203.0.113.7");
  });

  it("409: wizyta już się zaczęła", async () => {
    m.cancelVisitByToken.mockResolvedValue({ kind: "started" });
    const r = await json(await post({ token: TOKEN }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("VISIT_ALREADY_STARTED");
  });

  it("429: strictRateLimit → Retry-After, bez odwołania", async () => {
    m.strict.mockResolvedValueOnce({ success: false, remaining: 0, reset: 42_000 });
    const r = await json(await post({ token: TOKEN }));
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("42");
    expect(m.cancelVisitByToken).not.toHaveBeenCalled();
  });

  it("429: IP zablokowane po nieudanych tokenach → bez odwołania", async () => {
    m.isVisitLinkIpBlocked.mockResolvedValueOnce({ blocked: true, retryAfterS: 900 });
    const r = await json(await post({ token: TOKEN }));
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("900");
    expect(m.cancelVisitByToken).not.toHaveBeenCalled();
  });

  it("429: ta nieudana próba przekroczyła limit", async () => {
    m.cancelVisitByToken.mockResolvedValue({ kind: "invalid" });
    m.recordVisitLinkFailure.mockResolvedValueOnce({ blocked: true, retryAfterS: 3000 });
    expect((await post({ token: TOKEN })).status).toBe(429);
  });

  it("zadatki włączone i wpłacony → „O zwrocie zadatku decyduje salon”", async () => {
    m.isDepositEnabled.mockReturnValue(true);
    m.cancelVisitByToken.mockResolvedValue({ kind: "cancelled", depositPaid: true, appointmentId: "a", salonId: "s", tokenId: "t" });
    const r = await json(await post({ token: TOKEN }));
    expect(r.body.depositNote).toBe("O zwrocie zadatku decyduje salon.");
  });

  it("zadatki wyłączone, nawet przy depositPaid → bez słowa „zadatek”", async () => {
    m.isDepositEnabled.mockReturnValue(false);
    m.cancelVisitByToken.mockResolvedValue({ kind: "cancelled", depositPaid: true, appointmentId: "a", salonId: "s", tokenId: "t" });
    const r = await json(await post({ token: TOKEN }));
    expect(JSON.stringify(r.body).toLowerCase()).not.toContain("zadatek");
  });

  it("500: błąd bazy — bez szczegółów i bez tokenu w logu", async () => {
    m.cancelVisitByToken.mockRejectedValue(new Error(`db down ${TOKEN} secret-detail`));
    const r = await json(await post({ token: TOKEN }));
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("secret-detail");
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(TOKEN);
  });
});
