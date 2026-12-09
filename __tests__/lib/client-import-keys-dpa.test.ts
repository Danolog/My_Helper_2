import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchImportKeys } from "@/lib/client-import/submit";

/** GET /api/clients/import/keys: 403 DPA_REQUIRED niesie stan umowy (dpaState), tekst wybiera klient. */

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status }))
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchImportKeys: stan umowy powierzenia", () => {
  it("dpaState outdated → dpaRequired, outdated: true (tekst serwera ignorowany)", async () => {
    mockFetch(403, { success: false, code: "DPA_REQUIRED", dpaState: "outdated", error: "tekst serwera" });
    expect(await fetchImportKeys()).toEqual({ kind: "dpaRequired", outdated: true });
  });

  it("dpaState missing → dpaRequired, outdated: false", async () => {
    mockFetch(403, { success: false, code: "DPA_REQUIRED", dpaState: "missing" });
    expect(await fetchImportKeys()).toEqual({ kind: "dpaRequired", outdated: false });
  });

  it("brak dpaState (starsza odpowiedź) → outdated: false", async () => {
    mockFetch(403, { success: false, code: "DPA_REQUIRED" });
    expect(await fetchImportKeys()).toEqual({ kind: "dpaRequired", outdated: false });
  });
});
