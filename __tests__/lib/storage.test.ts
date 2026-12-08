import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock @vercel/blob
const mockPut = vi.fn();
const mockDel = vi.fn();
vi.mock("@vercel/blob", () => ({
  put: (...args: unknown[]) => mockPut(...args),
  del: (...args: unknown[]) => mockDel(...args),
}));

// Mock @google-cloud/storage (bez prawdziwego zasobnika — weryfikacja na żywo w kroku D)
const mockGcsSave = vi.fn();
const mockGcsDelete = vi.fn();
const mockGcsDownload = vi.fn();
const mockGcsFile = vi.fn((_path: string) => ({
  save: (...args: unknown[]) => mockGcsSave(...args),
  delete: (...args: unknown[]) => mockGcsDelete(...args),
  download: (...args: unknown[]) => mockGcsDownload(...args),
}));
const mockGcsBucket = vi.fn((_name: string) => ({ file: mockGcsFile }));
const mockGcsCtor = vi.fn();
vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    constructor(...args: unknown[]) {
      mockGcsCtor(...args);
    }
    bucket(name: string) {
      return mockGcsBucket(name);
    }
  },
}));

// Mock fs and fs/promises
const mockExistsSync = vi.fn();
const mockWriteFile = vi.fn();
const mockMkdir = vi.fn();
const mockUnlink = vi.fn();
const mockReadFile = vi.fn();
vi.mock("fs", () => ({
  default: { existsSync: (...args: unknown[]) => mockExistsSync(...args) },
  existsSync: (...args: unknown[]) => mockExistsSync(...args),
}));
vi.mock("fs/promises", () => ({
  default: {
    writeFile: (...args: unknown[]) => mockWriteFile(...args),
    mkdir: (...args: unknown[]) => mockMkdir(...args),
    unlink: (...args: unknown[]) => mockUnlink(...args),
    readFile: (...args: unknown[]) => mockReadFile(...args),
  },
  writeFile: (...args: unknown[]) => mockWriteFile(...args),
  mkdir: (...args: unknown[]) => mockMkdir(...args),
  unlink: (...args: unknown[]) => mockUnlink(...args),
  readFile: (...args: unknown[]) => mockReadFile(...args),
}));

import {
  sanitizeFilename,
  validateFile,
  upload,
  deleteFile,
  resolveStorageDriver,
} from "@/lib/storage";
import {
  resolvePrivateStorage,
  newPrivateObjectName,
  uploadPrivate,
  readPrivate,
  deletePrivate,
  PRIVATE_MAX_BYTES,
} from "@/lib/storage-private";

describe("sanitizeFilename", () => {
  it("should return a normal filename unchanged", () => {
    expect(sanitizeFilename("photo.jpg")).toBe("photo.jpg");
  });

  it("should remove path traversal components", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("foo/bar/baz.txt")).toBe("baz.txt");
    expect(sanitizeFilename("foo\\bar\\baz.txt")).toBe("baz.txt");
  });

  it("should remove dangerous characters", () => {
    const result = sanitizeFilename('file<>:"|?*.jpg');
    expect(result).not.toContain("<");
    expect(result).not.toContain(">");
    expect(result).not.toContain(":");
    expect(result).not.toContain('"');
    expect(result).not.toContain("|");
    expect(result).not.toContain("?");
    expect(result).not.toContain("*");
  });

  it("should collapse multiple dots", () => {
    expect(sanitizeFilename("file...jpg")).toBe("file.jpg");
  });

  it("should remove leading dots", () => {
    expect(sanitizeFilename(".hidden")).toBe("hidden");
    expect(sanitizeFilename("...secret")).toBe("secret");
  });

  it("should throw for empty filename after sanitization", () => {
    expect(() => sanitizeFilename("")).toThrow("Invalid filename");
    expect(() => sanitizeFilename("...")).toThrow("Invalid filename");
  });

  it("should throw for filename that becomes empty after sanitization", () => {
    expect(() => sanitizeFilename("<>:")).toThrow("Invalid filename");
  });

  it("should truncate filenames longer than 255 characters", () => {
    const longName = "a".repeat(300) + ".jpg";
    const result = sanitizeFilename(longName);
    expect(result.length).toBeLessThanOrEqual(255);
    expect(result.endsWith(".jpg")).toBe(true);
  });

  it("should handle filenames with spaces", () => {
    expect(sanitizeFilename("my photo.jpg")).toBe("my photo.jpg");
  });

  it("should handle filenames with only extension after sanitization", () => {
    expect(sanitizeFilename(".jpg")).toBe("jpg");
  });

  it("should remove null bytes and control characters", () => {
    const result = sanitizeFilename("file\x00name.txt");
    expect(result).not.toContain("\x00");
  });
});

describe("validateFile", () => {
  it("should return valid for an allowed file type within size limit", () => {
    const buffer = Buffer.alloc(1024); // 1KB
    const result = validateFile(buffer, "photo.jpg");
    expect(result).toEqual({ valid: true });
  });

  it("should return valid for all allowed extensions", () => {
    const buffer = Buffer.alloc(100);
    const extensions = [
      ".jpg",
      ".jpeg",
      ".png",
      ".gif",
      ".webp",
      ".svg",
      ".pdf",
      ".txt",
      ".csv",
      ".json",
    ];
    for (const ext of extensions) {
      const result = validateFile(buffer, `file${ext}`);
      expect(result).toEqual({ valid: true });
    }
  });

  it("should reject files that exceed the default 5MB limit", () => {
    const buffer = Buffer.alloc(6 * 1024 * 1024); // 6MB
    const result = validateFile(buffer, "large.jpg");
    expect(result).toEqual({
      valid: false,
      error: expect.stringContaining("5MB"),
    });
  });

  it("should reject files that exceed a custom size limit", () => {
    const buffer = Buffer.alloc(2 * 1024 * 1024); // 2MB
    const result = validateFile(buffer, "file.jpg", {
      maxSize: 1 * 1024 * 1024, // 1MB
    });
    expect(result).toEqual({
      valid: false,
      error: expect.stringContaining("1MB"),
    });
  });

  it("should reject disallowed file extensions", () => {
    const buffer = Buffer.alloc(100);
    const result = validateFile(buffer, "script.exe");
    expect(result).toEqual({
      valid: false,
      error: expect.stringContaining("not allowed"),
    });
  });

  it("should reject .js files", () => {
    const buffer = Buffer.alloc(100);
    const result = validateFile(buffer, "malicious.js");
    expect(result).toEqual({
      valid: false,
      error: expect.stringContaining("not allowed"),
    });
  });

  it("should reject .html files", () => {
    const buffer = Buffer.alloc(100);
    const result = validateFile(buffer, "page.html");
    expect(result).toEqual({
      valid: false,
      error: expect.stringContaining("not allowed"),
    });
  });

  it("should handle uppercase extensions", () => {
    const buffer = Buffer.alloc(100);
    const result = validateFile(buffer, "PHOTO.JPG");
    expect(result).toEqual({ valid: true });
  });

  it("should accept a file exactly at the size limit", () => {
    const buffer = Buffer.alloc(5 * 1024 * 1024); // Exactly 5MB
    const result = validateFile(buffer, "photo.jpg");
    expect(result).toEqual({ valid: true });
  });

  it("should reject a file 1 byte over the limit", () => {
    const buffer = Buffer.alloc(5 * 1024 * 1024 + 1);
    const result = validateFile(buffer, "photo.jpg");
    expect(result).toEqual({
      valid: false,
      error: expect.stringContaining("5MB"),
    });
  });
});

describe("upload", () => {
  let originalBlobToken: string | undefined;

  beforeEach(() => {
    originalBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
    mockPut.mockReset();
    mockDel.mockReset();
    mockExistsSync.mockReset();
    mockWriteFile.mockReset();
    mockMkdir.mockReset();
    mockUnlink.mockReset();
  });

  afterEach(() => {
    // Restore original env value
    if (originalBlobToken !== undefined) {
      process.env.BLOB_READ_WRITE_TOKEN = originalBlobToken;
    } else {
      delete process.env.BLOB_READ_WRITE_TOKEN;
    }
  });

  it("should upload to Vercel Blob when BLOB_READ_WRITE_TOKEN is set", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token";
    mockPut.mockResolvedValue({
      url: "https://blob.vercel.io/test.jpg",
      pathname: "test.jpg",
    });

    const buffer = Buffer.alloc(1024);
    const result = await upload(buffer, "test.jpg");

    expect(mockPut).toHaveBeenCalledWith("test.jpg", buffer, {
      access: "public",
    });
    expect(result).toEqual({
      url: "https://blob.vercel.io/test.jpg",
      pathname: "test.jpg",
    });
  });

  it("should prepend folder to pathname when uploading to Vercel Blob", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token";
    mockPut.mockResolvedValue({
      url: "https://blob.vercel.io/avatars/photo.jpg",
      pathname: "avatars/photo.jpg",
    });

    const buffer = Buffer.alloc(1024);
    const result = await upload(buffer, "photo.jpg", "avatars");

    expect(mockPut).toHaveBeenCalledWith("avatars/photo.jpg", buffer, {
      access: "public",
    });
    expect(result).toEqual({
      url: "https://blob.vercel.io/avatars/photo.jpg",
      pathname: "avatars/photo.jpg",
    });
  });

  it("cacheMaxAgeSeconds: Vercel Blob dostaje co najmniej 60 s (minimum dostawcy)", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token";
    mockPut.mockResolvedValue({ url: "https://blob.vercel.io/a.jpg", pathname: "a.jpg" });
    const buffer = Buffer.alloc(10);
    await upload(buffer, "a.jpg", undefined, { cacheMaxAgeSeconds: 30 });
    expect(mockPut).toHaveBeenLastCalledWith("a.jpg", buffer, { access: "public", cacheControlMaxAge: 60 });
    await upload(buffer, "a.jpg", undefined, { cacheMaxAgeSeconds: 120 });
    expect(mockPut).toHaveBeenLastCalledWith("a.jpg", buffer, { access: "public", cacheControlMaxAge: 120 });
  });

  it("should upload to local filesystem when BLOB_READ_WRITE_TOKEN is not set", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    mockExistsSync.mockReturnValue(true);
    mockWriteFile.mockResolvedValue(undefined);

    const buffer = Buffer.alloc(1024);
    const result = await upload(buffer, "photo.jpg");

    expect(mockWriteFile).toHaveBeenCalled();
    expect(result.url).toBe("/uploads/photo.jpg");
    expect(result.pathname).toBe("photo.jpg");
  });

  it("should create directory when it does not exist on local filesystem", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    mockExistsSync.mockReturnValue(false);
    mockMkdir.mockResolvedValue(undefined);
    mockWriteFile.mockResolvedValue(undefined);

    const buffer = Buffer.alloc(1024);
    await upload(buffer, "photo.jpg");

    expect(mockMkdir).toHaveBeenCalledWith(
      expect.stringContaining("uploads"),
      { recursive: true }
    );
  });

  it("should include folder in local filesystem URL", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    mockExistsSync.mockReturnValue(true);
    mockWriteFile.mockResolvedValue(undefined);

    const buffer = Buffer.alloc(1024);
    const result = await upload(buffer, "photo.jpg", "gallery");

    expect(result.url).toBe("/uploads/gallery/photo.jpg");
    expect(result.pathname).toBe("gallery/photo.jpg");
  });

  it("should throw an error when file validation fails", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;

    // Buffer exceeding the default 5MB limit
    const buffer = Buffer.alloc(6 * 1024 * 1024);

    await expect(upload(buffer, "large.jpg")).rejects.toThrow(
      /File too large/
    );
  });

  it("should sanitize filenames with path traversal attempts", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    mockExistsSync.mockReturnValue(true);
    mockWriteFile.mockResolvedValue(undefined);

    const buffer = Buffer.alloc(1024);
    const result = await upload(buffer, "../../etc/photo.jpg");

    // The path traversal should be stripped, leaving only "photo.jpg"
    expect(result.url).toBe("/uploads/photo.jpg");
    expect(result.pathname).toBe("photo.jpg");
  });
});

describe("deleteFile", () => {
  let originalBlobToken: string | undefined;

  beforeEach(() => {
    originalBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
    mockPut.mockReset();
    mockDel.mockReset();
    mockExistsSync.mockReset();
    mockWriteFile.mockReset();
    mockMkdir.mockReset();
    mockUnlink.mockReset();
  });

  afterEach(() => {
    if (originalBlobToken !== undefined) {
      process.env.BLOB_READ_WRITE_TOKEN = originalBlobToken;
    } else {
      delete process.env.BLOB_READ_WRITE_TOKEN;
    }
  });

  it("should delete from Vercel Blob when BLOB_READ_WRITE_TOKEN is set", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token";
    mockDel.mockResolvedValue(undefined);

    await deleteFile("https://blob.vercel.io/test.jpg");

    expect(mockDel).toHaveBeenCalledWith("https://blob.vercel.io/test.jpg");
  });

  it("should delete local file when it exists", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    mockExistsSync.mockReturnValue(true);
    mockUnlink.mockResolvedValue(undefined);

    await deleteFile("/uploads/avatars/avatar.png");

    expect(mockUnlink).toHaveBeenCalledWith(
      expect.stringContaining("avatars/avatar.png")
    );
  });

  it("should not attempt to delete local file when it does not exist", async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    mockExistsSync.mockReturnValue(false);

    await deleteFile("/uploads/missing.jpg");

    expect(mockUnlink).not.toHaveBeenCalled();
  });
});

describe("resolveStorageDriver (G-C2 / G-C3)", () => {
  it("bez STORAGE_DRIVER i z BLOB_READ_WRITE_TOKEN wybiera vercel-blob (G-C3: Vercel bez zmian)", () => {
    expect(resolveStorageDriver({ BLOB_READ_WRITE_TOKEN: "t", NODE_ENV: "production" })).toBe("vercel-blob");
  });

  it("bez STORAGE_DRIVER i bez tokenu poza produkcją wybiera local", () => {
    expect(resolveStorageDriver({ NODE_ENV: "development" })).toBe("local");
    expect(resolveStorageDriver({ NODE_ENV: "test" })).toBe("local");
  });

  it("pusta i biała wartość STORAGE_DRIVER = brak zmiennej", () => {
    expect(resolveStorageDriver({ STORAGE_DRIVER: "", BLOB_READ_WRITE_TOKEN: "t" })).toBe("vercel-blob");
    expect(resolveStorageDriver({ STORAGE_DRIVER: "  ", NODE_ENV: "test" })).toBe("local");
  });

  it("jawny wybór wygrywa z tokenem Blob", () => {
    expect(resolveStorageDriver({ STORAGE_DRIVER: "gcs", BLOB_READ_WRITE_TOKEN: "t" })).toBe("gcs");
    expect(resolveStorageDriver({ STORAGE_DRIVER: "vercel-blob" })).toBe("vercel-blob");
  });

  it("local przy NODE_ENV=production rzuca — jawnie i domyślnie (fail-closed)", () => {
    expect(() => resolveStorageDriver({ STORAGE_DRIVER: "local", NODE_ENV: "production" })).toThrow(
      /disabled in production/,
    );
    expect(() => resolveStorageDriver({ NODE_ENV: "production" })).toThrow(/disabled in production/);
  });

  it("literówka w STORAGE_DRIVER rzuca, zamiast cicho wybrać inny sterownik", () => {
    expect(() => resolveStorageDriver({ STORAGE_DRIVER: "gsc" })).toThrow(/Unknown STORAGE_DRIVER "gsc"/);
    expect(() => resolveStorageDriver({ STORAGE_DRIVER: "GCS" })).toThrow(/Unknown STORAGE_DRIVER/);
  });
});

describe("upload / deleteFile — sterownik gcs (mock SDK)", () => {
  beforeEach(() => {
    mockGcsSave.mockReset().mockResolvedValue(undefined);
    mockGcsDelete.mockReset().mockResolvedValue(undefined);
    mockGcsFile.mockClear();
    mockGcsBucket.mockClear();
    mockGcsCtor.mockClear();
    mockPut.mockReset();
    mockWriteFile.mockReset();
    vi.stubEnv("STORAGE_DRIVER", "gcs");
    vi.stubEnv("GCS_BUCKET", "mh-media");
    vi.stubEnv("GCS_PUBLIC_BASE_URL", "");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("wgrywa przez klienta GCS (ADC — konstruktor bez argumentów) i zwraca adres storage.googleapis.com/<zasobnik>/…", async () => {
    const buffer = Buffer.alloc(1024);
    const result = await upload(buffer, "photo.jpg", "gallery");

    expect(mockGcsCtor).toHaveBeenCalledWith();
    expect(mockGcsBucket).toHaveBeenCalledWith("mh-media");
    expect(mockGcsFile).toHaveBeenCalledWith("gallery/photo.jpg");
    expect(mockGcsSave).toHaveBeenCalledWith(buffer, { resumable: false, contentType: "image/jpeg" });
    expect(result).toEqual({
      url: "https://storage.googleapis.com/mh-media/gallery/photo.jpg",
      pathname: "gallery/photo.jpg",
    });
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
  });

  it("cacheMaxAgeSeconds: plik publiczny z krótką pamięcią podręczną (bez tego GCS daje max-age=3600)", async () => {
    const buffer = Buffer.alloc(10);
    await upload(buffer, "copy.webp", "zdjecia-wizyt/s1", { cacheMaxAgeSeconds: 30 });
    expect(mockGcsSave).toHaveBeenCalledWith(buffer, {
      resumable: false,
      contentType: "image/webp",
      metadata: { cacheControl: "public, max-age=30" },
    });
  });

  it("działa także przy NODE_ENV=production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const result = await upload(Buffer.alloc(10), "a.png");
    expect(result.url).toBe("https://storage.googleapis.com/mh-media/a.png");
  });

  it("brak GCS_BUCKET rzuca przed jakimkolwiek wywołaniem SDK", async () => {
    vi.stubEnv("GCS_BUCKET", "");
    await expect(upload(Buffer.alloc(10), "photo.jpg")).rejects.toThrow(/requires GCS_BUCKET/);
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("koduje spacje i polskie znaki w adresie, ale nie w nazwie obiektu", async () => {
    const result = await upload(Buffer.alloc(10), "zdjęcie ślubne.jpg", "gallery");
    expect(mockGcsFile).toHaveBeenCalledWith("gallery/zdjęcie ślubne.jpg");
    expect(result.url).toBe(
      "https://storage.googleapis.com/mh-media/gallery/zdj%C4%99cie%20%C5%9Blubne.jpg",
    );
    expect(result.pathname).toBe("gallery/zdjęcie ślubne.jpg");
  });

  it("GCS_PUBLIC_BASE_URL z ukośnikiem końcowym nie daje podwójnego ukośnika", async () => {
    vi.stubEnv("GCS_PUBLIC_BASE_URL", "https://media.example.pl/mh-media/");
    const result = await upload(Buffer.alloc(10), "a.webp", "gallery");
    expect(result.url).toBe("https://media.example.pl/mh-media/gallery/a.webp");
  });

  it("GCS_PUBLIC_BASE_URL bez segmentu zasobnika rzuca przed SDK (C2b — lib/gcs-config)", async () => {
    vi.stubEnv("GCS_PUBLIC_BASE_URL", "https://media.example.pl/");
    await expect(upload(Buffer.alloc(10), "a.webp", "gallery")).rejects.toThrow(/GCS_PUBLIC_BASE_URL/);
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("niepoprawna nazwa GCS_BUCKET rzuca przed SDK", async () => {
    vi.stubEnv("GCS_BUCKET", "../other");
    await expect(upload(Buffer.alloc(10), "a.webp")).rejects.toThrow(/GCS_BUCKET/);
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("nieznane rozszerzenie nie przejdzie walidacji (contentType z mapy, nie z wejścia)", async () => {
    await expect(upload(Buffer.alloc(10), "x.exe")).rejects.toThrow(/not allowed/);
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("błąd SDK przechodzi do wywołującego (trasa zwraca kontrolowane 500)", async () => {
    mockGcsSave.mockRejectedValue(new Error("403 forbidden"));
    await expect(upload(Buffer.alloc(10), "a.jpg")).rejects.toThrow("403 forbidden");
  });

  it("deleteFile kasuje obiekt z naszego zasobnika (dekodując ścieżkę)", async () => {
    await deleteFile("https://storage.googleapis.com/mh-media/gallery/zdj%C4%99cie%20a.jpg");
    expect(mockGcsFile).toHaveBeenCalledWith("gallery/zdjęcie a.jpg");
    expect(mockGcsDelete).toHaveBeenCalledWith({ ignoreNotFound: true });
  });

  it("deleteFile odmawia adresu spoza zasobnika (w tym cudzego zasobnika o wspólnym prefiksie)", async () => {
    await expect(deleteFile("https://storage.googleapis.com/mh-media-other/a.jpg")).rejects.toThrow(
      /outside the configured GCS bucket/,
    );
    await expect(deleteFile("/uploads/a.jpg")).rejects.toThrow(/outside/);
    expect(mockGcsDelete).not.toHaveBeenCalled();
  });
});

describe("upload — local przy NODE_ENV=production (G-C2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rzuca zamiast zapisać na ulotny dysk", async () => {
    mockWriteFile.mockReset();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    vi.stubEnv("STORAGE_DRIVER", "");
    await expect(upload(Buffer.alloc(10), "a.jpg")).rejects.toThrow(/disabled in production/);
    expect(mockWriteFile).not.toHaveBeenCalled();
  });
});

// ── Prywatny magazyn zdjęć wizyt (A1) ──────────────────────────────────────

const SALON = "11111111-2222-4333-8444-555555555555";
const OTHER_SALON = "99999999-2222-4333-8444-555555555555";
const OBJ = `${SALON}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(4)]);

describe("resolvePrivateStorage — fail-closed dla każdego sterownika", () => {
  it("gcs z GCS_VISIT_PHOTOS_BUCKET → zasobnik prywatny (także w produkcji)", () => {
    expect(
      resolvePrivateStorage({ STORAGE_DRIVER: "gcs", GCS_BUCKET: "mh-media", GCS_VISIT_PHOTOS_BUCKET: "mh-private", NODE_ENV: "production" }),
    ).toEqual({ kind: "gcs", bucket: "mh-private" });
  });

  it("gcs bez GCS_VISIT_PHOTOS_BUCKET (brak, pusta, biała) → błąd, także poza produkcją", () => {
    for (const v of [undefined, "", "  "]) {
      expect(() => resolvePrivateStorage({ STORAGE_DRIVER: "gcs", GCS_BUCKET: "mh-media", GCS_VISIT_PHOTOS_BUCKET: v, NODE_ENV: "development" })).toThrow(
        /requires GCS_VISIT_PHOTOS_BUCKET/,
      );
    }
  });

  it("gcs z GCS_VISIT_PHOTOS_BUCKET równym publicznemu GCS_BUCKET → błąd (zasobnik z odczytem allUsers)", () => {
    expect(() => resolvePrivateStorage({ STORAGE_DRIVER: "gcs", GCS_BUCKET: "mh-media", GCS_VISIT_PHOTOS_BUCKET: "mh-media" })).toThrow(
      /must differ from the public GCS_BUCKET/,
    );
  });

  it("gcs z niepoprawną nazwą GCS_VISIT_PHOTOS_BUCKET → błąd", () => {
    for (const v of ["../x", "MH-Private", "a", "a..b"]) {
      expect(() => resolvePrivateStorage({ STORAGE_DRIVER: "gcs", GCS_VISIT_PHOTOS_BUCKET: v })).toThrow(/GCS_VISIT_PHOTOS_BUCKET/);
    }
  });

  it("vercel-blob w produkcji → błąd (jawnie i z samego tokenu)", () => {
    expect(() => resolvePrivateStorage({ STORAGE_DRIVER: "vercel-blob", NODE_ENV: "production" })).toThrow(/disabled for STORAGE_DRIVER=vercel-blob/);
    expect(() => resolvePrivateStorage({ BLOB_READ_WRITE_TOKEN: "t", NODE_ENV: "production" })).toThrow(/disabled for STORAGE_DRIVER=vercel-blob/);
  });

  it("local w produkcji → błąd", () => {
    expect(() => resolvePrivateStorage({ STORAGE_DRIVER: "local", NODE_ENV: "production" })).toThrow(/disabled in production/);
  });

  it("poza produkcją local i vercel-blob → katalog .data/private, nigdy pod public/", () => {
    for (const env of [{ STORAGE_DRIVER: "local", NODE_ENV: "development" }, { BLOB_READ_WRITE_TOKEN: "t", NODE_ENV: "test" }]) {
      const t = resolvePrivateStorage(env);
      expect(t.kind).toBe("local");
      if (t.kind !== "local") return;
      expect(t.dir.endsWith(`.data${"/"}private`)).toBe(true);
      expect(t.dir).not.toMatch(/[\\/]public([\\/]|$)/);
    }
  });

  it("literówka w STORAGE_DRIVER → błąd", () => {
    expect(() => resolvePrivateStorage({ STORAGE_DRIVER: "gsc", GCS_VISIT_PHOTOS_BUCKET: "mh-private" })).toThrow(/Unknown STORAGE_DRIVER/);
  });
});

describe("newPrivateObjectName — prefiks salonu + UUID, bez danych osobowych", () => {
  it("nazwa <salonId>/<uuid>.<ext> z rozszerzeniem z typu", () => {
    expect(newPrivateObjectName(SALON, "image/jpeg")).toMatch(new RegExp(`^${SALON}/[0-9a-f-]{36}\\.jpg$`));
    expect(newPrivateObjectName(SALON, "image/png")).toMatch(/\.png$/);
    expect(newPrivateObjectName(SALON, "image/webp")).toMatch(/\.webp$/);
  });

  it("każde wywołanie daje inną nazwę", () => {
    expect(newPrivateObjectName(SALON, "image/jpeg")).not.toBe(newPrivateObjectName(SALON, "image/jpeg"));
  });

  it("niepoprawny identyfikator salonu albo typ → błąd", () => {
    expect(() => newPrivateObjectName("../x", "image/jpeg")).toThrow(/Invalid salon id/);
    expect(() => newPrivateObjectName("", "image/jpeg")).toThrow(/Invalid salon id/);
    expect(() => newPrivateObjectName(SALON, "image/svg+xml" as never)).toThrow(/not allowed/);
  });
});

describe("uploadPrivate / readPrivate / deletePrivate — sterownik gcs (mock SDK)", () => {
  beforeEach(() => {
    mockGcsSave.mockReset().mockResolvedValue(undefined);
    mockGcsDelete.mockReset().mockResolvedValue(undefined);
    mockGcsDownload.mockReset().mockResolvedValue([JPEG]);
    mockGcsFile.mockClear();
    mockGcsBucket.mockClear();
    mockGcsCtor.mockClear();
    mockPut.mockReset();
    mockWriteFile.mockReset();
    vi.stubEnv("STORAGE_DRIVER", "gcs");
    vi.stubEnv("GCS_BUCKET", "mh-media");
    vi.stubEnv("GCS_VISIT_PHOTOS_BUCKET", "mh-private");
    vi.stubEnv("NODE_ENV", "production");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("zapis do zasobnika prywatnego przez ADC; wynik bez adresu (tylko nazwa obiektu)", async () => {
    const result = await uploadPrivate(SALON, OBJ, JPEG, "image/jpeg");
    expect(result).toEqual({ pathname: OBJ });
    expect(Object.keys(result)).toEqual(["pathname"]);
    expect(JSON.stringify(result)).not.toMatch(/https?:|storage\.googleapis|\/uploads\//);
    expect(mockGcsCtor).toHaveBeenCalledWith();
    expect(mockGcsBucket).toHaveBeenCalledWith("mh-private");
    expect(mockGcsBucket).not.toHaveBeenCalledWith("mh-media");
    expect(mockGcsFile).toHaveBeenCalledWith(OBJ);
    expect(mockGcsSave).toHaveBeenCalledWith(JPEG, {
      resumable: false,
      contentType: "image/jpeg",
      metadata: { cacheControl: "private, no-store" },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
  });

  it("PNG i WebP z poprawnymi bajtami przechodzą", async () => {
    await expect(uploadPrivate(SALON, OBJ.replace(".jpg", ".png"), PNG, "image/png")).resolves.toBeDefined();
    await expect(uploadPrivate(SALON, OBJ.replace(".jpg", ".webp"), WEBP, "image/webp")).resolves.toBeDefined();
  });

  it("nazwa spoza prefiksu salonu, z przejściem katalogu albo z nazwą pliku klienta → błąd przed SDK", async () => {
    const bad = [
      `${OTHER_SALON}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`,
      `${SALON}/../${OTHER_SALON}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`,
      `${SALON}/anna-kowalska.jpg`,
      `${SALON}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg/x`,
      `/${OBJ}`,
      `${SALON}/sub/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`,
      OBJ.toUpperCase(),
      "",
    ];
    for (const p of bad) {
      await expect(uploadPrivate(SALON, p, JPEG, "image/jpeg"), p).rejects.toThrow(/outside the salon prefix/);
    }
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("typ niezgodny z nazwą, z bajtami albo spoza listy → błąd przed SDK", async () => {
    await expect(uploadPrivate(SALON, OBJ, JPEG, "image/png")).rejects.toThrow(/does not match the object name/);
    await expect(uploadPrivate(SALON, OBJ, PNG, "image/jpeg")).rejects.toThrow(/does not match its content type/);
    await expect(uploadPrivate(SALON, OBJ.replace(".jpg", ".svg"), JPEG, "image/svg+xml")).rejects.toThrow(/outside the salon prefix/);
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("pusty plik i plik ponad limit → błąd; dokładnie limit przechodzi", async () => {
    await expect(uploadPrivate(SALON, OBJ, Buffer.alloc(0), "image/jpeg")).rejects.toThrow(/between 1 byte/);
    const over = Buffer.concat([JPEG, Buffer.alloc(PRIVATE_MAX_BYTES - JPEG.length + 1)]);
    await expect(uploadPrivate(SALON, OBJ, over, "image/jpeg")).rejects.toThrow(/between 1 byte/);
    expect(mockGcsSave).not.toHaveBeenCalled();
    const exact = Buffer.concat([JPEG, Buffer.alloc(PRIVATE_MAX_BYTES - JPEG.length)]);
    await expect(uploadPrivate(SALON, OBJ, exact, "image/jpeg")).resolves.toEqual({ pathname: OBJ });
  });

  it("brak GCS_VISIT_PHOTOS_BUCKET → błąd przed SDK (bez cichego zapisu do publicznego zasobnika)", async () => {
    vi.stubEnv("GCS_VISIT_PHOTOS_BUCKET", "");
    await expect(uploadPrivate(SALON, OBJ, JPEG, "image/jpeg")).rejects.toThrow(/requires GCS_VISIT_PHOTOS_BUCKET/);
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("błąd SDK (np. obiekt już istnieje: 412) przechodzi do wywołującego", async () => {
    mockGcsSave.mockRejectedValue(Object.assign(new Error("precondition failed"), { code: 412 }));
    await expect(uploadPrivate(SALON, OBJ, JPEG, "image/jpeg")).rejects.toThrow("precondition failed");
  });

  it("readPrivate oddaje bajty i typ z rozszerzenia, bez adresu", async () => {
    const r = await readPrivate(SALON, OBJ);
    expect(r).toEqual({ data: JPEG, contentType: "image/jpeg" });
    expect(mockGcsBucket).toHaveBeenCalledWith("mh-private");
    expect(mockGcsFile).toHaveBeenCalledWith(OBJ);
  });

  it("readPrivate: brak obiektu (404) → null; inny błąd przechodzi", async () => {
    mockGcsDownload.mockRejectedValueOnce(Object.assign(new Error("No such object"), { code: 404 }));
    await expect(readPrivate(SALON, OBJ)).resolves.toBeNull();
    mockGcsDownload.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { code: 403 }));
    await expect(readPrivate(SALON, OBJ)).rejects.toThrow("forbidden");
  });

  it("readPrivate i deletePrivate odmawiają obiektu innego salonu", async () => {
    await expect(readPrivate(OTHER_SALON, OBJ)).rejects.toThrow(/outside the salon prefix/);
    await expect(deletePrivate(OTHER_SALON, OBJ)).rejects.toThrow(/outside the salon prefix/);
    expect(mockGcsDownload).not.toHaveBeenCalled();
    expect(mockGcsDelete).not.toHaveBeenCalled();
  });

  it("deletePrivate kasuje z zasobnika prywatnego, brak obiektu nie jest błędem", async () => {
    await deletePrivate(SALON, OBJ);
    expect(mockGcsBucket).toHaveBeenCalledWith("mh-private");
    expect(mockGcsDelete).toHaveBeenCalledWith({ ignoreNotFound: true });
  });
});

describe("uploadPrivate / readPrivate / deletePrivate — lokalnie poza produkcją", () => {
  beforeEach(() => {
    mockWriteFile.mockReset().mockResolvedValue(undefined);
    mockMkdir.mockReset().mockResolvedValue(undefined);
    mockReadFile.mockReset().mockResolvedValue(JPEG);
    mockUnlink.mockReset().mockResolvedValue(undefined);
    mockGcsSave.mockReset();
    vi.stubEnv("STORAGE_DRIVER", "local");
    vi.stubEnv("NODE_ENV", "development");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("zapis do .data/private/<salon>/…, bez nadpisywania, nigdy pod public/", async () => {
    const r = await uploadPrivate(SALON, OBJ, JPEG, "image/jpeg");
    expect(r).toEqual({ pathname: OBJ });
    const [path, data, opts] = mockWriteFile.mock.calls[0]!;
    expect(String(path).endsWith(`.data/private/${OBJ}`)).toBe(true);
    expect(String(path)).not.toMatch(/[\\/]public[\\/]/);
    expect(data).toBe(JPEG);
    expect(opts).toEqual({ flag: "wx" });
    expect(mockGcsSave).not.toHaveBeenCalled();
  });

  it("odczyt i usuwanie lokalne; brak pliku → null / bez błędu", async () => {
    await expect(readPrivate(SALON, OBJ)).resolves.toEqual({ data: JPEG, contentType: "image/jpeg" });
    mockReadFile.mockRejectedValueOnce(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    await expect(readPrivate(SALON, OBJ)).resolves.toBeNull();
    mockUnlink.mockRejectedValueOnce(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    await expect(deletePrivate(SALON, OBJ)).resolves.toBeUndefined();
    mockUnlink.mockRejectedValueOnce(Object.assign(new Error("EACCES"), { code: "EACCES" }));
    await expect(deletePrivate(SALON, OBJ)).rejects.toThrow("EACCES");
  });

  it("local w produkcji → błąd bez zapisu", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(uploadPrivate(SALON, OBJ, JPEG, "image/jpeg")).rejects.toThrow(/disabled in production/);
    expect(mockWriteFile).not.toHaveBeenCalled();
  });

  it("vercel-blob w produkcji → błąd bez zapisu do Vercel Blob", async () => {
    vi.stubEnv("STORAGE_DRIVER", "vercel-blob");
    vi.stubEnv("NODE_ENV", "production");
    mockPut.mockReset();
    await expect(uploadPrivate(SALON, OBJ, JPEG, "image/jpeg")).rejects.toThrow(/disabled for STORAGE_DRIVER=vercel-blob/);
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockWriteFile).not.toHaveBeenCalled();
  });
});
