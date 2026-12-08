/**
 * Trasy kolejki „Gotowe do publikacji” (autopilot A5):
 * - GET /api/visit-photos/queue — lista zdjęć ze zgodą na publikację;
 * - POST /api/visit-photos/[id]/published — „Oznacz jako opublikowane”;
 * - POST /api/visit-photos/[id]/gallery — „Dodaj do galerii salonu”.
 *
 * Wspólne warunki: flaga wyłączona → 404 przed sesją; tylko właściciel
 * (`requireSalonStaff({ roles: [] })`), 401/403 z bramki; salon z sesji; tryb tylko do
 * odczytu → 403 bez zapisu; błąd kolejki → czytelny status; inny błąd → 500 bez szczegółów.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest, createRouteParams, parseResponse } from "./helpers";

const m = vi.hoisted(() => ({
  requireSalonStaff: vi.fn(),
  requireWritableSalon: vi.fn(),
  listPublicationQueue: vi.fn(),
  markVisitPhotoPublished: vi.fn(),
  addVisitPhotoToGallery: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: (...a: unknown[]) => m.requireSalonStaff(...a) }));
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: (...a: unknown[]) => m.requireWritableSalon(...a),
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("@/lib/visit-photos/publication", async () => {
  class PublicationError extends Error {
    constructor(readonly code: string) {
      super(`visit photo publication: ${code}`);
      this.name = "PublicationError";
    }
  }
  return {
    PublicationError,
    listPublicationQueue: (...a: unknown[]) => m.listPublicationQueue(...a),
    markVisitPhotoPublished: (...a: unknown[]) => m.markVisitPhotoPublished(...a),
    addVisitPhotoToGallery: (...a: unknown[]) => m.addVisitPhotoToGallery(...a),
  };
});

import { POST as addToGallery } from "@/app/api/visit-photos/[id]/gallery/route";
import { POST as markPublished } from "@/app/api/visit-photos/[id]/published/route";
import { GET as getQueue } from "@/app/api/visit-photos/queue/route";
import { PublicationError, type PublicationErrorCode } from "@/lib/visit-photos/publication";

const SALON_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const SHARED_AT = new Date("2026-12-08T10:00:00Z");

const owner = { ctx: { salonId: SALON_A, role: "owner", employeeId: null, userId: "user-owner" } };
const denied = (status: number) => ({ error: NextResponse.json({ success: false }, { status }) });
const pubError = (code: PublicationErrorCode) => new (PublicationError as unknown as new (c: string) => Error)(code);

const publishedReq = (body: unknown, id = PHOTO) =>
  markPublished(
    createMockRequest(`http://localhost/api/visit-photos/${id}/published`, { method: "POST", body }),
    createRouteParams(id)
  );
const galleryReq = (id = PHOTO) =>
  addToGallery(
    createMockRequest(`http://localhost/api/visit-photos/${id}/gallery`, { method: "POST" }),
    createRouteParams(id)
  );

const VALID_BODY = { caption: "Efekt usługi „Strzyżenie”.", captionSource: "szablon" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  m.requireSalonStaff.mockResolvedValue(owner);
  m.requireWritableSalon.mockResolvedValue(null);
  m.listPublicationQueue.mockResolvedValue([]);
  m.markVisitPhotoPublished.mockResolvedValue({ sharedAt: SHARED_AT });
  m.addVisitPhotoToGallery.mockResolvedValue({ galleryEntryId: ENTRY });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/visit-photos/queue", () => {
  it("200: lista z salonu z sesji, tylko właściciel, bez pamięci podręcznej", async () => {
    const item = { id: PHOTO, serviceName: "Strzyżenie", social: true, gallery: false, templateCaption: "x" };
    m.listPublicationQueue.mockResolvedValue([item]);
    const res = await getQueue();
    const { status, body } = await parseResponse(res);
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { items: [item] } });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(m.requireSalonStaff).toHaveBeenCalledWith({ roles: [] });
    expect(m.listPublicationQueue).toHaveBeenCalledWith(SALON_A);
  });

  it("200 z pustą listą", async () => {
    const { status, body } = await parseResponse(await getQueue());
    expect(status).toBe(200);
    expect(body.data).toEqual({ items: [] });
  });

  it("flaga wyłączona → 404 przed sesją", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
    expect((await getQueue()).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])("bramka sesji %i → ten sam status, bez odczytu", async (status) => {
    m.requireSalonStaff.mockResolvedValue(denied(status));
    expect((await getQueue()).status).toBe(status);
    expect(m.listPublicationQueue).not.toHaveBeenCalled();
  });

  it("500 bez szczegółów; log tylko tożsamość błędu", async () => {
    m.listPublicationQueue.mockRejectedValue(new Error("query params: Anna"));
    const { status, body } = await parseResponse(await getQueue());
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("Anna");
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain("Anna");
  });
});

describe("POST /api/visit-photos/[id]/published", () => {
  it("200: zapis opisu i źródła; salon z sesji", async () => {
    const { status, body } = await parseResponse(await publishedReq(VALID_BODY));
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, data: { id: PHOTO, sharedAt: SHARED_AT.toISOString() } });
    expect(m.markVisitPhotoPublished).toHaveBeenCalledWith(SALON_A, PHOTO, VALID_BODY);
    expect(m.requireSalonStaff).toHaveBeenCalledWith({ roles: [] });
  });

  it("opis przycinany z białych znaków; źródło ai", async () => {
    await publishedReq({ caption: "  Tekst z AI  ", captionSource: "ai" });
    expect(m.markVisitPhotoPublished).toHaveBeenCalledWith(SALON_A, PHOTO, { caption: "Tekst z AI", captionSource: "ai" });
  });

  it.each([
    ["pusty opis", { caption: "   ", captionSource: "szablon" }],
    ["opis za długi (2201 znaków)", { caption: "a".repeat(2201), captionSource: "szablon" }],
    ["złe źródło", { caption: "x", captionSource: "meta" }],
    ["brak źródła", { caption: "x" }],
    ["dodatkowe pole", { ...VALID_BODY, clientName: "Anna" }],
  ])("400: %s, bez zapisu", async (_label, body) => {
    const { status } = await parseResponse(await publishedReq(body));
    expect(status).toBe(400);
    expect(m.markVisitPhotoPublished).not.toHaveBeenCalled();
  });

  it("400: opis dokładnie 2200 znaków przechodzi (granica)", async () => {
    const { status } = await parseResponse(await publishedReq({ caption: "a".repeat(2200), captionSource: "szablon" }));
    expect(status).toBe(200);
  });

  it("400: zły JSON", async () => {
    const res = await markPublished(
      new Request(`http://localhost/api/visit-photos/${PHOTO}/published`, { method: "POST", body: "{" }),
      createRouteParams(PHOTO)
    );
    expect(res.status).toBe(400);
  });

  it("400: zły format id, przed sesją", async () => {
    expect((await publishedReq(VALID_BODY, "nie-uuid")).status).toBe(400);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });

  it.each([401, 403])("bramka sesji %i → bez zapisu", async (status) => {
    m.requireSalonStaff.mockResolvedValue(denied(status));
    expect((await publishedReq(VALID_BODY)).status).toBe(status);
    expect(m.markVisitPhotoPublished).not.toHaveBeenCalled();
  });

  it("tryb tylko do odczytu → 403 bez zapisu", async () => {
    m.requireWritableSalon.mockResolvedValue(NextResponse.json({ success: false }, { status: 403 }));
    expect((await publishedReq(VALID_BODY)).status).toBe(403);
    expect(m.markVisitPhotoPublished).not.toHaveBeenCalled();
  });

  it("flaga wyłączona → 404 przed sesją", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
    expect((await publishedReq(VALID_BODY)).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });

  it("zdjęcie spoza salonu → 404", async () => {
    m.markVisitPhotoPublished.mockRejectedValue(pubError("NOT_FOUND"));
    const { status, body } = await parseResponse(await publishedReq(VALID_BODY));
    expect(status).toBe(404);
    expect(body.code).toBe("NOT_FOUND");
  });

  it("brak zgody na media społecznościowe → 409 z czytelnym tekstem", async () => {
    m.markVisitPhotoPublished.mockRejectedValue(pubError("NO_SOCIAL_CONSENT"));
    const { status, body } = await parseResponse(await publishedReq(VALID_BODY));
    expect(status).toBe(409);
    expect(body.code).toBe("NO_SOCIAL_CONSENT");
    expect(body.error).toMatch(/zgody/);
  });

  it("500 bez szczegółów", async () => {
    m.markVisitPhotoPublished.mockRejectedValue(new Error("db detail"));
    const { status, body } = await parseResponse(await publishedReq(VALID_BODY));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("db detail");
  });
});

describe("POST /api/visit-photos/[id]/gallery", () => {
  it("201: wpis galerii; salon z sesji, tylko właściciel", async () => {
    const { status, body } = await parseResponse(await galleryReq());
    expect(status).toBe(201);
    expect(body).toEqual({ success: true, data: { id: PHOTO, galleryEntryId: ENTRY } });
    expect(m.addVisitPhotoToGallery).toHaveBeenCalledWith(SALON_A, PHOTO);
    expect(m.requireSalonStaff).toHaveBeenCalledWith({ roles: [] });
  });

  it("400: zły format id, przed sesją", async () => {
    expect((await galleryReq("x")).status).toBe(400);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });

  it.each([401, 403])("bramka sesji %i → bez kopii", async (status) => {
    m.requireSalonStaff.mockResolvedValue(denied(status));
    expect((await galleryReq()).status).toBe(status);
    expect(m.addVisitPhotoToGallery).not.toHaveBeenCalled();
  });

  it("tryb tylko do odczytu → 403 bez kopii", async () => {
    m.requireWritableSalon.mockResolvedValue(NextResponse.json({ success: false }, { status: 403 }));
    expect((await galleryReq()).status).toBe(403);
    expect(m.addVisitPhotoToGallery).not.toHaveBeenCalled();
  });

  it("flaga wyłączona → 404 przed sesją", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
    expect((await galleryReq()).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });

  it.each([
    ["NOT_FOUND", 404],
    ["NO_GALLERY_CONSENT", 409],
    ["ALREADY_IN_GALLERY", 409],
    ["PHOTO_UNAVAILABLE", 409],
    ["PUBLIC_COPY_UNRECOGNIZED", 500],
  ] as const)("błąd kolejki %s → %i z kodem", async (code, expected) => {
    m.addVisitPhotoToGallery.mockRejectedValue(pubError(code));
    const { status, body } = await parseResponse(await galleryReq());
    expect(status).toBe(expected);
    expect(body.code).toBe(code);
  });

  it("500 bez szczegółów", async () => {
    m.addVisitPhotoToGallery.mockRejectedValue(new Error("bucket detail"));
    const { status, body } = await parseResponse(await galleryReq());
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("bucket detail");
  });
});
