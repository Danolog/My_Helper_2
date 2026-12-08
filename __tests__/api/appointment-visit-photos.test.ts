/**
 * /api/appointments/[id]/visit-photos — „Zdjęcie pracy” w panelu wizyty (A4a).
 *
 * - flaga wyłączona → 404 przed sesją (GET i POST), zero wywołań repozytorium;
 * - 400 zły id, brak pliku, brak deklaracji personelu, zły obraz (komunikat o HEIC);
 * - 409 STATEMENTS_OUTDATED: brak albo nieaktualny numer wersji treści oświadczeń (bez zapisu);
 * - 401 bez sesji; 403 tryb tylko do odczytu, salon demo;
 * - 404 wizyta innego salonu / cudza dla pracownika z ograniczonym dostępem;
 * - 409 wizyta niezakończona, wizyta bez karty klientki;
 * - 413 za duży plik (nagłówek i rozmiar części), 429 limit salonu, 503 BUSY;
 * - 201: powiązania z wiersza wizyty (karta, pracownik, usługa), nie z żądania;
 * - 500 bez szczegółów.
 */
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRouteParams } from "./helpers";

const m = vi.hoisted(() => ({
  requireSalonStaff: vi.fn(),
  requireWritableSalon: vi.fn(),
  createVisitPhoto: vi.fn(),
  checkAsync: vi.fn(),
  rawResults: [] as unknown[],
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

/** Łańcuch drizzle: await zwraca kolejny wynik z kolejki `rawResults`. */
function chain(): unknown {
  const proxy: unknown = new Proxy(() => {}, {
    get(_t, prop) {
      if (prop === "then") {
        return (resolve: (v: unknown) => void) => resolve(m.rawResults.shift() ?? []);
      }
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: (...a: unknown[]) => m.requireSalonStaff(...a) }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: (...a: unknown[]) => m.requireWritableSalon(...a) }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: (...a: unknown[]) => m.checkAsync(...a) }) }));
vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (tx: unknown) => Promise<unknown>) => fn({ select: () => chain() }) }),
}));
vi.mock("@/lib/visit-photos/repository", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/visit-photos/repository")>();
  return { VisitPhotoError: actual.VisitPhotoError, createVisitPhoto: (...a: unknown[]) => m.createVisitPhoto(...a) };
});

import { GET, POST } from "@/app/api/appointments/[id]/visit-photos/route";
import { VisitPhotoError } from "@/lib/visit-photos/repository";
import { PHOTO_UPLOAD_STATEMENTS_VERSION } from "@/lib/visit-photos/staff-statements";
import { PROXY_CLIENT_MAX_BODY_BYTES } from "@/lib/visit-photos/upload-limits";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const APPT = "33333333-3333-4333-8333-333333333333";
const CLIENT = "44444444-4444-4444-8444-444444444444";
const EMP = "55555555-5555-4555-8555-555555555555";
const OTHER_EMP = "66666666-6666-4666-8666-666666666666";
const SERVICE = "77777777-7777-4777-8777-777777777777";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00]);

const staff = (role: "owner" | "receptionist" | "employee", employeeId: string | null = null) => ({
  ctx: { salonId: SALON, role, employeeId, userId: `user-${role}` },
});
const denied = (status: number) => ({ error: NextResponse.json({ success: false }, { status }) });
const appointmentRow = (extra: Record<string, unknown> = {}) => ({
  status: "completed",
  employeeId: EMP,
  clientId: CLIENT,
  serviceId: SERVICE,
  ...extra,
});

function uploadForm(
  opts: { file?: Blob | null; basis?: string | null; health?: string | null; version?: string | null } = {}
): FormData {
  const form = new FormData();
  const file = opts.file === undefined ? new File([BYTES], "zdjecie.jpg", { type: "image/jpeg" }) : opts.file;
  if (file) form.append("file", file);
  if (opts.basis !== null) form.append("basisConfirmed", opts.basis ?? "true");
  if (opts.health !== null) form.append("noHealthData", opts.health ?? "true");
  if (opts.version !== null) form.append("statementsVersion", opts.version ?? PHOTO_UPLOAD_STATEMENTS_VERSION);
  return form;
}

const post = (form: FormData = uploadForm(), id = APPT, headers: Record<string, string> = {}) =>
  POST(
    new Request(`http://localhost/api/appointments/${id}/visit-photos`, { method: "POST", body: form, headers }),
    createRouteParams(id)
  );
const get = (id = APPT) => GET(new Request(`http://localhost/api/appointments/${id}/visit-photos`), createRouteParams(id));

beforeEach(() => {
  vi.clearAllMocks();
  m.rawResults.length = 0;
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  m.requireSalonStaff.mockResolvedValue(staff("owner"));
  m.requireWritableSalon.mockResolvedValue(null);
  m.checkAsync.mockResolvedValue({ success: true, remaining: 10, reset: 1000 });
  m.createVisitPhoto.mockResolvedValue({ id: PHOTO, status: "czeka_na_zgode", createdAt: "2026-12-07T10:00:00.000Z" });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/appointments/[id]/visit-photos", () => {
  it("201: zapis z powiązaniami z wiersza wizyty i powodem w śladzie", async () => {
    m.rawResults.push([appointmentRow()]);
    const res = await post();
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ id: PHOTO, status: "czeka_na_zgode", createdAt: "2026-12-07T10:00:00.000Z" });
    const input = m.createVisitPhoto.mock.calls[0]![0];
    expect(input).toMatchObject({
      salonId: SALON,
      actorUserId: "user-owner",
      appointmentId: APPT,
      clientId: CLIENT,
      employeeId: EMP,
      serviceId: SERVICE,
      auditReason: "staff_declarations_confirmed",
      // Numer wersji treści oświadczeń trafia do trwałego śladu zapisu.
      statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION,
    });
    expect(Buffer.isBuffer(input.data)).toBe(true);
    expect(m.checkAsync).toHaveBeenCalledWith(SALON);
  });

  it.each([
    ["brak numeru wersji (panel sprzed zmiany)", null],
    ["nieaktualny numer wersji", "zdjecie.dodanie.v0"],
    ["numer o złym kształcie", "<script>"],
  ])("409 STATEMENTS_OUTDATED: %s → bez zapisu", async (_name, version) => {
    m.rawResults.push([appointmentRow()]);
    const res = await post(uploadForm({ version }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("STATEMENTS_OUTDATED");
    expect(body.error).toMatch(/Odśwież stronę/);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("pracownik przy swojej wizycie → 201", async () => {
    m.requireSalonStaff.mockResolvedValue(staff("employee", EMP));
    m.rawResults.push([appointmentRow()]);
    expect((await post()).status).toBe(201);
  });

  it("flaga wyłączona → 404 przed sesją", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
    expect((await post()).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("zły id → 400", async () => {
    expect((await post(uploadForm(), "nie-uuid")).status).toBe(400);
  });

  it("bez sesji → 401", async () => {
    m.requireSalonStaff.mockResolvedValue(denied(401));
    expect((await post()).status).toBe(401);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("salon w trybie tylko do odczytu → 403, bez zapisu", async () => {
    m.requireWritableSalon.mockResolvedValue(NextResponse.json({ success: false }, { status: 403 }));
    expect((await post()).status).toBe(403);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it.each([
    ["bez pliku", uploadForm({ file: null }), "FILE_REQUIRED"],
    ["pusty plik", uploadForm({ file: new File([], "a.jpg") }), "FILE_REQUIRED"],
    ["bez oświadczenia o podstawie", uploadForm({ basis: null }), "DECLARATIONS_REQUIRED"],
    ["bez oświadczenia o zdrowiu", uploadForm({ health: "false" }), "DECLARATIONS_REQUIRED"],
  ])("%s → 400 %s, bez zapisu", async (_name, form, code) => {
    m.rawResults.push([appointmentRow()]);
    const res = await post(form);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe(code);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("nagłówek Content-Length ponad limit → 413 przed odczytem treści", async () => {
    // Request z undici pomija nagłówek content-length przy konstrukcji, więc żądanie jest atrapą.
    const getReader = vi.fn();
    const request = {
      headers: new Headers({ "content-length": String(20 * 1024 * 1024) }),
      body: { getReader },
    } as unknown as Request;
    const res = await POST(request, createRouteParams(APPT));
    expect(res.status).toBe(413);
    expect(getReader).not.toHaveBeenCalled();
    expect(m.checkAsync).not.toHaveBeenCalled();
  });

  it("ciało strumieniowe ponad limit bez Content-Length → 413, strumień anulowany", async () => {
    const CHUNK = 1024 * 1024;
    let sent = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Do 32 MB w kawałkach po 1 MB; bez nagłówka długości (jak chunked).
        if (sent >= 32 * CHUNK) return controller.close();
        sent += CHUNK;
        controller.enqueue(new Uint8Array(CHUNK));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request(`http://localhost/api/appointments/${APPT}/visit-photos`, {
      method: "POST",
      body: stream,
      headers: { "content-type": "multipart/form-data; boundary=x" },
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(request.headers.get("content-length")).toBeNull();
    const res = await POST(request, createRouteParams(APPT));
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    // Odczyt kończy się tuż za limitem (strumień może podać 1–2 kawałki z wyprzedzeniem).
    expect(sent).toBeLessThan(14 * CHUNK);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("nienumeryczny Content-Length nie omija limitu (liczy strumień)", async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 128 * 1024);
    const request = {
      headers: new Headers({ "content-length": "abc", "content-type": "multipart/form-data; boundary=x" }),
      body: new Response(big).body,
    } as unknown as Request;
    expect((await POST(request, createRouteParams(APPT))).status).toBe(413);
  });

  it("ciało ucięte przez proxy Next na jego limicie (bez Content-Length) → 413, nie 400 (W1)", async () => {
    const request = {
      headers: new Headers({ "content-type": "multipart/form-data; boundary=x" }),
      body: new Response(new Uint8Array(PROXY_CLIENT_MAX_BODY_BYTES)).body,
    } as unknown as Request;
    const res = await POST(request, createRouteParams(APPT));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe("FILE_TOO_LARGE");
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("uszkodzony multipart → 400", async () => {
    const request = new Request(`http://localhost/api/appointments/${APPT}/visit-photos`, {
      method: "POST",
      body: "nie multipart",
      headers: { "content-type": "multipart/form-data; boundary=x" },
    });
    const res = await POST(request, createRouteParams(APPT));
    // Parser undici bywa pobłażliwy: zła treść kończy się VALIDATION_FAILED albo FILE_REQUIRED.
    expect(res.status).toBe(400);
    expect(["VALIDATION_FAILED", "FILE_REQUIRED"]).toContain((await res.json()).code);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("część pliku ponad 10 MB → 413", async () => {
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "duze.jpg", { type: "image/jpeg" });
    const res = await post(uploadForm({ file: big }));
    expect(res.status).toBe(413);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("limit salonu → 429 z Retry-After", async () => {
    m.checkAsync.mockResolvedValue({ success: false, remaining: 0, reset: 120_000 });
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
  });

  it("wizyta innego salonu → 404", async () => {
    m.rawResults.push([]);
    expect((await post()).status).toBe(404);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it("cudza wizyta dla pracownika → 404", async () => {
    m.requireSalonStaff.mockResolvedValue(staff("employee", OTHER_EMP));
    m.rawResults.push([appointmentRow()]);
    expect((await post()).status).toBe(404);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it.each([
    ["wizyta niezakończona", { status: "confirmed" }, "APPOINTMENT_NOT_COMPLETED"],
    ["wizyta bez karty klientki", { clientId: null }, "NO_CLIENT"],
  ])("%s → 409 %s", async (_name, extra, code) => {
    m.rawResults.push([appointmentRow(extra)]);
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(code);
    expect(m.createVisitPhoto).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID_IMAGE", 400],
    ["IMAGE_TOO_LARGE", 413],
    ["DEMO_SALON", 403],
    ["FOREIGN_REFERENCE", 404],
    ["DISABLED", 404],
    ["BUSY", 503],
  ] as const)("błąd repozytorium %s → %i", async (code, status) => {
    m.rawResults.push([appointmentRow()]);
    m.createVisitPhoto.mockRejectedValue(new VisitPhotoError(code));
    const res = await post();
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
  });

  it("INVALID_IMAGE mówi o formatach i o HEIC", async () => {
    m.rawResults.push([appointmentRow()]);
    m.createVisitPhoto.mockRejectedValue(new VisitPhotoError("INVALID_IMAGE"));
    const body = await (await post()).json();
    expect(body.error).toContain("JPEG");
    expect(body.error).toContain("HEIC");
  });

  it("IMAGE_TOO_LARGE mówi o rozdzielczości i podpowiada JPEG", async () => {
    m.rawResults.push([appointmentRow()]);
    m.createVisitPhoto.mockRejectedValue(new VisitPhotoError("IMAGE_TOO_LARGE"));
    const body = await (await post()).json();
    expect(body.error).toContain("40 Mpx");
    expect(body.error).toContain("JPEG");
  });

  it("BUSY → Retry-After", async () => {
    m.rawResults.push([appointmentRow()]);
    m.createVisitPhoto.mockRejectedValue(new VisitPhotoError("BUSY"));
    expect((await post()).headers.get("Retry-After")).toBe("5");
  });

  it("nieoczekiwany błąd → 500 bez szczegółów", async () => {
    m.rawResults.push([appointmentRow()]);
    m.createVisitPhoto.mockRejectedValue(new Error("gcs secret detail"));
    const res = await post();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("gcs secret detail");
  });
});

describe("GET /api/appointments/[id]/visit-photos", () => {
  const photos = [{ id: PHOTO, status: "czeka_na_zgode", createdAt: "2026-12-07T10:00:00.000Z" }];

  it("200: lista zdjęć wizyty bez bajtów, no-store", async () => {
    m.rawResults.push([appointmentRow()], photos);
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).data.photos).toEqual(photos);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("flaga wyłączona → 404 przed sesją", async () => {
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
    expect((await get()).status).toBe(404);
    expect(m.requireSalonStaff).not.toHaveBeenCalled();
  });

  it("zły id → 400; bez sesji → 401", async () => {
    expect((await get("x")).status).toBe(400);
    m.requireSalonStaff.mockResolvedValue(denied(401));
    expect((await get()).status).toBe(401);
  });

  it("konto bez uprawnień do salonu → 403 z bramki", async () => {
    m.requireSalonStaff.mockResolvedValue(denied(403));
    expect((await get()).status).toBe(403);
  });

  it("wizyta innego salonu albo cudza dla pracownika → 404", async () => {
    m.rawResults.push([]);
    expect((await get()).status).toBe(404);
    m.requireSalonStaff.mockResolvedValue(staff("employee", OTHER_EMP));
    m.rawResults.push([appointmentRow()]);
    expect((await get()).status).toBe(404);
  });

  it("błąd bazy → 500", async () => {
    m.requireSalonStaff.mockRejectedValue(new Error("db down"));
    expect((await get()).status).toBe(500);
  });
});
