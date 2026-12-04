/**
 * Trasy importu klientek przy wyłączonej fladze `isClientImportEnabled()`
 * (decyzja Ethana 2026-12-04, warunek bezpieczeństwa 6): POST /api/clients/import,
 * GET /api/clients/import/keys, GET /api/clients/imports i
 * DELETE /api/clients/imports/[id] odpowiadają 404 `MODULE_DISABLED` — tą samą
 * odpowiedzią co moduł zamrożony (`src/lib/server/frozen-guard.ts`).
 *
 * Flaga jest sprawdzana PRZED sesją, bazą i treścią żądania: bez sesji trasa
 * też odpowiada 404, więc nie zdradza, że istnieje. Baza i bramka sesji są
 * zastąpione atrapami, które rzucają przy dotknięciu.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST as IMPORT_POST } from "@/app/api/clients/import/route";
import { GET as KEYS_GET } from "@/app/api/clients/import/keys/route";
import { GET as IMPORTS_GET } from "@/app/api/clients/imports/route";
import { DELETE as IMPORT_DELETE } from "@/app/api/clients/imports/[id]/route";
import { MODULE_DISABLED_CODE, MODULE_DISABLED_MESSAGE } from "@/lib/features";

const h = vi.hoisted(() => {
  const touched: string[] = [];
  const untouchable = (name: string) =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          // Nie udawaj obietnicy (jak bezpiecznik dbSystem w __tests__/setup.ts).
          if (prop === "then") return undefined;
          touched.push(`${name}.${String(prop)}`);
          throw new Error(`${name} dotknięte przy wyłączonej fladze importu`);
        },
      }
    );
  return {
    flag: { enabled: false },
    touched,
    untouchable,
    requireSalonStaff: vi.fn(async () => {
      throw new Error("requireSalonStaff wołane przy wyłączonej fladze importu");
    }),
    getSession: vi.fn(async () => {
      throw new Error("sesja czytana przy wyłączonej fladze importu");
    }),
  };
});

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isClientImportEnabled: () => h.flag.enabled };
});
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.getSession } } }));
vi.mock("@/lib/salon-context", () => ({ requireSalonStaff: h.requireSalonStaff }));
vi.mock("@/lib/db", () => ({ db: h.untouchable("db") }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.untouchable("dbSystem") }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const IMPORT_ID = "9a9a9a9a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";

const CALLS: Array<[string, () => Promise<Response>]> = [
  [
    "POST /api/clients/import",
    () =>
      IMPORT_POST(
        new Request("http://localhost/api/clients/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clients: [{ firstName: "Test" }] }),
        })
      ),
  ],
  ["GET /api/clients/import/keys", () => KEYS_GET()],
  ["GET /api/clients/imports", () => IMPORTS_GET()],
  [
    "DELETE /api/clients/imports/[id]",
    () =>
      IMPORT_DELETE(new Request(`http://localhost/api/clients/imports/${IMPORT_ID}`, { method: "DELETE" }), {
        params: Promise.resolve({ id: IMPORT_ID }),
      }),
  ],
];

beforeEach(() => {
  h.flag.enabled = false;
  h.touched.length = 0;
  h.requireSalonStaff.mockClear();
  h.getSession.mockClear();
});

describe("trasy importu klientek przy wyłączonej fladze", () => {
  it.each(CALLS)("%s → 404 MODULE_DISABLED, bez sesji i bez bazy", async (_name, call) => {
    const res = await call();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      success: false,
      code: MODULE_DISABLED_CODE,
      error: MODULE_DISABLED_MESSAGE,
    });
    expect(h.requireSalonStaff).not.toHaveBeenCalled();
    expect(h.getSession).not.toHaveBeenCalled();
    expect(h.touched).toEqual([]);
  });
});

describe("trasy importu klientek przy włączonej fladze", () => {
  it.each(CALLS)("%s przechodzi dalej do bramki sesji", async (_name, call) => {
    h.flag.enabled = true;

    const res = await call();

    // Atrapa bramki sesji rzuca, więc trasa kończy się swoim 500 — ważne, że do niej doszła.
    expect(h.requireSalonStaff).toHaveBeenCalledTimes(1);
    expect(res.status).not.toBe(404);
  });
});
