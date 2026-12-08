// @vitest-environment node
/**
 * POST /api/consents/unsubscribe i POST /api/consents/confirm — publiczne trasy
 * linków zgody (bez logowania). Token wyłącznie w treści; Zod `.strict()`;
 * limit na IP; odpowiedzi bez danych klienta; tryb tylko do odczytu salonu nie
 * blokuje (trasy nie wołają requireWritableSalon). Logikę rejestru sprawdzają
 * consents-registry.test.ts i client-consents.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  limit: vi.fn(async (_ip: string) => ({ success: true, remaining: 9, reset: 60_000 })),
  withdraw: vi.fn(),
  check: vi.fn(),
  confirm: vi.fn(),
  requireWritableSalon: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  createRateLimit: () => ({ checkAsync: m.limit }),
  getClientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/consents/registry", () => ({
  withdrawByUnsubscribeToken: m.withdraw,
  checkUnsubscribeToken: m.check,
  confirmByToken: m.confirm,
}));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: m.requireWritableSalon }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { POST as confirmPOST } from "@/app/api/consents/confirm/route";
import { POST as unsubscribePOST } from "@/app/api/consents/unsubscribe/route";

const TOKEN = "A".repeat(43);

function post(handler: (r: Request) => Promise<Response>, body: unknown, url = "http://localhost/api/consents/x") {
  return handler(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  ).then(async (res) => ({ status: res.status, body: (await res.json()) as Record<string, unknown>, headers: res.headers }));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.limit.mockResolvedValue({ success: true, remaining: 9, reset: 60_000 });
});

describe.each([
  ["unsubscribe", unsubscribePOST, m.withdraw],
  ["confirm", confirmPOST, m.confirm],
] as const)("POST /api/consents/%s — wspólne", (_name, handler, logic) => {
  it.each([
    ["zły JSON", "{"],
    ["brak tokenu", {}],
    ["token o złym kształcie", { token: "krotki" }],
    ["token z dodatkiem", { token: `${TOKEN}=` }],
    ["pole spoza schematu (.strict)", { token: TOKEN, clientId: "x" }],
  ])("400: %s, logika niewołana", async (_l, body) => {
    expect((await post(handler, body)).status).toBe(400);
    expect(logic).not.toHaveBeenCalled();
  });

  it("token w adresie bez treści → 400", async () => {
    const res = await handler(new Request(`http://localhost/api/consents/x?token=${TOKEN}`, { method: "POST" }));
    expect(res.status).toBe(400);
    expect(logic).not.toHaveBeenCalled();
  });

  it("429: limit na IP, z Retry-After, logika niewołana", async () => {
    m.limit.mockResolvedValue({ success: false, remaining: 0, reset: 42_000 });
    const r = await post(handler, { token: TOKEN });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("42");
    expect(logic).not.toHaveBeenCalled();
  });

  it("404: nieznany token, bez nazwy salonu", async () => {
    logic.mockResolvedValue({ status: "invalid" });
    const r = await post(handler, { token: TOKEN });
    expect(r.status).toBe(404);
    expect(r.body.success).toBe(false);
  });

  it("500: błąd bazy bez szczegółów i bez tokenu w logu", async () => {
    logic.mockRejectedValue(new Error("connection lost"));
    const r = await post(handler, { token: TOKEN });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("connection lost");
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(TOKEN);
  });
});

describe("POST /api/consents/unsubscribe", () => {
  it("200: wypisano, tekst z nazwą salonu, bez danych klienta; bez bramki trybu tylko do odczytu", async () => {
    m.withdraw.mockResolvedValue({ status: "withdrawn", purpose: "okienka", salonName: "Salon Ania" });
    const r = await post(unsubscribePOST, { token: TOKEN });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      success: true,
      heading: "Wypisano.",
      message: "Nie dostaniesz już wiadomości o wolnych terminach od Salon Ania.",
    });
    expect(m.withdraw).toHaveBeenCalledWith(TOKEN);
    expect(m.requireWritableSalon).not.toHaveBeenCalled();
  });

  it("200 także ponownie (idempotentne)", async () => {
    m.withdraw.mockResolvedValue({ status: "withdrawn", purpose: "okienka", salonName: "S" });
    expect((await post(unsubscribePOST, { token: TOKEN })).status).toBe(200);
    expect((await post(unsubscribePOST, { token: TOKEN })).status).toBe(200);
  });
});

describe("POST /api/consents/unsubscribe — odczyt stanu (action: open, strona /wypisz#)", () => {
  it.each([
    ["active", "Salon Ania"],
    ["withdrawn", "Salon Ania"],
  ] as const)("200: stan %s z nazwą salonu; nic nie wycofuje", async (status, salonName) => {
    m.check.mockResolvedValue({ status, purpose: "okienka", salonName });
    const r = await post(unsubscribePOST, { action: "open", token: TOKEN });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: { status, salonName } });
    expect(m.check).toHaveBeenCalledWith(TOKEN);
    expect(m.withdraw).not.toHaveBeenCalled();
  });

  it("404: nieznany token, bez nazwy salonu", async () => {
    m.check.mockResolvedValue({ status: "invalid" });
    const r = await post(unsubscribePOST, { action: "open", token: TOKEN });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ success: false, error: "Ten link wypisania nie działa. Sprawdź, czy skopiowano go w całości." });
  });

  it.each([
    ["inna akcja", { action: "withdraw", token: TOKEN }],
    ["akcja bez tokenu", { action: "open" }],
    ["akcja z tokenem o złym kształcie", { action: "open", token: "krotki" }],
    ["akcja z polem spoza schematu", { action: "open", token: TOKEN, clientId: "x" }],
  ])("400: %s, logika niewołana", async (_l, body) => {
    expect((await post(unsubscribePOST, body)).status).toBe(400);
    expect(m.check).not.toHaveBeenCalled();
    expect(m.withdraw).not.toHaveBeenCalled();
  });

  it("429: ten sam limit na IP co wypisanie", async () => {
    m.limit.mockResolvedValue({ success: false, remaining: 0, reset: 5_000 });
    const r = await post(unsubscribePOST, { action: "open", token: TOKEN });
    expect(r.status).toBe(429);
    expect(m.check).not.toHaveBeenCalled();
  });

  it("500: błąd bazy bez szczegółów i bez tokenu w logu", async () => {
    m.check.mockRejectedValue(new Error("connection lost"));
    const r = await post(unsubscribePOST, { action: "open", token: TOKEN });
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("connection lost");
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(TOKEN);
  });
});

describe("POST /api/consents/confirm", () => {
  it("200: potwierdzona, tekst z nazwą salonu", async () => {
    m.confirm.mockResolvedValue({ status: "confirmed", salonName: "Salon Ania" });
    const r = await post(confirmPOST, { token: TOKEN });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(String(r.body.message)).toContain("Salon Ania");
    expect(m.confirm).toHaveBeenCalledWith(TOKEN);
    expect(m.requireWritableSalon).not.toHaveBeenCalled();
  });

  it("409: wycofana", async () => {
    m.confirm.mockResolvedValue({ status: "withdrawn", salonName: "S" });
    expect((await post(confirmPOST, { token: TOKEN })).status).toBe(409);
  });

  it("410: wygasła po 30 dniach", async () => {
    m.confirm.mockResolvedValue({ status: "expired", salonName: "S" });
    expect((await post(confirmPOST, { token: TOKEN })).status).toBe(410);
  });
});
