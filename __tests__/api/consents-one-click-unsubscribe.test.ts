// @vitest-environment node
/**
 * POST /api/consents/unsubscribe/one-click — adres z nagłówka List-Unsubscribe (RFC 8058).
 * Treść `List-Unsubscribe=One-Click` wycofuje zgodę wskazaną tokenem jednego kliknięcia
 * z zapytania. Stały token wypisania w zapytaniu nie przechodzi, a token jednego kliknięcia
 * nie otwiera strony `/wypisz` (jej trasa go odrzuca). GET nie istnieje (405 z Next).
 * Podpis i odczyt zgody: consent-one-click-token.test.ts i consents-registry.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  limit: vi.fn(async (_ip: string) => ({ success: true, remaining: 9, reset: 60_000 })),
  withdraw: vi.fn(),
  withdrawOneClick: vi.fn(),
  check: vi.fn(),
  confirm: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  createRateLimit: () => ({ checkAsync: m.limit }),
  getClientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/consents/registry", () => ({
  withdrawByUnsubscribeToken: m.withdraw,
  withdrawByOneClickToken: m.withdrawOneClick,
  checkUnsubscribeToken: m.check,
  confirmByToken: m.confirm,
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import * as oneClickRoute from "@/app/api/consents/unsubscribe/one-click/route";
import { POST as pagePOST } from "@/app/api/consents/unsubscribe/route";

const { POST } = oneClickRoute;
/** Token jednego kliknięcia (kształt; podpis sprawdza rejestr, tu atrapa). */
const TOKEN = `o1.${"A".repeat(64)}`;
/** Stały token wypisania (strona /wypisz#token) — nigdy w zapytaniu. */
const STABLE_TOKEN = "A".repeat(43);
const BASE = "https://app.example.test/api/consents/unsubscribe/one-click";
const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";

function url(query = `?token=${TOKEN}`): string {
  return `${BASE}${query}`;
}

function oneClick(
  query?: string,
  body: BodyInit | null = ONE_CLICK_BODY,
  contentType: string | null = "application/x-www-form-urlencoded"
): Promise<Response> {
  const headers: Record<string, string> = contentType ? { "content-type": contentType } : {};
  return POST(new Request(url(query), { method: "POST", headers, ...(body === null ? {} : { body }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  m.limit.mockResolvedValue({ success: true, remaining: 9, reset: 60_000 });
  m.withdrawOneClick.mockResolvedValue({ status: "withdrawn", purpose: "okienka", salonName: "Studio Ola" });
});

describe("POST /api/consents/unsubscribe/one-click", () => {
  it("200: treść List-Unsubscribe=One-Click (urlencoded) wycofuje zgodę tokenu z zapytania", async () => {
    const res = await oneClick();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(true);
    expect(String(body.message)).toContain("Studio Ola");
    expect(m.withdrawOneClick).toHaveBeenCalledWith(TOKEN);
  });

  it("200: treść jako multipart/form-data (RFC 8058 dopuszcza oba)", async () => {
    const form = new FormData();
    form.set("List-Unsubscribe", "One-Click");
    const res = await POST(new Request(url(), { method: "POST", body: form }));
    expect(res.status).toBe(200);
    expect(m.withdrawOneClick).toHaveBeenCalledWith(TOKEN);
  });

  it("200: ponowne wypisanie jest idempotentne", async () => {
    expect((await oneClick()).status).toBe(200);
    expect((await oneClick()).status).toBe(200);
    expect(m.withdrawOneClick).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["brak tokenu", ""],
    ["pusty token", "?token="],
    ["token o złym kształcie", "?token=krotki"],
    ["token za długi", `?token=${TOKEN}A`],
    ["token bez prefiksu wersji", `?token=${"A".repeat(64)}`],
    ["token podany dwa razy", `?token=${TOKEN}&token=${TOKEN}`],
    ["stały token wypisania zamiast tokenu jednego kliknięcia", `?token=${STABLE_TOKEN}`],
    ["token pod inną nazwą", `?t=${TOKEN}`],
  ])("400: %s, logika niewołana", async (_l, query) => {
    const res = await oneClick(query);
    expect(res.status).toBe(400);
    expect(((await res.json()) as Record<string, unknown>).success).toBe(false);
    expect(m.withdrawOneClick).not.toHaveBeenCalled();
  });

  it.each([
    ["bez treści", null, null],
    ["inna wartość pola", "List-Unsubscribe=Yes", "application/x-www-form-urlencoded"],
    ["inne pole", "unsubscribe=One-Click", "application/x-www-form-urlencoded"],
    ["JSON zamiast formularza", JSON.stringify({ "List-Unsubscribe": "One-Click" }), "application/json"],
    ["tekst bez typu formularza", ONE_CLICK_BODY, "text/plain"],
  ])("400: %s, logika niewołana", async (_l, body, contentType) => {
    expect((await oneClick(undefined, body, contentType)).status).toBe(400);
    expect(m.withdrawOneClick).not.toHaveBeenCalled();
  });

  it("429: limit na IP przed odczytem tokenu, z Retry-After, logika niewołana", async () => {
    m.limit.mockResolvedValue({ success: false, remaining: 0, reset: 42_000 });
    const res = await oneClick();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("42");
    expect(m.withdrawOneClick).not.toHaveBeenCalled();
  });

  it("404: nieznany token, bez nazwy salonu", async () => {
    m.withdrawOneClick.mockResolvedValue({ status: "invalid" });
    const res = await oneClick();
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(false);
    expect(JSON.stringify(body)).not.toContain("Studio");
  });

  it("500: błąd bazy bez szczegółów i bez tokenu w logu", async () => {
    m.withdrawOneClick.mockRejectedValue(new Error(`connection lost ${TOKEN}`));
    const res = await oneClick();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("connection lost");
    expect(text).not.toContain(TOKEN);
    expect(m.logger.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(TOKEN);
  });

  it("żaden log nie zawiera tokenu przy udanym wypisaniu", async () => {
    await oneClick();
    const all = JSON.stringify([m.logger.info.mock.calls, m.logger.warn.mock.calls, m.logger.error.mock.calls, m.logger.debug.mock.calls]);
    expect(all).not.toContain(TOKEN);
  });
});

describe("rozdział tokenów", () => {
  it("trasa nie ma GET (Next odpowiada 405): adres z nagłówka niczego nie otwiera", () => {
    expect("GET" in oneClickRoute).toBe(false);
  });

  it.each([
    ["odczyt stanu (open)", { action: "open", token: TOKEN }],
    ["wypisanie przyciskiem", { token: TOKEN }],
  ])("token jednego kliknięcia nie otwiera strony /wypisz: %s → 400, rejestr niewołany", async (_l, body) => {
    const res = await pagePOST(
      new Request("http://localhost/api/consents/unsubscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
    expect(res.status).toBe(400);
    expect(m.check).not.toHaveBeenCalled();
    expect(m.withdraw).not.toHaveBeenCalled();
  });

  it("odpowiedź 200 nie zwraca stanu zgody ani celu", async () => {
    const body = (await (await oneClick()).json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("data");
    expect(body).not.toHaveProperty("purpose");
    expect(body).not.toHaveProperty("status");
  });
});
