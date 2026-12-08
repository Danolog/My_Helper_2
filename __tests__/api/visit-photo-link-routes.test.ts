// @vitest-environment node
/**
 * POST /api/visit-photos/link i POST /api/visit-photos/link/photo — publiczne trasy strony
 * `/zdjecie#<token>` (autopilot A4b). Bramki: flaga (404; wycofanie i podgląd linku wycofania
 * działają bez flagi — art. 7 ust. 3 RODO), Origin (403), limit na IP (429),
 * Zod `.strict()` (400); nagłówki no-store i no-referrer; token tylko w treści; trasy nie mają
 * GET (A4-T2: podgląd linku niczego nie zmienia). Logikę linku sprawdza
 * __tests__/pg/visit-photo-consents.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enabled: vi.fn(() => true),
  limit: vi.fn(async (_ip: string) => ({ success: true, remaining: 9, reset: 60_000 })),
  open: vi.fn(),
  decide: vi.fn(),
  withdraw: vi.fn(),
  readPhoto: vi.fn(),
  sendWithdrawal: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/features", () => ({ isVisitPhotosEnabled: m.enabled }));
vi.mock("@/lib/rate-limit", () => ({
  createRateLimit: () => ({ checkAsync: m.limit }),
  getClientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/visit-photos/public-link", () => ({
  openPhotoLink: m.open,
  decidePhotoLink: m.decide,
  withdrawPhotoLink: m.withdraw,
  readPhotoForLink: m.readPhoto,
}));
vi.mock("@/lib/visit-photos/link-email", () => ({ sendPhotoWithdrawalLinkEmail: m.sendWithdrawal }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import * as photoRoute from "@/app/api/visit-photos/link/photo/route";
import * as linkRoute from "@/app/api/visit-photos/link/route";
import { PhotoConsentSalonContactError, PhotoConsentSalonNameError } from "@/lib/consents/texts";
import { PhotoConsentError } from "@/lib/visit-photos/consents";

const TOKEN = "A".repeat(43);
const WITHDRAWAL = "B".repeat(43);
const ORIGIN = "http://localhost";

function request(body: unknown, origin: string | null = ORIGIN, url = `${ORIGIN}/api/visit-photos/link`) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (origin !== null) headers.origin = origin;
  return new Request(url, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

async function call(body: unknown, origin: string | null = ORIGIN) {
  const res = await linkRoute.POST(request(body, origin));
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, headers: res.headers };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.enabled.mockReturnValue(true);
  m.limit.mockResolvedValue({ success: true, remaining: 9, reset: 60_000 });
  m.sendWithdrawal.mockResolvedValue(true);
});

describe("POST /api/visit-photos/link — bramki", () => {
  it("brak GET: otwarcie adresu niczego nie zmienia (A4-T2)", () => {
    expect("GET" in linkRoute).toBe(false);
    expect("GET" in photoRoute).toBe(false);
  });

  it("flaga wyłączona: decyzja → 404 bez logiki", async () => {
    m.enabled.mockReturnValue(false);
    expect((await call({ action: "decide", token: TOKEN, granted: ["zdjecie_karta"] })).status).toBe(404);
    expect(m.decide).not.toHaveBeenCalled();
    expect(m.sendWithdrawal).not.toHaveBeenCalled();
  });

  it("flaga wyłączona: wycofanie trwałym linkiem działa (art. 7 ust. 3), nieważny link → 404", async () => {
    m.enabled.mockReturnValue(false);
    m.withdraw.mockResolvedValueOnce({ status: "withdrawn", salonName: "Salon Ania" });
    const res = await call({ action: "withdraw", token: WITHDRAWAL });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: "withdrawn", salonName: "Salon Ania" } });
    expect(m.withdraw).toHaveBeenCalledWith(WITHDRAWAL);
    m.withdraw.mockResolvedValueOnce({ status: "invalid" });
    expect((await call({ action: "withdraw", token: TOKEN })).status).toBe(404);
  });

  it("flaga wyłączona: open tylko dla linku wycofania, bez miniatury", async () => {
    m.enabled.mockReturnValue(false);
    m.open.mockResolvedValueOnce({ status: "active", salonName: "Salon Ania", salonContact: "tel. 500 600 700" });
    const active = await call({ action: "open", token: WITHDRAWAL });
    expect(active.status).toBe(200);
    expect(active.body).toEqual({ success: true, data: { status: "active", salonName: "Salon Ania", salonContact: "tel. 500 600 700", preview: false } });
    m.open.mockResolvedValueOnce({ status: "withdrawn" });
    expect((await call({ action: "open", token: WITHDRAWAL })).body).toEqual({ success: true, data: { status: "withdrawn" } });
  });

  it.each([["invalid"], ["expired"], ["pending"]] as const)("flaga wyłączona: open ze stanem %s → 404", async (status) => {
    m.enabled.mockReturnValue(false);
    m.open.mockResolvedValueOnce(status === "pending" ? { status, salonName: "Salon Ania" } : { status });
    const res = await call({ action: "open", token: TOKEN });
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("Salon Ania");
  });

  it("flaga wyłączona: Origin, limit i Zod dalej przed logiką", async () => {
    m.enabled.mockReturnValue(false);
    expect((await call({ action: "withdraw", token: TOKEN }, "https://evil.example")).status).toBe(403);
    expect((await call({ action: "withdraw", token: "krotki" })).status).toBe(400);
    m.limit.mockResolvedValueOnce({ success: false, remaining: 0, reset: 30_000 });
    expect((await call({ action: "withdraw", token: TOKEN })).status).toBe(429);
    expect(m.withdraw).not.toHaveBeenCalled();
  });

  it.each([
    ["brak Origin", null],
    ["obce Origin", "https://evil.example"],
  ])("403: %s, logika niewołana", async (_l, origin) => {
    const res = await call({ action: "withdraw", token: TOKEN }, origin);
    expect(res.status).toBe(403);
    expect(m.withdraw).not.toHaveBeenCalled();
  });

  it("Origin z NEXT_PUBLIC_APP_URL przechodzi", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.pl");
    m.open.mockResolvedValue({ status: "invalid" });
    expect((await call({ action: "open", token: TOKEN }, "https://app.example.pl")).status).toBe(200);
    vi.unstubAllEnvs();
  });

  it("429 z Retry-After", async () => {
    m.limit.mockResolvedValue({ success: false, remaining: 0, reset: 30_000 });
    const res = await call({ action: "open", token: TOKEN });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(m.open).not.toHaveBeenCalled();
  });

  it.each([
    ["zły JSON", "{"],
    ["brak akcji", { token: TOKEN }],
    ["token o złym kształcie", { action: "open", token: "krotki" }],
    ["pole spoza schematu", { action: "open", token: TOKEN, salonId: "x" }],
    ["nieznany zakres", { action: "decide", token: TOKEN, granted: ["zdjecie_wszystko"] }],
    ["decyzja bez listy zakresów", { action: "decide", token: TOKEN }],
  ])("400: %s", async (_l, body) => {
    expect((await call(body)).status).toBe(400);
    expect(m.open).not.toHaveBeenCalled();
    expect(m.decide).not.toHaveBeenCalled();
  });

  it("nagłówki no-store i no-referrer na odpowiedzi", async () => {
    m.open.mockResolvedValue({ status: "pending", salonName: "Salon Ania", salonContact: "tel. 500 600 700" });
    const res = await call({ action: "open", token: TOKEN });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });
});

describe("POST /api/visit-photos/link — akcje", () => {
  it("open: stan z logiki, token tylko z treści", async () => {
    m.open.mockResolvedValue({ status: "pending", salonName: "Salon Ania", salonContact: "tel. 500 600 700" });
    const res = await call({ action: "open", token: TOKEN });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: "pending", salonName: "Salon Ania", salonContact: "tel. 500 600 700", preview: true } });
    expect(m.open).toHaveBeenCalledWith(TOKEN);
  });

  it("decide: 200 z trwałym linkiem wycofania we fragmencie adresu i wysyłką e-mailem", async () => {
    m.decide.mockResolvedValue({
      status: "decided",
      salonName: "Salon Ania",
      granted: ["zdjecie_karta"],
      photoDeleted: false,
      withdrawalToken: WITHDRAWAL,
      salonId: "s1",
      clientId: "c1",
      recipientHash: "H".repeat(43),
    });
    const res = await call({ action: "decide", token: TOKEN, granted: ["zdjecie_karta"] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: "decided",
      withdrawalUrl: `http://localhost:3000/zdjecie#${WITHDRAWAL}`,
      withdrawalEmailed: true,
    });
    expect(m.sendWithdrawal).toHaveBeenCalledWith({ salonId: "s1", clientId: "c1", salonName: "Salon Ania", withdrawalToken: WITHDRAWAL, recipientHash: "H".repeat(43) });
    // Odpowiedź nie niesie id salonu, karty ani skrótu adresu.
    expect(JSON.stringify(res.body)).not.toContain("c1");
    expect(JSON.stringify(res.body)).not.toContain("HHHH");
  });

  it("decide: odmowa wszystkiego — bez linku wycofania i bez e-maila", async () => {
    m.decide.mockResolvedValue({
      status: "decided",
      salonName: "Salon Ania",
      granted: [],
      photoDeleted: true,
      withdrawalToken: null,
      salonId: "s1",
      clientId: "c1",
      recipientHash: "H".repeat(43),
    });
    const res = await call({ action: "decide", token: TOKEN, granted: [] });
    expect(res.body.data).toMatchObject({ photoDeleted: true, withdrawalUrl: null, withdrawalEmailed: false });
    expect(m.sendWithdrawal).not.toHaveBeenCalled();
  });

  it("decide: 400 CARD_REQUIRED (social bez karty)", async () => {
    m.decide.mockRejectedValue(new PhotoConsentError("CARD_REQUIRED"));
    const res = await call({ action: "decide", token: TOKEN, granted: ["zdjecie_social"] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("CARD_REQUIRED");
  });

  it.each([
    ["invalid", 404],
    ["expired", 410],
  ] as const)("decide: %s → %i", async (status, code) => {
    m.decide.mockResolvedValue({ status });
    expect((await call({ action: "decide", token: TOKEN, granted: ["zdjecie_karta"] })).status).toBe(code);
  });

  it("withdraw: 200 i 404 dla nieważnego linku", async () => {
    m.withdraw.mockResolvedValueOnce({ status: "withdrawn", salonName: "Salon Ania" });
    expect((await call({ action: "withdraw", token: TOKEN })).status).toBe(200);
    m.withdraw.mockResolvedValueOnce({ status: "invalid" });
    expect((await call({ action: "withdraw", token: TOKEN })).status).toBe(404);
  });

  it("500 bez tokenu w logu; pusta nazwa salonu (T6) oznaczona", async () => {
    m.open.mockRejectedValue(new PhotoConsentSalonNameError());
    const res = await call({ action: "open", token: TOKEN });
    expect(res.status).toBe(500);
    expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] link action failed", expect.objectContaining({ salonNameMissing: true }));
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(TOKEN);
  });

  it("open: aktywny link wycofania bez kontaktu do salonu → 200 z salonContact null (wycofanie dostępne)", async () => {
    m.open.mockResolvedValueOnce({ status: "active", salonName: "Salon Ania", salonContact: null });
    const res = await call({ action: "open", token: WITHDRAWAL });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { status: "active", salonName: "Salon Ania", salonContact: null, preview: true } });
  });

  it("500 przy braku kontaktu do salonu, oznaczone osobno w logu", async () => {
    m.open.mockRejectedValue(new PhotoConsentSalonContactError());
    const res = await call({ action: "open", token: TOKEN });
    expect(res.status).toBe(500);
    expect(m.logger.error).toHaveBeenCalledWith(
      "[VisitPhotos] link action failed",
      expect.objectContaining({ salonNameMissing: false, salonContactMissing: true })
    );
  });
});

describe("POST /api/visit-photos/link/photo", () => {
  async function photo(body: unknown, origin: string | null = ORIGIN) {
    return photoRoute.POST(request(body, origin, `${ORIGIN}/api/visit-photos/link/photo`));
  }

  it("200: bajty z nagłówkami bez pamięci podręcznej", async () => {
    m.readPhoto.mockResolvedValue({ data: Buffer.from([1, 2, 3]), contentType: "image/webp" });
    const res = await photo({ token: TOKEN });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(m.readPhoto).toHaveBeenCalledWith(TOKEN);
  });

  it("404 dla nieważnego linku, 403 obce Origin, 400 zła treść, 404 flaga wyłączona, 500 błąd", async () => {
    m.readPhoto.mockResolvedValue(null);
    expect((await photo({ token: TOKEN })).status).toBe(404);
    expect((await photo({ token: TOKEN }, "https://evil.example")).status).toBe(403);
    expect((await photo({ token: TOKEN, extra: 1 })).status).toBe(400);
    m.readPhoto.mockRejectedValue(new Error("gcs down"));
    expect((await photo({ token: TOKEN })).status).toBe(500);
    m.enabled.mockReturnValue(false);
    m.readPhoto.mockClear();
    expect((await photo({ token: TOKEN })).status).toBe(404);
    // Miniatura zostaje za flagą także dla linku wycofania; bez flagi odmowa przed Origin.
    expect((await photo({ token: TOKEN }, "https://evil.example")).status).toBe(404);
    expect(m.readPhoto).not.toHaveBeenCalled();
  });
});
