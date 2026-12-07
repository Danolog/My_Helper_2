/**
 * „Mam bon”: GET/POST /api/salons/[id]/vouchers/check — publiczny podgląd salda bonu.
 *
 * Krawędzie mockowane (limity, podgląd w bazie, logger); trasa prawdziwa: kolejność sprawdzeń
 * (limit IP → id → ciało → format → limit salonu → salon → moduł → bon), kody HTTP, ta sama
 * odpowiedź dla nieznanego kodu i bonu innego salonu, brak kodu w logach i brak danych osób
 * w odpowiedzi. Prawdziwą bazę i równoległe próby sprawdza vouchers-balance-check.pg (CI).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  api: vi.fn(),
  ip: vi.fn(),
  salon: vi.fn(),
  preview: vi.fn(),
  unavailable: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "203.0.113.9", apiRateLimit: { checkAsync: h.api } }));
vi.mock("@/lib/server/voucher-code-attempts", () => ({
  consumePublicVoucherCheckIpAttempt: h.ip,
  consumePublicVoucherCheckSalonAttempt: h.salon,
}));
vi.mock("@/lib/server/voucher-balance-preview", () => ({
  previewVoucherBalance: h.preview,
  voucherBalanceCheckUnavailable: h.unavailable,
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { GET, POST } from "@/app/api/salons/[id]/vouchers/check/route";

const SALON = "33333333-3333-4333-8333-333333333333";
const CODE = "ABCD-EFGH-JKLM-NPQR";
const VOUCHER = {
  title: "Bon 200 zł",
  kind: "amount",
  serviceName: null,
  status: "active",
  balanceGr: 15000,
  validUntil: new Date("2027-12-07T10:00:00Z"),
};

const ctx = (id = SALON) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown, id = SALON) =>
  POST(
    new Request(`http://localhost/api/salons/${id}/vouchers/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    ctx(id)
  );
const get = (id = SALON) => GET(new Request(`http://localhost/api/salons/${id}/vouchers/check`), ctx(id));
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  vi.clearAllMocks();
  h.api.mockResolvedValue({ success: true, reset: 0 });
  h.ip.mockResolvedValue({ allowed: true });
  h.salon.mockResolvedValue({ allowed: true });
  h.unavailable.mockResolvedValue(null);
  h.preview.mockResolvedValue({ ok: true, voucher: VOUCHER });
});

describe("GET /api/salons/[id]/vouchers/check", () => {
  it("200: moduł włączony → available true", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ available: true });
  });

  it("200: moduł wyłączony → available false", async () => {
    h.unavailable.mockResolvedValue("module_disabled");
    expect((await (await get()).json()).data).toEqual({ available: false });
  });

  it("400: id salonu nie jest UUID (bez bazy)", async () => {
    expect((await get("nie-uuid")).status).toBe(400);
    expect(h.unavailable).not.toHaveBeenCalled();
  });

  it("404: salon nie istnieje", async () => {
    h.unavailable.mockResolvedValue("salon_not_found");
    expect((await get()).status).toBe(404);
  });

  it("429: limit żądań IP", async () => {
    h.api.mockResolvedValue({ success: false, reset: 30_000 });
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
  });

  it("500: błąd bazy → stały komunikat", async () => {
    h.unavailable.mockRejectedValue(new Error("db down"));
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się sprawdzić bonów salonu");
  });
});

describe("POST /api/salons/[id]/vouchers/check", () => {
  it("200: saldo brutto, ważność, stan; bez imion, id bonu i kodu; no-store", async () => {
    const res = await post({ code: CODE.toLowerCase() });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.data).toEqual({
      voucher: { ...VOUCHER, validUntil: "2027-12-07T10:00:00.000Z" },
      usable: true,
    });
    const text = JSON.stringify(body);
    for (const key of ["recipientName", "buyerName", "buyerEmail", "dedication", "voucherId", "codeHash", "ABCD"]) {
      expect(text).not.toContain(key);
    }
    // Kod znormalizowany, salon z adresu.
    expect(h.preview).toHaveBeenCalledWith(SALON, "ABCDEFGHJKLMNPQR");
    expect(h.ip).toHaveBeenCalledWith("203.0.113.9");
    expect(h.salon).toHaveBeenCalledWith(SALON);
  });

  it.each([
    ["used", 0],
    ["expired", 5000],
    ["pending_payment", 20000],
    ["cancelled", 20000],
  ])("200: bon %s → usable false", async (status, balanceGr) => {
    h.preview.mockResolvedValue({ ok: true, voucher: { ...VOUCHER, status, balanceGr } });
    expect((await (await post({ code: CODE })).json()).data.usable).toBe(false);
  });

  it.each([
    ["niepoprawny JSON", "{"],
    ["brak kodu", {}],
    ["pusty kod", { code: "   " }],
    ["nadmiarowe pole", { code: CODE, salonId: SALON }],
    ["za długi kod", { code: "A".repeat(41) }],
  ])("400: %s (bez limitu salonu i bazy)", async (_n, body) => {
    expect((await post(body)).status).toBe(400);
    expect(h.salon).not.toHaveBeenCalled();
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("400: zły format kodu → komunikat o formacie; limit IP policzony, salonu nie", async () => {
    const res = await post({ code: "ABCD-EFGH-JKLM-NPQ0" });
    expect(res.status).toBe(400);
    expect((await res.json()).details.code).toContain("16 znaków");
    expect(h.ip).toHaveBeenCalledTimes(1);
    expect(h.salon).not.toHaveBeenCalled();
  });

  it("400: id salonu nie jest UUID", async () => {
    expect((await post({ code: CODE }, "nie-uuid")).status).toBe(400);
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("403: moduł bonów wyłączony", async () => {
    h.preview.mockResolvedValue({ ok: false, reason: "module_disabled" });
    const res = await post({ code: CODE });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("VOUCHER_CHECK_UNAVAILABLE");
  });

  it("404: nieznany kod i bon innego salonu dają tę samą odpowiedź (jedna ścieżka not_found)", async () => {
    h.preview.mockResolvedValue({ ok: false, reason: "not_found" });
    const res = await post({ code: CODE });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      success: false,
      error: "Nie znaleziono bonu o tym kodzie w tym salonie. Sprawdź, czy kod jest przepisany bez błędów.",
    });
  });

  it("404: salon nie istnieje", async () => {
    h.preview.mockResolvedValue({ ok: false, reason: "salon_not_found" });
    expect((await post({ code: CODE })).status).toBe(404);
  });

  it("429: limit IP przed czymkolwiek — bez parsowania, limitu salonu i bazy", async () => {
    h.ip.mockResolvedValue({ allowed: false, retryAfterMs: 120_500 });
    const res = await post({ code: CODE }, "nie-uuid");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("121");
    expect(h.salon).not.toHaveBeenCalled();
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("429: limit salonu przed wyszukiwaniem", async () => {
    h.salon.mockResolvedValue({ allowed: false, retryAfterMs: 1 });
    const res = await post({ code: CODE });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("1");
    expect(h.preview).not.toHaveBeenCalled();
  });

  it("500: błąd bazy → stały komunikat; w logach bez kodu", async () => {
    h.preview.mockRejectedValue(new Error(`boom ${CODE}`));
    const res = await post({ code: CODE });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się sprawdzić bonu");
    expect(logged()).not.toMatch(/ABCD|EFGH/);
  });

  it("logi przy limitach bez kodu i bez adresu IP", async () => {
    h.ip.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1000 });
    await post({ code: CODE });
    h.salon.mockResolvedValueOnce({ allowed: false, retryAfterMs: 1000 });
    await post({ code: CODE });
    expect(h.logger.warn).toHaveBeenCalledTimes(2);
    expect(logged()).not.toMatch(/ABCD|203\.0\.113/);
  });
});
