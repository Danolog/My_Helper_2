// @vitest-environment node
/**
 * `cleanupOrphanedVisitPhotoCopies` (system/visit-photos-retention.ts, autopilot A5) bez bazy:
 * prawdziwy budowniczy drizzle `pg-proxy` zapisuje SQL, lista obiektów i usuwanie to atrapy.
 * - kasuje tylko obiekty `zdjecia-wizyt/<salonId>/<uuid>.<ext>` starsze niż godzina, których
 *   nazwy nie wskazuje żaden wpis galerii (porównanie po nazwie, niezależnie od hosta);
 * - obiekty o innej nazwie, młodsze niż godzina albo wskazane przez wpis zostają;
 * - zapytanie o wpisy tylko dla salonów z nazw kandydatów; bez kandydatów — bez zapytania;
 * - `complete: false`, gdy lista ucięta limitem; log tylko z licznikiem i stałym kodem;
 * - błąd usuwania obiektu → błąd przebiegu (cron zwraca 500).
 */
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, logger, storage } = vi.hoisted(() => ({
  state: {
    captured: [] as Array<{ sql: string; params: unknown[] }>,
    galleryRows: [] as Array<[string | null, string | null]>,
  },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  storage: { listPublicObjects: vi.fn(), deleteFile: vi.fn() },
}));

vi.mock("@/lib/logger", () => ({ logger }));
vi.mock("@/lib/storage-private", () => ({ deletePrivate: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  listPublicObjects: (...a: unknown[]) => storage.listPublicObjects(...a),
  deleteFile: (...a: unknown[]) => storage.deleteFile(...a),
}));
vi.mock("@/lib/server/system/db-system", () => {
  const db = drizzle(async (query: string, params: unknown[]) => {
    state.captured.push({ sql: query, params });
    if (query.includes('from "gallery_photos"')) return { rows: state.galleryRows };
    return { rows: [] };
  });
  return { dbSystem: Object.assign(db, { transaction: (fn: (tx: unknown) => unknown) => fn(db) }) };
});

import { cleanupOrphanedVisitPhotoCopies } from "@/lib/server/system/visit-photos-retention";

const SALON_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SALON_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = new Date("2026-12-08T12:00:00Z");
const OLD = new Date("2026-12-08T10:30:00Z");
const FRESH = new Date("2026-12-08T11:30:00Z");
const BASE = "https://storage.googleapis.com/mh-media";

const name = (salon: string, file: string) => `zdjecia-wizyt/${salon}/${file}`;
const object = (n: string, createdAt = OLD) => ({ name: n, url: `${BASE}/${n}`, createdAt });
const F1 = "11111111-1111-4111-8111-111111111111.jpg";
const F2 = "22222222-2222-4222-8222-222222222222.webp";
const F3 = "33333333-3333-4333-8333-333333333333-AbC123xyz.png";

beforeEach(() => {
  vi.clearAllMocks();
  state.captured = [];
  state.galleryRows = [];
  storage.deleteFile.mockResolvedValue(undefined);
});

describe("cleanupOrphanedVisitPhotoCopies", () => {
  it("usuwa stare kopie bez wpisu; wpis (także z innym hostem) chroni kopię; młodsze niż godzina zostają", async () => {
    storage.listPublicObjects.mockResolvedValue({
      objects: [
        object(name(SALON_A, F1)),
        object(name(SALON_A, F2)),
        object(name(SALON_B, F3)),
        object(name(SALON_B, F1), FRESH),
      ],
      truncated: false,
    });
    state.galleryRows = [[null, `https://inny-host.example/${name(SALON_A, F2)}`]];

    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).resolves.toEqual({ deleted: 2, complete: true });

    expect(storage.listPublicObjects).toHaveBeenCalledWith("zdjecia-wizyt/", 1000);
    expect(storage.deleteFile.mock.calls.map(([url]) => url)).toEqual([
      `${BASE}/${name(SALON_A, F1)}`,
      `${BASE}/${name(SALON_B, F3)}`,
    ]);
    const query = state.captured.find((q) => q.sql.includes('from "gallery_photos"'))!;
    expect(query.params).toEqual(expect.arrayContaining([SALON_A, SALON_B]));
    expect(logger.warn).toHaveBeenCalledWith("[VisitPhotos] orphaned public copies removed", {
      code: "public_copy_orphaned",
      deleted: 2,
    });
  });

  it.each([
    ["inny folder salonu (nie uuid)", "zdjecia-wizyt/nie-uuid/11111111-1111-4111-8111-111111111111.jpg"],
    ["podfolder", `zdjecia-wizyt/${SALON_A}/sub/${F1}`],
    ["inne rozszerzenie", `zdjecia-wizyt/${SALON_A}/11111111-1111-4111-8111-111111111111.svg`],
    ["nazwa nie-uuid", `zdjecia-wizyt/${SALON_A}/logo.jpg`],
    ["traversal", `zdjecia-wizyt/${SALON_A}/../${F1}`],
  ])("obiekt o innej nazwie (%s) zostaje, bez zapytania do bazy", async (_label, n) => {
    storage.listPublicObjects.mockResolvedValue({ objects: [object(n)], truncated: false });
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).resolves.toEqual({ deleted: 0, complete: true });
    expect(storage.deleteFile).not.toHaveBeenCalled();
    expect(state.captured).toHaveLength(0);
  });

  it("pusta lista → nic, bez zapytania i bez logu", async () => {
    storage.listPublicObjects.mockResolvedValue({ objects: [], truncated: false });
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).resolves.toEqual({ deleted: 0, complete: true });
    expect(state.captured).toHaveLength(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("lista ucięta limitem → complete: false", async () => {
    storage.listPublicObjects.mockResolvedValue({ objects: [object(name(SALON_A, F1))], truncated: true });
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).resolves.toEqual({ deleted: 1, complete: false });
  });

  it("wszystkie kopie wskazane przez wpisy (także beforePhotoUrl) → nic nie znika", async () => {
    storage.listPublicObjects.mockResolvedValue({
      objects: [object(name(SALON_A, F1)), object(name(SALON_A, F2))],
      truncated: false,
    });
    state.galleryRows = [
      [`${BASE}/${name(SALON_A, F1)}`, null],
      [null, `/uploads/${name(SALON_A, F2)}`],
    ];
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).resolves.toEqual({ deleted: 0, complete: true });
    expect(storage.deleteFile).not.toHaveBeenCalled();
  });

  it("granica wieku: obiekt dokładnie godzinę stary zostaje", async () => {
    storage.listPublicObjects.mockResolvedValue({
      objects: [object(name(SALON_A, F1), new Date(NOW.getTime() - 60 * 60_000))],
      truncated: false,
    });
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).resolves.toEqual({ deleted: 0, complete: true });
  });

  it("błąd usuwania obiektu → błąd przebiegu", async () => {
    storage.listPublicObjects.mockResolvedValue({ objects: [object(name(SALON_A, F1))], truncated: false });
    storage.deleteFile.mockRejectedValue(new Error("gcs down"));
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).rejects.toThrow("gcs down");
  });

  it("błąd listy → błąd przebiegu, bez zapytania", async () => {
    storage.listPublicObjects.mockRejectedValue(new Error("list down"));
    await expect(cleanupOrphanedVisitPhotoCopies(NOW)).rejects.toThrow("list down");
    expect(state.captured).toHaveLength(0);
  });
});
