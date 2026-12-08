/**
 * /api/visit-photos/[id] — podgląd i usunięcie zdjęcia wizyty (A2b).
 *
 * Warunki recenzji A1 (Ethan 1–3) i A2a:
 * - wejście to id zdjęcia, salon z sesji; zdjęcie innego salonu → 404 i ZERO wywołań readPrivate;
 * - nagłówki: Cache-Control private, no-store; X-Content-Type-Options nosniff; Content-Type
 *   z wyniku readPrivate;
 * - uprawnienia: GET — właściciel i recepcja każde zdjęcie, pracownik tylko swoje (inne → 403);
 *   DELETE — tylko właściciel (`requireSalonStaff({ roles: [] })`); 401 bez sesji;
 * - 404: flaga wyłączona (przed sesją), status `wygasly`, brak obiektu (readPrivate → null);
 * - 400 zły format id; 500 bez szczegółów; ślad odczytu bez danych klientki.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, createRouteParams } from "./helpers";

const m = vi.hoisted(() => ({
  requireSalonStaff: vi.fn(),
  findVisitPhoto: vi.fn(),
  deleteVisitPhoto: vi.fn(),
  auditVisitPhoto: vi.fn(),
  readPrivate: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: (...a: unknown[]) => m.requireSalonStaff(...a) }));
vi.mock("@/lib/storage-private", () => ({ readPrivate: (...a: unknown[]) => m.readPrivate(...a) }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("@/lib/visit-photos/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/visit-photos/repository")>();
  return {
    VisitPhotoError: actual.VisitPhotoError,
    findVisitPhoto: (...a: unknown[]) => m.findVisitPhoto(...a),
    deleteVisitPhoto: (...a: unknown[]) => m.deleteVisitPhoto(...a),
    auditVisitPhoto: (...a: unknown[]) => m.auditVisitPhoto(...a),
  };
});

import { DELETE, GET } from "@/app/api/visit-photos/[id]/route";
import { VisitPhotoError } from "@/lib/visit-photos/repository";

const SALON_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const EMP = "55555555-5555-4555-8555-555555555555";
const OBJECT = `${SALON_A}/44444444-4444-4444-8444-444444444444.jpg`;
const BYTES = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);

const ctx = (role: "owner" | "receptionist" | "employee", employeeId: string | null = null) => ({
  ctx: { salonId: SALON_A, role, employeeId, userId: `user-${role}` },
});
const denied = (status: number) => ({ error: NextResponse.json({ success: false }, { status }) });
const photoRow = (extra: Record<string, unknown> = {}) => ({
  id: PHOTO,
  salonId: SALON_A,
  objectName: OBJECT,
  status: "czeka_na_zgode",
  employeeId: EMP,
  ...extra,
});

const get = (id = PHOTO) => GET(createMockRequest(`http://localhost/api/visit-photos/${id}`), createRouteParams(id));
const del = (id = PHOTO) =>
  DELETE(createMockRequest(`http://localhost/api/visit-photos/${id}`, { method: "DELETE" }), createRouteParams(id));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  m.requireSalonStaff.mockResolvedValue(ctx("owner"));
  m.findVisitPhoto.mockResolvedValue(photoRow());
  m.readPrivate.mockResolvedValue({ data: BYTES, contentType: "image/jpeg" });
  m.deleteVisitPhoto.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/visit-photos/[id]", () => {
  it("200: bajty z readPrivate i trzy nagłówki; nazwa obiektu z wiersza, salon z sesji; ślad odczytu", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(BYTES)).toBe(true);
    expect(m.findVisitPhoto).toHaveBeenCalledWith(SALON_A, PHOTO);
    expect(m.readPrivate).toHaveBeenCalledWith(SALON_A, OBJECT);
    expect(m.auditVisitPhoto).toHaveBeenCalledWith("visit_photo.read", {
      salonId: SALON_A,
      photoId: PHOTO,
      actorUserId: "user-owner",
    });
  });

  it("?download=1 → załącznik z nazwą bez danych klientki (id zdjęcia + rozszerzenie z typu); ślad odczytu", async () => {
    m.readPrivate.mockResolvedValue({ data: BYTES, contentType: "image/webp" });
    const res = await GET(
      createMockRequest(`http://localhost/api/visit-photos/${PHOTO}?download=1`),
      createRouteParams(PHOTO)
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(`attachment; filename="zdjecie-pracy-${PHOTO}.webp"`);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(m.auditVisitPhoto).toHaveBeenCalledWith("visit_photo.read", expect.objectContaining({ photoId: PHOTO }));
  });

  it("bez ?download (albo inna wartość) → inline", async () => {
    expect((await get()).headers.get("Content-Disposition")).toBe("inline");
    const res = await GET(
      createMockRequest(`http://localhost/api/visit-photos/${PHOTO}?download=yes`),
      createRouteParams(PHOTO)
    );
    expect(res.headers.get("Content-Disposition")).toBe("inline");
  });

  it("?download=1 pracownika przy cudzym zdjęciu → 403, bez bajtów", async () => {
    m.requireSalonStaff.mockResolvedValue(ctx("employee", "66666666-6666-4666-8666-666666666666"));
    const res = await GET(
      createMockRequest(`http://localhost/api/visit-photos/${PHOTO}?download=1`),
      createRouteParams(PHOTO)
    );
    expect(res.status).toBe(403);
    expect(m.readPrivate).not.toHaveBeenCalled();
  });

  it("Content-Type z wyniku readPrivate (png)", async () => {
    m.readPrivate.mockResolvedValue({ data: BYTES, contentType: "image/png" });
    expect((await get()).headers.get("Content-Type")).toBe("image/png");
  });

  it("flaga wyłączona → 404 przed sesją i bazą", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
    expect((await get()).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
    expect(m.findVisitPhoto).not.toHaveBeenCalled();
  });

  it("zły format id → 400 bez sesji i bazy", async () => {
    expect((await get("nie-uuid")).status).toBe(400);
    expect(m.findVisitPhoto).not.toHaveBeenCalled();
  });

  it("brak sesji → 401", async () => {
    m.requireSalonStaff.mockResolvedValue(denied(401));
    expect((await get()).status).toBe(401);
    expect(m.findVisitPhoto).not.toHaveBeenCalled();
  });

  it("konto z kilkoma rekordami pracownika → 403 (z requireSalonStaff)", async () => {
    m.requireSalonStaff.mockResolvedValue(denied(403));
    expect((await get()).status).toBe(403);
  });

  it("zalogowany salon B pyta o zdjęcie salonu A → 404, zero wywołań readPrivate", async () => {
    m.requireSalonStaff.mockResolvedValue({ ctx: { salonId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", role: "owner", employeeId: null, userId: "u-b" } });
    m.findVisitPhoto.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(404);
    expect(m.findVisitPhoto).toHaveBeenCalledWith("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", PHOTO);
    expect(m.readPrivate).not.toHaveBeenCalled();
    expect(m.auditVisitPhoto).not.toHaveBeenCalled();
  });

  it("status wygasly → 404 bez readPrivate", async () => {
    m.findVisitPhoto.mockResolvedValue(photoRow({ status: "wygasly" }));
    expect((await get()).status).toBe(404);
    expect(m.readPrivate).not.toHaveBeenCalled();
  });

  it("brak obiektu w zasobniku (readPrivate → null) → 404, bez śladu odczytu", async () => {
    m.readPrivate.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
    expect(m.auditVisitPhoto).not.toHaveBeenCalled();
  });

  it("recepcja: każde zdjęcie salonu → 200", async () => {
    m.requireSalonStaff.mockResolvedValue(ctx("receptionist"));
    m.findVisitPhoto.mockResolvedValue(photoRow({ employeeId: null }));
    expect((await get()).status).toBe(200);
  });

  it("pracownik: zdjęcie przypisane do niego → 200; cudze zdjęcie salonu → 403 bez readPrivate", async () => {
    m.requireSalonStaff.mockResolvedValue(ctx("employee", EMP));
    expect((await get()).status).toBe(200);
    m.readPrivate.mockClear();
    m.findVisitPhoto.mockResolvedValue(photoRow({ employeeId: "66666666-6666-4666-8666-666666666666" }));
    expect((await get()).status).toBe(403);
    m.findVisitPhoto.mockResolvedValue(photoRow({ employeeId: null }));
    expect((await get()).status).toBe(403);
    expect(m.readPrivate).not.toHaveBeenCalled();
  });

  it("pracownik bez rekordu employees → 403", async () => {
    m.requireSalonStaff.mockResolvedValue(ctx("employee", null));
    expect((await get()).status).toBe(403);
  });

  it("błąd zasobnika → 500 bez szczegółów", async () => {
    m.readPrivate.mockRejectedValue(new Error("gcs secret-detail"));
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret-detail");
  });
});

describe("DELETE /api/visit-photos/[id]", () => {
  it("właściciel → 200, usunięcie w salonie z sesji z kontem do śladu; bramka tylko dla właściciela", async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(m.requireSalonStaff).toHaveBeenCalledWith({ roles: [] });
    expect(m.deleteVisitPhoto).toHaveBeenCalledWith(SALON_A, PHOTO, "user-owner");
  });

  it("brak sesji → 401; pracownik albo recepcja → 403; nic nie usunięte", async () => {
    m.requireSalonStaff.mockResolvedValueOnce(denied(401)).mockResolvedValueOnce(denied(403));
    expect((await del()).status).toBe(401);
    expect((await del()).status).toBe(403);
    expect(m.deleteVisitPhoto).not.toHaveBeenCalled();
  });

  it("zdjęcie innego salonu albo nieistniejące → 404", async () => {
    m.deleteVisitPhoto.mockResolvedValue(false);
    expect((await del()).status).toBe(404);
  });

  it("zły id → 400", async () => {
    expect((await del("x")).status).toBe(400);
    expect(m.deleteVisitPhoto).not.toHaveBeenCalled();
  });

  it.each(["", "off"])("flaga wyłączona (%j) → właściciel nadal usuwa (200)", async (value) => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", value);
    expect((await del()).status).toBe(200);
    expect(m.deleteVisitPhoto).toHaveBeenCalledTimes(1);
  });

  it("flaga wyłączona: pracownik albo recepcja → nadal 403", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "off");
    m.requireSalonStaff.mockResolvedValueOnce(denied(403));
    expect((await del()).status).toBe(403);
    expect(m.deleteVisitPhoto).not.toHaveBeenCalled();
  });

  it("błąd repozytorium (np. VisitPhotoError) → 500 bez kodu zdjęcia; kopia w galerii nie daje 409", async () => {
    m.deleteVisitPhoto.mockRejectedValue(new VisitPhotoError("FOREIGN_REFERENCE"));
    const res = await del();
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBeUndefined();
  });

  it("błąd → 500", async () => {
    m.deleteVisitPhoto.mockRejectedValue(new Error("boom"));
    expect((await del()).status).toBe(500);
  });
});

