/**
 * Cron retencji tabel auth: wygasłe sesje i rekordy weryfikacji.
 *
 * Strażniki trasy:
 * - sekret crona (requireCronSecret): brak nagłówka → 401, zły → 401,
 *   brak skonfigurowanego sekretu → 500 (fail-closed), wyjście niewołane;
 * - liczniki w odpowiedzi pochodzą z wyjścia systemowego;
 * - błąd wyjścia → 500 bez szczegółów błędu w odpowiedzi;
 * - GET zachowuje się jak POST.
 *
 * Zapytania i partie: __tests__/lib/system-auth-retention.test.ts; zachowanie
 * na prawdziwej bazie (granica, aktywne zostają, liczniki):
 * __tests__/pg/auth-retention.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const { cleanup, visitCleanup, photoCleanup, photoAuditCleanup, copyCleanup, logger } = vi.hoisted(() => ({
  cleanup: vi.fn(),
  copyCleanup: vi.fn(),
  visitCleanup: vi.fn(),
  photoCleanup: vi.fn(),
  photoAuditCleanup: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/logger", () => ({ logger }));
vi.mock("@/lib/server/system", () => ({
  cleanupExpiredAuthRecords: (...a: unknown[]) => cleanup(...a),
  cleanupVisitLinkTokens: (...a: unknown[]) => visitCleanup(...a),
  cleanupExpiredVisitPhotos: (...a: unknown[]) => photoCleanup(...a),
  cleanupExpiredVisitPhotoAudit: (...a: unknown[]) => photoAuditCleanup(...a),
  cleanupOrphanedVisitPhotoCopies: (...a: unknown[]) => copyCleanup(...a),
}));

// Tylko moduł sesji: auth-middleware (bramka CRON_SECRET) zostaje prawdziwy.
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { GET, POST } from "@/app/api/cron/cleanup-expired-auth/route";

const CRON_URL = "http://localhost/api/cron/cleanup-expired-auth";
const SECRET = "test-cron-secret";

function cronRequest(method: "GET" | "POST", secret: string | null = SECRET) {
  return createMockRequest(CRON_URL, {
    method,
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });
}

describe("/api/cron/cleanup-expired-auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = SECRET;
    cleanup.mockResolvedValue({ deletedSessions: 0, deletedVerifications: 0, complete: true });
    visitCleanup.mockResolvedValue({ deleted: 0, complete: true });
    photoCleanup.mockResolvedValue({ deleted: 0, complete: true });
    photoAuditCleanup.mockResolvedValue({ deleted: 0, complete: true });
    copyCleanup.mockResolvedValue({ deleted: 0, complete: true });
  });

  it("kopie zdjęć wizyt bez wpisu galerii (A5) w tym samym przebiegu: liczniki w odpowiedzi", async () => {
    copyCleanup.mockResolvedValue({ deleted: 2, complete: false });
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(200);
    expect(body).toMatchObject({ deletedOrphanedVisitPhotoCopies: 2, orphanedVisitPhotoCopiesComplete: false });
    expect(copyCleanup).toHaveBeenCalledTimes(1);
  });

  it("błąd sprzątania kopii → 500 bez szczegółów, pozostałe retencje wykonane, log tylko tożsamości błędu", async () => {
    copyCleanup.mockRejectedValue(Object.assign(new Error("zdjecia-wizyt/x/y.jpg copy-detail"), { code: "ECONN" }));
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(body).toMatchObject({ success: false, error: "Nie udało się usunąć kopii zdjęć wizyt bez wpisu galerii" });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(photoCleanup).toHaveBeenCalledTimes(1);
    expect(photoAuditCleanup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain("copy-detail");
    expect(logger.error).toHaveBeenCalledWith(
      "[Cron] Cleanup orphaned visit photo copies error",
      expect.objectContaining({ errorCode: "ECONN" })
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("copy-detail");
  });

  it("retencja śladu zdjęć (365 dni) w tym samym przebiegu: liczniki w odpowiedzi", async () => {
    photoAuditCleanup.mockResolvedValue({ deleted: 12, complete: false });
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(200);
    expect(body).toMatchObject({ deletedVisitPhotoAudit: 12, visitPhotoAuditComplete: false });
    expect(photoAuditCleanup).toHaveBeenCalledTimes(1);
  });

  it("błąd retencji śladu zdjęć → 500 bez szczegółów, pozostałe retencje wykonane, log tylko tożsamości błędu", async () => {
    photoAuditCleanup.mockRejectedValue(Object.assign(new Error("MHA02 audit-detail"), { cause: { code: "MHA02" } }));
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(visitCleanup).toHaveBeenCalledTimes(1);
    expect(photoCleanup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain("audit-detail");
    const call = logger.error.mock.calls.find(([msg]) => msg === "[Cron] Cleanup visit photo audit error");
    expect(call).toBeDefined();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("audit-detail");
  });

  it("wyzwalacz śladu wyłączony (VISIT_PHOTO_AUDIT_GUARD_OFF) → 500 dla tej części, pozostałe retencje wykonane, log ze stałym kodem", async () => {
    photoAuditCleanup.mockRejectedValue(
      Object.assign(new Error("visit_photo_audit_events_guard wyłączony"), { code: "VISIT_PHOTO_AUDIT_GUARD_OFF" })
    );
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(body).toMatchObject({ success: false, error: "Nie udało się usunąć starego śladu zdjęć wizyt" });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(visitCleanup).toHaveBeenCalledTimes(1);
    expect(photoCleanup).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "[Cron] Cleanup visit photo audit error",
      expect.objectContaining({ errorCode: "VISIT_PHOTO_AUDIT_GUARD_OFF" })
    );
  });

  it("retencja zdjęć wizyt w tym samym przebiegu: liczniki w odpowiedzi", async () => {
    photoCleanup.mockResolvedValue({ deleted: 3, complete: true });
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(200);
    expect(body).toMatchObject({ deletedVisitPhotos: 3, visitPhotosComplete: true });
    expect(photoCleanup).toHaveBeenCalledTimes(1);
  });

  it("błąd retencji zdjęć → 500 bez szczegółów, pozostałe retencje wykonane, log tylko tożsamości błędu", async () => {
    photoCleanup.mockRejectedValue(Object.assign(new Error("object 1111/2222.jpg photo-detail"), { cause: { code: "ECONN" } }));
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(visitCleanup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain("photo-detail");
    const call = logger.error.mock.calls.find(([msg]) => msg === "[Cron] Cleanup visit photos error");
    expect(call).toBeDefined();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("photo-detail");
  });

  it("retencja tokenów linku „Twoja wizyta” w tym samym przebiegu: liczniki w odpowiedzi", async () => {
    visitCleanup.mockResolvedValue({ deleted: 7, complete: false });
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(200);
    expect(body).toMatchObject({ deletedVisitLinkTokens: 7, visitLinkTokensComplete: false });
    expect(visitCleanup).toHaveBeenCalledTimes(1);
  });

  it("błąd retencji tokenów → 500 bez szczegółów, retencja auth i tak wykonana", async () => {
    visitCleanup.mockRejectedValue(new Error("boom visit-detail"));
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain("visit-detail");
  });

  it("błąd retencji tokenów: log tylko tożsamości błędu (nazwa, kod), bez treści i stosu", async () => {
    const err = Object.assign(new Error("relation appointment_access_tokens /w/AbCdEfGhIjKlMnOpQr_-12 visit-detail"), {
      cause: { code: "42P01" },
    });
    visitCleanup.mockRejectedValue(err);
    await POST(cronRequest("POST"));
    const call = logger.error.mock.calls.find(([msg]) => msg === "[Cron] Cleanup visit link tokens error");
    expect(call).toBeDefined();
    expect(call![1]).toEqual({ errorName: "Error", errorCode: "42P01" });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("visit-detail");
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain("AbCdEfGhIjKlMnOpQr_-12");
  });

  it("błąd retencji auth → 500, retencja tokenów i tak wykonana", async () => {
    cleanup.mockRejectedValue(new Error("boom auth-detail"));
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(visitCleanup).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain("auth-detail");
  });

  it("bez sekretu retencja tokenów niewołana", async () => {
    await POST(cronRequest("POST", null));
    expect(visitCleanup).not.toHaveBeenCalled();
  });

  it("401 bez nagłówka z sekretem", async () => {
    const { status } = await parseResponse(await POST(cronRequest("POST", null)));
    expect(status).toBe(401);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("401 ze złym sekretem", async () => {
    const { status } = await parseResponse(await POST(cronRequest("POST", "wrong-secret")));
    expect(status).toBe(401);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("500, gdy CRON_SECRET nie jest skonfigurowany (fail-closed)", async () => {
    delete process.env.CRON_SECRET;
    const { status } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("200 z poprawnym sekretem: liczniki z wyjścia", async () => {
    cleanup.mockResolvedValue({ deletedSessions: 3, deletedVerifications: 2, complete: true });

    const { status, body } = await parseResponse(await POST(cronRequest("POST")));

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      deletedSessions: 3,
      deletedVerifications: 2,
      complete: true,
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("200 przy zerze do skasowania", async () => {
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(200);
    expect(body).toMatchObject({ success: true, deletedSessions: 0, deletedVerifications: 0 });
  });

  it("przebieg przerwany limitem partii → complete: false w odpowiedzi", async () => {
    cleanup.mockResolvedValue({ deletedSessions: 50_000, deletedVerifications: 0, complete: false });
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(200);
    expect(body.complete).toBe(false);
  });

  it("500 przy błędzie wyjścia, bez treści błędu w odpowiedzi", async () => {
    cleanup.mockRejectedValue(new Error("boom secret-detail"));
    const { status, body } = await parseResponse(await POST(cronRequest("POST")));
    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(JSON.stringify(body)).not.toContain("secret-detail");
  });

  it("GET zachowuje się jak POST", async () => {
    cleanup.mockResolvedValue({ deletedSessions: 1, deletedVerifications: 1, complete: true });
    const { status, body } = await parseResponse(await GET(cronRequest("GET")));
    expect(status).toBe(200);
    expect(body.deletedSessions).toBe(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("GET bez sekretu → 401", async () => {
    const { status } = await parseResponse(await GET(cronRequest("GET", null)));
    expect(status).toBe(401);
    expect(cleanup).not.toHaveBeenCalled();
  });
});
