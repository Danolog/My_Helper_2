// @vitest-environment node
/**
 * POST /api/visit-photos/[id]/consent-link — „Poproś o zgodę e-mailem” (autopilot A4b).
 * Salon z sesji, adres z karty (nigdy z żądania), tryb tylko do odczytu → 403, pracownik tylko
 * swoje zdjęcie, token nie wraca w odpowiedzi. Wysyłkę i ślad z kanałem sprawdza
 * __tests__/lib/visit-photos-link-email.test.ts.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enabled: vi.fn(() => true),
  staff: vi.fn(),
  writable: vi.fn(),
  find: vi.fn(),
  send: vi.fn(),
  limit: vi.fn(async (_key: string) => ({ success: true, remaining: 9, reset: 60_000 })),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/features", () => ({ isVisitPhotosEnabled: m.enabled }));
vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: m.staff }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: m.writable }));
vi.mock("@/lib/visit-photos/repository", () => ({ findVisitPhoto: m.find }));
vi.mock("@/lib/visit-photos/link-email", () => ({ sendPhotoConsentRequestEmail: m.send }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: m.limit }) }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { POST } from "@/app/api/visit-photos/[id]/consent-link/route";
import { PhotoConsentError } from "@/lib/visit-photos/consents";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";

const SALON = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const EMPLOYEE = "33333333-3333-4333-8333-333333333333";

const owner = { ctx: { salonId: SALON, userId: "u-owner", role: "owner", employeeId: null } };
const employee = { ctx: { salonId: SALON, userId: "u-emp", role: "employee", employeeId: EMPLOYEE } };

const CONFIRMED = { recipientConfirmed: true, statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION };

/** Znacznik „żądanie bez treści” (undefined uruchomiłby wartość domyślną parametru). */
const NO_BODY = Symbol("no-body");

async function call(id = PHOTO, body: unknown = CONFIRMED) {
  const init: RequestInit = { method: "POST" };
  if (body !== NO_BODY) init.body = typeof body === "string" ? body : JSON.stringify(body);
  const res = await POST(new Request(`http://localhost/api/visit-photos/${id}/consent-link`, init), {
    params: Promise.resolve({ id }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.enabled.mockReturnValue(true);
  m.staff.mockResolvedValue(owner);
  m.writable.mockResolvedValue(null);
  m.find.mockResolvedValue({ id: PHOTO, status: "czeka_na_zgode", employeeId: EMPLOYEE });
  m.send.mockResolvedValue({ sent: true });
  m.limit.mockResolvedValue({ success: true, remaining: 9, reset: 60_000 });
});

describe("POST /api/visit-photos/[id]/consent-link", () => {
  it("200: wysyłka na kartę, bez tokenu w odpowiedzi; salon i konto z sesji", async () => {
    const res = await call();
    expect(res).toEqual({ status: 200, body: { success: true, data: { channel: "email" } } });
    expect(m.send).toHaveBeenCalledWith(SALON, PHOTO, {
      actorUserId: "u-owner",
      recipientConfirmed: true,
      statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION,
    });
  });

  it.each([
    ["brak numeru wersji (panel sprzed zmiany)", { recipientConfirmed: true }],
    ["nieaktualny numer wersji", { recipientConfirmed: true, statementVersion: "zdjecie.adres.v0" }],
  ])("409 STATEMENTS_OUTDATED: %s → bez wysyłki", async (_name, body) => {
    const res = await call(PHOTO, body);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("STATEMENTS_OUTDATED");
    expect(res.body.error).toMatch(/Odśwież stronę/);
    expect(m.find).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it("404 przy wyłączonej fladze, przed sesją", async () => {
    m.enabled.mockReturnValue(false);
    expect((await call()).status).toBe(404);
    expect(m.staff).not.toHaveBeenCalled();
  });

  it("400 zły format id", async () => {
    expect((await call("nie-uuid")).status).toBe(400);
    expect(m.send).not.toHaveBeenCalled();
  });

  it.each([
    ["bez treści", NO_BODY],
    ["zły JSON", "{"],
    ["oświadczenie false", { recipientConfirmed: false }],
    ["oświadczenie jako tekst", { recipientConfirmed: "true" }],
    ["dodatkowe pole (adres z żądania)", { recipientConfirmed: true, statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION, email: "x@example.pl" }],
    ["numer wersji o złym kształcie", { recipientConfirmed: true, statementVersion: "<b>v1</b>" }],
  ])("400: %s → brak oświadczenia personelu, bez wysyłki", async (_name, body) => {
    const res = await call(PHOTO, body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("RECIPIENT_NOT_CONFIRMED");
    expect(m.send).not.toHaveBeenCalled();
    expect(m.limit).not.toHaveBeenCalled();
  });

  it("401 bez sesji", async () => {
    m.staff.mockResolvedValue({ error: NextResponse.json({ success: false }, { status: 401 }) });
    expect((await call()).status).toBe(401);
  });

  it("403 tryb tylko do odczytu, bez wysyłki", async () => {
    m.writable.mockResolvedValue(NextResponse.json({ success: false, code: "SALON_READ_ONLY" }, { status: 403 }));
    expect((await call()).status).toBe(403);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("403 pracownik i cudze zdjęcie; 200 dla własnego", async () => {
    m.staff.mockResolvedValue(employee);
    m.find.mockResolvedValueOnce({ id: PHOTO, status: "czeka_na_zgode", employeeId: "inny" });
    expect((await call()).status).toBe(403);
    expect((await call()).status).toBe(200);
  });

  it("404 zdjęcie spoza salonu albo wygasłe", async () => {
    m.find.mockResolvedValueOnce(null);
    expect((await call()).status).toBe(404);
    m.find.mockResolvedValueOnce({ id: PHOTO, status: "wygasly", employeeId: null });
    expect((await call()).status).toBe(404);
  });

  it.each([
    ["NO_CLIENT", new PhotoConsentError("NO_CLIENT")],
    ["ALREADY_DECIDED", new PhotoConsentError("ALREADY_DECIDED")],
    // SEC-A4b-1: adres zniknął z karty między sprawdzeniem a wydaniem linku.
    ["NO_EMAIL", new PhotoConsentError("NO_EMAIL")],
    // adres na karcie zmieniono po zrobieniu zdjęcia — link nie powstaje.
    ["CARD_EMAIL_CHANGED", new PhotoConsentError("CARD_EMAIL_CHANGED")],
  ])("409 %s", async (code, error) => {
    m.send.mockRejectedValue(error);
    const res = await call();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(code);
  });

  it("409 CARD_EMAIL_CHANGED: komunikat mówi, że link dla tego zdjęcia nie powstanie i zdjęcie zniknie po 30 dniach", async () => {
    m.send.mockRejectedValue(new PhotoConsentError("CARD_EMAIL_CHANGED"));
    const res = await call();
    expect(res.body.error).toEqual(expect.stringContaining("nie powstanie"));
    expect(res.body.error).toEqual(expect.stringContaining("30 dniach"));
    expect(res.body.error).toEqual(expect.stringContaining("nie miała wtedy adresu"));
  });

  it("409 NO_EMAIL: komunikat nie każe ponawiać i mówi o następnym zdjęciu", async () => {
    m.send.mockRejectedValue(new PhotoConsentError("NO_EMAIL"));
    const res = await call();
    expect(res.body.error).not.toEqual(expect.stringContaining("spróbuj ponownie"));
    expect(res.body.error).toEqual(expect.stringContaining("następnym zdjęciu"));
  });

  it("400 RECIPIENT_NOT_CONFIRMED z warstwy wydania (obrona w głąb)", async () => {
    m.send.mockRejectedValue(new PhotoConsentError("RECIPIENT_NOT_CONFIRMED"));
    expect((await call()).status).toBe(400);
  });

  it("409 NO_EMAIL, 502 wysyłka nie wyszła, 500 brak adresu aplikacji", async () => {
    m.send.mockResolvedValueOnce({ sent: false, reason: "no_email" });
    expect((await call()).body.code).toBe("NO_EMAIL");
    m.send.mockResolvedValueOnce({ sent: false, reason: "send_failed" });
    expect((await call()).status).toBe(502);
    m.send.mockResolvedValueOnce({ sent: false, reason: "no_url" });
    expect((await call()).status).toBe(500);
  });

  it("429 ponad limit na salon", async () => {
    m.limit.mockResolvedValue({ success: false, remaining: 0, reset: 120_000 });
    expect((await call()).status).toBe(429);
    expect(m.limit).toHaveBeenCalledWith(SALON);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("500 nieoczekiwany błąd", async () => {
    m.send.mockRejectedValue(new Error("db down"));
    expect((await call()).status).toBe(500);
  });
});
