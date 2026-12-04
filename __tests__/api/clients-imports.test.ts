/**
 * GET /api/clients/imports i DELETE /api/clients/imports/[id] — historia
 * i cofnięcie importu klientek (spec „Przeprowadzka”, sekcja 13; E-6).
 *
 * Prawdziwa bramka sesji (requireSalonStaff) i prawdziwe forSalon; mockowane
 * krawędzie z salon-staff-harness (sesja, baza). Kolejność txRows w cofnięciu:
 * [paczka] → [karty paczki FOR UPDATE] → [DELETE RETURNING] → [UPDATE RETURNING].
 * Blokada salonu (lock_timeout + pg_advisory_xact_lock) i kontekst RLS idą przez tx.execute.
 *
 * Dane klientek w fixture są zmyślone; adresy tylko w domenie example.com.
 */
import { NextResponse } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/api/clients/imports/route";
import { DELETE } from "@/app/api/clients/imports/[id]/route";
import { POST as IMPORT_POST } from "@/app/api/clients/import/route";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { CLIENT_REFERENCES } from "@/lib/server/client-import-revert";
import { getTableName } from "drizzle-orm";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  const state = { failWith: null as unknown, executed: [] as unknown[] };
  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) => {
      if (state.failWith) return Promise.reject(state.failWith);
      return Promise.resolve(
        m.db.transaction((tx) =>
          fn({
            ...tx,
            execute: (q: unknown) => {
              state.executed.push(q);
              return tx.execute(q as never);
            },
          } as Tx)
        )
      );
    },
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { m, state, db, logger };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
// Trasy importu odpowiadają 404 MODULE_DISABLED przy wyłączonej fladze
// (clients-import-flag-gate.test.ts); kontrakt tras sprawdzamy przy włączonej.
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isClientImportEnabled: () => true };
});

const { m } = h;
const IMPORT_ID = "9a9a9a9a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";

/** Fikcyjne dane klientek: żaden z tych napisów nie może trafić do logu ani odpowiedzi. */
const PII = {
  first: "Bożenna",
  last: "Wiśniewska-Testowa",
  phone: "+48601702803",
  email: "bozenna.testowa@example.com",
};
const PII_VALUES = Object.values(PII);

function revert(id: string = IMPORT_ID) {
  return DELETE(new Request(`http://localhost/api/clients/imports/${id}`, { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  });
}

/** Transakcja cofnięcia: paczka, karty paczki, usunięte, zapis cofnięcia. */
function revertTx(opts: { cards: number; deleted: number; batch?: Record<string, unknown> | null; marked?: boolean }) {
  const batch = opts.batch === null ? [] : [{ id: IMPORT_ID, revertedAt: null, inWindow: true, ...opts.batch }];
  m.txRows.push(
    batch,
    Array.from({ length: opts.cards }, (_, i) => ({ id: `card-${i}` })),
    Array.from({ length: opts.deleted }, (_, i) => ({ id: `card-${i}` })),
    opts.marked === false ? [] : [{ id: IMPORT_ID }]
  );
}

function sqlText(q: unknown): string {
  return ((q as { queryChunks?: unknown[] }).queryChunks ?? [])
    .map((c) =>
      typeof c === "object" && c !== null && "value" in c ? (c as { value: string[] }).value.join("") : String(c)
    )
    .join("");
}

type ConsoleSpy = { mock: { calls: unknown[][] }; mockRestore: () => void };
let consoleSpies: ConsoleSpy[] = [];

beforeEach(() => {
  m.reset();
  h.state.failWith = null;
  h.state.executed.length = 0;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map(
    (k) => vi.spyOn(console, k).mockImplementation(() => undefined) as unknown as ConsoleSpy
  );
});

afterEach(() => {
  // Siatka prywatności na każdą ścieżkę tego pliku (także błąd z danymi w komunikacie).
  const text = JSON.stringify([
    ...h.logger.info.mock.calls,
    ...h.logger.warn.mock.calls,
    ...h.logger.error.mock.calls,
    ...h.logger.debug.mock.calls,
    ...consoleSpies.flatMap((s) => s.mock.calls),
  ]);
  for (const s of consoleSpies) s.mockRestore();
  for (const v of PII_VALUES) expect(text).not.toContain(v);
  vi.mocked(requireWritableSalon).mockReset();
  vi.mocked(requireWritableSalon).mockResolvedValue(null);
});

describe("DELETE /api/clients/imports/[id] — 200", () => {
  it("cofa paczkę: { reverted, kept } liczbami, salon z sesji, blokada z lock_timeout przed odczytem", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 5, deleted: 3 });

    const res = await revert();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { reverted: 3, kept: 2 } });
    expect(m.rlsSalonIds()).toEqual([SALON_A, SALON_A]);
    const texts = h.state.executed.map(sqlText);
    // Rola, kontekst salonu, lock_timeout, blokada doradcza.
    expect(texts[2]).toBe("set local lock_timeout = '5s'");
    expect(texts[3]).toContain("pg_advisory_xact_lock(hashtext('client-import:' ||");
    expect(m.writes.map((w) => w.op)).toEqual(["delete", "update"]);
    expect(h.logger.info).toHaveBeenCalledWith("[ClientImport API] Import reverted", {
      salonId: SALON_A,
      importId: IMPORT_ID,
      revertedCount: 3,
      keptCount: 2,
    });
  });

  it("DELETE zawężony do paczki i salonu z sesji, z warunkami ochrony (zdrowie, blokada, każda tabela z FK)", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 1, deleted: 1 });
    await revert();

    const del = m.writes.find((w) => w.op === "delete")!;
    const q = new PgDialect().sqlToQuery(del.where as SQL);
    expect(q.params).toEqual(expect.arrayContaining([IMPORT_ID, SALON_A]));
    expect(q.sql).toContain('"clients"."import_id" = ');
    expect(q.sql).toContain('"clients"."salon_id" = ');
    expect(q.sql).toContain('"clients"."health_data_consent_at" is null');
    expect(q.sql).toContain('"clients"."blocked_at" is null');
    for (const { table, column } of CLIENT_REFERENCES) {
      expect(q.sql).toContain(
        `not exists (select 1 from "${getTableName(table)}" where "${getTableName(table)}"."${column.name}" = "clients"."id")`
      );
    }

    const upd = m.writes.find((w) => w.op === "update")!;
    const u = new PgDialect().sqlToQuery(upd.where as SQL);
    expect(u.params).toEqual(expect.arrayContaining([IMPORT_ID, SALON_A]));
    expect(u.sql).toContain('"client_imports"."reverted_at" is null');
  });

  it("paczka bez kart do usunięcia (wszystkie chronione) → 200 { reverted: 0, kept: N }", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 4, deleted: 0 });
    const res = await revert();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ reverted: 0, kept: 4 });
  });
});

describe("DELETE /api/clients/imports/[id] — tryb tylko do odczytu", () => {
  it("cofnięcie działa bez requireWritableSalon; import w tym samym salonie → 403 SALON_READ_ONLY", async () => {
    vi.mocked(requireWritableSalon).mockResolvedValue(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never
    );

    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 2, deleted: 2 });
    const res = await revert();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ reverted: 2, kept: 0 });
    expect(vi.mocked(requireWritableSalon)).not.toHaveBeenCalled();

    m.reset();
    m.asOwnerOf(SALON_A, "owner-a");
    const imp = await IMPORT_POST(
      new Request("http://localhost/api/clients/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clients: [] }),
      })
    );
    expect(imp.status).toBe(403);
    expect((await imp.json()).code).toBe("SALON_READ_ONLY");
  });

  it("w trybie tylko do odczytu po 7 dniach i przy drugim cofnięciu nadal 409", async () => {
    vi.mocked(requireWritableSalon).mockResolvedValue(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never
    );
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 0, deleted: 0, batch: { inWindow: false } });
    expect((await (await revert()).json()).code).toBe("REVERT_EXPIRED");

    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.length = 0;
    revertTx({ cards: 0, deleted: 0, batch: { revertedAt: new Date() } });
    expect((await (await revert()).json()).code).toBe("ALREADY_REVERTED");
  });
});

describe("DELETE /api/clients/imports/[id] — 400 / 401 / 403 / 404", () => {
  it("bez sesji → 401, bez transakcji", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await revert();
    expect(res.status).toBe(401);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("%s → 403, nic nie usunięte", async (role) => {
    m.asStaffOf(SALON_A, role);
    const res = await revert();
    expect(res.status).toBe(403);
    expect(m.writes).toEqual([]);
  });

  it("pracownik z grantem temporary_access też 403 (cofnięcie tylko właścicielka)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    m.hasTemporaryAccess.mockResolvedValue(true);
    expect((await revert()).status).toBe(403);
    expect(m.writes).toEqual([]);
  });

  it("id nie jest uuid → 400, bez transakcji", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    const res = await revert("nie-uuid");
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_ID");
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("paczka cudza albo nieistniejąca (brak wiersza w salonie z sesji) → 404, nic nie usunięte", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 0, deleted: 0, batch: null });
    const res = await revert();
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("IMPORT_NOT_FOUND");
    expect(m.writes).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([SALON_A, SALON_A]);
  });
});

describe("DELETE /api/clients/imports/[id] — 409 / 500", () => {
  it("paczka już cofnięta → 409 ALREADY_REVERTED, nic nie usunięte", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 0, deleted: 0, batch: { revertedAt: new Date("2026-12-01T10:00:00Z") } });
    const res = await revert();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ALREADY_REVERTED");
    expect(m.writes).toEqual([]);
  });

  it("ponad 7 dni → 409 REVERT_EXPIRED, nic nie usunięte", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 0, deleted: 0, batch: { inWindow: false } });
    const res = await revert();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("REVERT_EXPIRED");
    expect(m.writes).toEqual([]);
  });

  it("zapis cofnięcia bez wiersza (cofnięte równolegle) → 409 ALREADY_REVERTED (transakcja rzuca, więc się wycofuje)", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    revertTx({ cards: 2, deleted: 2, marked: false });
    const res = await revert();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ALREADY_REVERTED");
    expect(h.logger.info).not.toHaveBeenCalledWith("[ClientImport API] Import reverted", expect.anything());
  });

  it("blokada salonu zajęta (55P03) → 409 IMPORT_BUSY z Retry-After", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    h.state.failWith = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    const res = await revert();
    expect(res.status).toBe(409);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect((await res.json()).code).toBe("IMPORT_BUSY");
    expect(h.logger.error).not.toHaveBeenCalled();
  });

  it("błąd bazy → 500 bez treści, log tylko z id salonu, id paczki i tożsamością błędu", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    h.state.failWith = Object.assign(new Error(`delete params: ${PII.first},${PII.phone},${PII.email}`), {
      code: "23503",
    });
    const res = await revert();
    expect(res.status).toBe(500);
    const text = JSON.stringify(await res.json());
    for (const v of PII_VALUES) expect(text).not.toContain(v);
    expect(h.logger.error).toHaveBeenCalledWith("[ClientImport API] Revert DELETE Error", {
      salonId: SALON_A,
      importId: IMPORT_ID,
      errorName: "Error",
      errorCode: "23503",
    });
  });
});

describe("GET /api/clients/imports", () => {
  const row = {
    id: IMPORT_ID,
    createdAt: new Date("2026-12-02T09:00:00.000Z"),
    source: "csv",
    rowsTotal: 200,
    added: 184,
    duplicates: 12,
    rejected: 4,
    revertedAt: null,
    reverted: null,
    revertableUntil: new Date("2026-12-09T09:00:00.000Z"),
    canRevert: true,
  };

  it("200: tylko liczby, daty, źródło i stan cofnięcia; no-store; salon z sesji", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([row]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = await res.json();
    expect(json).toEqual({
      success: true,
      data: [
        {
          ...row,
          createdAt: row.createdAt.toISOString(),
          revertableUntil: row.revertableUntil.toISOString(),
        },
      ],
    });
    expect(Object.keys(json.data[0]).sort()).toEqual(
      [
        "added",
        "canRevert",
        "createdAt",
        "duplicates",
        "id",
        "rejected",
        "revertableUntil",
        "reverted",
        "revertedAt",
        "rowsTotal",
        "source",
      ].sort()
    );
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("działa także w trybie tylko do odczytu (prowadzi do cofnięcia)", async () => {
    vi.mocked(requireWritableSalon).mockResolvedValue(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never
    );
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual([]);
  });

  it("bez sesji → 401", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it.each(["receptionist", "employee"] as const)("%s → 403", async (role) => {
    m.asStaffOf(SALON_A, role);
    expect((await GET()).status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("błąd bazy → 500 bez treści, log tylko z id salonu i tożsamością błędu", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    h.state.failWith = new Error(`select params: ${PII.email}`);
    const res = await GET();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain(PII.email);
    expect(h.logger.error).toHaveBeenCalledWith("[ClientImport API] History GET Error", {
      salonId: SALON_A,
      errorName: "Error",
    });
  });
});
