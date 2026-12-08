/**
 * `listPublicObjects` (lib/storage): lista obiektów bieżącego sterownika pod prefiksem, tylko do
 * sprzątania kopii zdjęć wizyt bez wpisu galerii (A5). Adres w wyniku ma tę samą postać co
 * z `upload` (do `deleteFile`); prefiks to jeden folder najwyższego poziomu (bez traversal);
 * `truncated` mówi, że pod prefiksem jest więcej obiektów niż limit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  list: vi.fn(),
  getFiles: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({ put: vi.fn(), del: vi.fn(), list: (...a: unknown[]) => m.list(...a) }));
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return { getFiles: (...a: unknown[]) => m.getFiles(...a) };
    }
  },
}));
vi.mock("fs/promises", () => ({
  default: { readdir: (...a: unknown[]) => m.readdir(...a), stat: (...a: unknown[]) => m.stat(...a) },
  readdir: (...a: unknown[]) => m.readdir(...a),
  stat: (...a: unknown[]) => m.stat(...a),
}));

import { listPublicObjects } from "@/lib/storage";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const T = new Date("2026-12-01T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("listPublicObjects — prefiks", () => {
  it.each(["", "zdjecia-wizyt", "../", "zdjecia-wizyt/../", "a/b/", "/zdjecia-wizyt/", "Zdjecia/"])(
    "zły prefiks %j → błąd przed odczytem",
    async (prefix) => {
      vi.stubEnv("STORAGE_DRIVER", "local");
      await expect(listPublicObjects(prefix, 10)).rejects.toThrow("Invalid storage list prefix");
      expect(m.readdir).not.toHaveBeenCalled();
    }
  );
});

describe("listPublicObjects — GCS", () => {
  beforeEach(() => {
    vi.stubEnv("STORAGE_DRIVER", "gcs");
    vi.stubEnv("GCS_BUCKET", "mh-media");
  });

  it("jedna strona z limitem; adres jak z upload; truncated z kolejnej strony", async () => {
    m.getFiles.mockResolvedValue([
      [{ name: `zdjecia-wizyt/${SALON}/a b.jpg`, metadata: { timeCreated: T.toISOString() } }],
      { pageToken: "next" },
    ]);
    const result = await listPublicObjects("zdjecia-wizyt/", 5);
    expect(m.getFiles).toHaveBeenCalledWith({ prefix: "zdjecia-wizyt/", maxResults: 5, autoPaginate: false });
    expect(result).toEqual({
      objects: [
        {
          name: `zdjecia-wizyt/${SALON}/a b.jpg`,
          url: `https://storage.googleapis.com/mh-media/zdjecia-wizyt/${SALON}/a%20b.jpg`,
          createdAt: T,
        },
      ],
      truncated: true,
    });
  });

  it("ostatnia strona → truncated: false", async () => {
    m.getFiles.mockResolvedValue([[], null]);
    await expect(listPublicObjects("zdjecia-wizyt/", 5)).resolves.toEqual({ objects: [], truncated: false });
  });
});

describe("listPublicObjects — Vercel Blob", () => {
  it("prefiks i limit; pathname jako nazwa; hasMore jako truncated", async () => {
    vi.stubEnv("STORAGE_DRIVER", "vercel-blob");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_store123_secret");
    m.list.mockResolvedValue({
      blobs: [{ pathname: `zdjecia-wizyt/${SALON}/x-abc.jpg`, url: "https://store.public.blob.vercel-storage.com/x", uploadedAt: T }],
      hasMore: true,
    });
    await expect(listPublicObjects("zdjecia-wizyt/", 3)).resolves.toEqual({
      objects: [{ name: `zdjecia-wizyt/${SALON}/x-abc.jpg`, url: "https://store.public.blob.vercel-storage.com/x", createdAt: T }],
      truncated: true,
    });
    expect(m.list).toHaveBeenCalledWith({ prefix: "zdjecia-wizyt/", limit: 3 });
  });
});

describe("listPublicObjects — dysk lokalny", () => {
  beforeEach(() => {
    vi.stubEnv("STORAGE_DRIVER", "local");
  });

  it("pliki rekurencyjnie (katalogi pominięte), adres /uploads/…, limit i truncated", async () => {
    m.readdir.mockResolvedValue([SALON, `${SALON}/a.jpg`, `${SALON}/b.jpg`]);
    m.stat.mockImplementation(async (path: string) => ({ isFile: () => path.endsWith(".jpg"), mtime: T }));
    const result = await listPublicObjects("zdjecia-wizyt/", 1);
    expect(m.readdir.mock.calls[0]![0]).toMatch(/public[\\/]uploads[\\/]zdjecia-wizyt/);
    expect(m.readdir.mock.calls[0]![1]).toEqual({ recursive: true });
    expect(result).toEqual({
      objects: [{ name: `zdjecia-wizyt/${SALON}/a.jpg`, url: `/uploads/zdjecia-wizyt/${SALON}/a.jpg`, createdAt: T }],
      truncated: true,
    });
  });

  it("brak katalogu → pusta lista", async () => {
    m.readdir.mockRejectedValue(Object.assign(new Error("nope"), { code: "ENOENT" }));
    await expect(listPublicObjects("zdjecia-wizyt/", 10)).resolves.toEqual({ objects: [], truncated: false });
  });

  it("inny błąd dysku → błąd dalej", async () => {
    m.readdir.mockRejectedValue(Object.assign(new Error("EACCES"), { code: "EACCES" }));
    await expect(listPublicObjects("zdjecia-wizyt/", 10)).rejects.toThrow("EACCES");
  });
});
