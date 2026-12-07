// @vitest-environment node
/**
 * Limit ciała proxy Next a limit wgrania zdjęcia wizyty (W1, rec. #785).
 *
 * Proxy (src/proxy.ts) buforuje ciało /api/* najwyżej do
 * `experimental.proxyClientMaxBodySize` i nadmiar ucina po cichu. Limit proxy
 * musi być ściśle wyższy niż limit trasy — wtedy ciało ucięte na granicy proxy
 * nadal przekracza limit trasy i kończy się 413, a nie 400 z parsera multipart.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readBodyBytesWithLimit } from "@/lib/request-body";
import { PRIVATE_MAX_BYTES } from "@/lib/storage-private";
import {
  PROXY_CLIENT_MAX_BODY_BYTES,
  VISIT_PHOTO_FILE_MAX_BYTES,
  VISIT_PHOTO_MULTIPART_OVERHEAD_BYTES,
  VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES,
} from "@/lib/visit-photos/upload-limits";

/** Domyślny limit bufora proxy w Next 16 (body-streams.js), gdy konfiguracja go nie ustawia. */
const NEXT_DEFAULT_PROXY_BODY_BYTES = 10 * 1024 * 1024;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("limity wgrania zdjęcia wizyty a proxy Next (W1)", () => {
  it("limit pliku równy limitowi prywatnego magazynu", () => {
    expect(VISIT_PHOTO_FILE_MAX_BYTES).toBe(PRIVATE_MAX_BYTES);
    expect(VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES).toBe(PRIVATE_MAX_BYTES + VISIT_PHOTO_MULTIPART_OVERHEAD_BYTES);
  });

  it("limit trasy przekracza domyślny limit proxy — dlatego konfiguracja jest potrzebna", () => {
    expect(VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES).toBeGreaterThan(NEXT_DEFAULT_PROXY_BODY_BYTES);
  });

  it("limit proxy ściśle wyższy niż limit trasy", () => {
    expect(PROXY_CLIENT_MAX_BODY_BYTES).toBeGreaterThan(VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES);
  });

  it("next.config ustawia experimental.proxyClientMaxBodySize na ten limit", async () => {
    vi.resetModules();
    for (const key of ["GCS_BUCKET", "GCS_PUBLIC_BASE_URL", "STORAGE_DRIVER"]) vi.stubEnv(key, undefined);
    const config = (await import("../../next.config")).default;
    expect(config.experimental?.proxyClientMaxBodySize).toBe(PROXY_CLIENT_MAX_BODY_BYTES);
  });

  it("ciało ucięte przez proxy na jego limicie nadal przekracza limit trasy (→ 413)", async () => {
    const truncated = new Response(new Uint8Array(PROXY_CLIENT_MAX_BODY_BYTES)).body;
    const request = { headers: new Headers(), body: truncated } as unknown as Request;
    await expect(readBodyBytesWithLimit(request, VISIT_PHOTO_UPLOAD_BODY_MAX_BYTES)).resolves.toBeNull();
  });
});
