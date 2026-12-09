/**
 * POST /api/legal/dpa-acceptance — akceptacja bieżącej wersji umowy powierzenia (DPA)
 * przez właścicielkę salonu z ekranu importu klientek (#840/#841).
 *
 * Przez prawdziwą bramkę (requireSalonStaff) i prawdziwe forSalon; atrapy tylko na
 * krawędziach (sesja, pule bazy z salon-staff-harness, tryb tylko do odczytu, logger,
 * flaga publikacji dokumentów). Rozdzielenie salonów na prawdziwej bazie:
 * __tests__/pg/legal-dpa-acceptance.pg.test.ts.
 */
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { DPA_NOT_PUBLISHED_CODE, DPA_VERSION_MISMATCH_CODE } from "@/lib/legal/dpa-acceptance";
import { SALON_A, SALON_B } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  const state = { failDb: false, published: true, dpaMissing: false, txError: null as unknown };
  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) => {
      if (state.failDb) return Promise.reject(new Error("connection refused"));
      if (state.txError) return Promise.reject(state.txError);
      return m.db.transaction(fn);
    },
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const requireWritableSalon = vi.fn();
  return { m, state, db, logger, requireWritableSalon };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: h.requireWritableSalon }));
vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/legal/documents")>();
  return {
    ...real,
    get LEGAL_DOCS_PUBLISHED() {
      return h.state.published;
    },
    get LEGAL_DOCUMENTS() {
      return h.state.dpaMissing ? { ...real.LEGAL_DOCUMENTS, dpa: { ...real.LEGAL_DOCUMENTS.dpa, version: null } } : real.LEGAL_DOCUMENTS;
    },
  };
});

const { POST } = await import("@/app/api/legal/dpa-acceptance/route");
const { m } = h;

const CURRENT = LEGAL_DOCUMENTS.dpa.version!;
const ACCEPTED_AT = new Date("2026-12-09T10:00:00.000Z");

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/legal/dpa-acceptance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

const accept = () => post({ version: CURRENT });

function expectNoWrites() {
  expect(m.insertedValues).toEqual([]);
  expect(m.writes).toEqual([]);
}

beforeEach(() => {
  m.reset();
  h.state.failDb = false;
  h.state.published = true;
  h.state.dpaMissing = false;
  h.state.txError = null;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
  h.requireWritableSalon.mockResolvedValue(null);
});

describe("POST /api/legal/dpa-acceptance — bramki", () => {
  it("401: bez sesji, bez zapytań trasy", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await accept()).status).toBe(401);
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("403: %s nie akceptuje umowy za salon", async (role) => {
    m.asStaffOf(SALON_A, role);
    expect((await accept()).status).toBe(403);
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("no-salon");
    m.ctxRows.push([], []);
    expect((await accept()).status).toBe(404);
    expectNoWrites();
  });

  it("403 SALON_READ_ONLY: salon w trybie tylko do odczytu", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 })
    );
    const res = await accept();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("SALON_READ_ONLY");
    expect(h.requireWritableSalon).toHaveBeenCalledWith(SALON_A);
    expectNoWrites();
  });
});

describe("POST /api/legal/dpa-acceptance — walidacja", () => {
  it.each([
    ["nie-JSON", "{"],
    ["brak wersji", {}],
    ["pusta wersja", { version: "  " }],
    ["wersja nie napis", { version: 20261209 }],
    ["za długa wersja", { version: "x".repeat(65) }],
    ["obce pole (salonId z body)", { version: CURRENT, salonId: SALON_B }],
  ])("400: %s", async (_label, body) => {
    m.asOwnerOf(SALON_A);
    expect((await post(body)).status).toBe(400);
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("409 DPA_VERSION_MISMATCH: stara wersja, odpowiedź z bieżącą wersją i odnośnikiem", async () => {
    m.asOwnerOf(SALON_A);
    const res = await post({ version: "2020-01-01" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      success: false,
      code: DPA_VERSION_MISMATCH_CODE,
      dpaVersion: CURRENT,
      dpaHref: LEGAL_DOCUMENTS.dpa.href,
    });
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("409 DPA_NOT_PUBLISHED: dokumenty nieopublikowane, nic do zaakceptowania", async () => {
    h.state.published = false;
    m.asOwnerOf(SALON_A);
    const res = await accept();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(DPA_NOT_PUBLISHED_CODE);
    expectNoWrites();
  });
});

describe("POST /api/legal/dpa-acceptance — zapis", () => {
  it("200: wiersz legal_acceptances salonu z sesji, wersja z serwera, czas z bazy", async () => {
    m.asOwnerOf(SALON_A);
    // Kolejno: blokada wiersza salonu, istniejące wpisy DPA tej wersji (brak), INSERT … RETURNING.
    m.txRows.push([{ id: SALON_A }], [], [{ acceptedAt: ACCEPTED_AT }]);

    const res = await accept();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: { accepted: true, version: CURRENT, acceptedAt: ACCEPTED_AT.toISOString(), created: true },
    });
    expect(m.insertedValues).toEqual([
      { salonId: SALON_A, userId: "owner-a", document: "dpa", version: CURRENT, source: "settings" },
    ]);
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("200 bez nowego wiersza: bieżąca wersja już zaakceptowana (ponowienie)", async () => {
    m.asOwnerOf(SALON_A);
    const earlier = new Date("2026-12-01T09:00:00.000Z");
    m.txRows.push([{ id: SALON_A }], [{ acceptedAt: earlier }]);

    const res = await accept();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      accepted: true,
      version: CURRENT,
      acceptedAt: earlier.toISOString(),
      created: false,
    });
    expectNoWrites();
  });

  it("404: wiersz salonu nie istnieje w transakcji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await accept()).status).toBe(404);
    expectNoWrites();
  });

  it("500: błąd bazy, stała odpowiedź bez szczegółów", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await accept();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      success: false,
      error: "Nie udało się zapisać akceptacji umowy powierzenia",
    });
    expect(h.logger.error).toHaveBeenCalled();
  });

  it("503 + Retry-After: lock_timeout (55P03), także w cause; log bez danych osobowych", async () => {
    m.asOwnerOf(SALON_A);
    h.state.txError = Object.assign(new Error("Failed query"), { cause: { code: "55P03" } });
    const res = await accept();
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    expect(await res.json()).toEqual({ success: false, code: "LOCK_BUSY", error: "Spróbuj ponownie za chwilę." });
    expect(h.logger.error).not.toHaveBeenCalled();
    const logged = JSON.stringify(h.logger.warn.mock.calls);
    expect(logged).not.toContain("owner-a");
    expect(logged).not.toContain("@");
    expectNoWrites();
  });

  it("transakcja ustawia lock_timeout 5 s przed blokadą wiersza salonu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: SALON_A }], [{ acceptedAt: ACCEPTED_AT }]);
    expect((await accept()).status).toBe(200);
    const texts = m.txExecute.mock.calls.map(([q]) =>
      ((q as { queryChunks?: { value?: string[] }[] }).queryChunks ?? []).flatMap((c) => c.value ?? []).join("")
    );
    expect(texts).toContain("set local lock_timeout = '5s'");
  });

  it("500: dokumenty opublikowane, a umowa bez wersji (błąd konfiguracji)", async () => {
    h.state.dpaMissing = true;
    m.asOwnerOf(SALON_A);
    const res = await post({ version: CURRENT });
    expect(res.status).toBe(500);
    expect(h.logger.error).toHaveBeenCalled();
    expectNoWrites();
  });

  it("log bez danych osobowych: bez id konta i bez e-maila", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: SALON_A }], [], [{ acceptedAt: ACCEPTED_AT }]);
    expect((await accept()).status).toBe(200);
    const logged = JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls]);
    expect(logged).not.toContain("owner-a");
    expect(logged).not.toContain("@");
  });
});
