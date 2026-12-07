/**
 * GET /api/salon/privacy-notice — adres klauzuli salonu do edycji w panelu.
 *
 * Przez prawdziwą bramkę (requireSalonStaff) i prawdziwe forSalon oraz
 * readSalonOwnPrivacyNoticeUrl — mockowane tylko krawędzie z salon-staff-harness
 * (sesja, pule bazy). Adresy fikcyjne.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/salon/privacy-notice/route";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  const state = { failDb: false };
  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) =>
      state.failDb ? Promise.reject(new Error("connection refused")) : m.db.transaction(fn),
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

const { m } = h;
const NOTICE_URL = "https://salon-a.example/klauzula";

beforeEach(() => {
  m.reset();
  h.state.failDb = false;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
});

describe("GET /api/salon/privacy-notice", () => {
  it("200: właściciel dostaje adres klauzuli; zapytanie w kontekście salonu z sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { privacyNoticeUrl: NOTICE_URL } }]);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { privacyNoticeUrl: NOTICE_URL } });
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("200: salon z zaakceptowaną informacją hostowaną bez własnego adresu => null (pole edycji nie dostaje adresu hostowanego)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([
      {
        name: "Salon A",
        email: "kontakt@salon-a.example",
        address: null,
        phone: null,
        settingsJson: {
          sellerLegalName: "Anna Kowalska Salon A",
          hostedNotice: { templateId: "klauzula-salonu.v1", acceptedAt: "2026-12-05T10:00:00.000Z", acceptedBy: "o" },
        },
      },
    ]);
    const body = await (await GET()).json();
    expect(body).toEqual({ success: true, data: { privacyNoticeUrl: null } });
    expect(JSON.stringify(body)).not.toContain("/klauzula");
  });

  it("200: brak adresu => null", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { privacyNoticeUrl: null } }]);
    expect(await (await GET()).json()).toEqual({ success: true, data: { privacyNoticeUrl: null } });
  });

  it.each([
    ["http", "http://salon-a.example/klauzula"],
    ["javascript:", "javascript:alert(1)"],
    ["nie napis", 42],
  ])("200: zapisany adres %s nie przechodzi reguły => null (jak na stronie rezerwacji)", async (_l, url) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { privacyNoticeUrl: url } }]);
    expect((await (await GET()).json()).data.privacyNoticeUrl).toBeNull();
  });

  it("401 bez sesji: bez zapytania w kontekście salonu", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("403 dla roli %s: bez odczytu", async (role) => {
    m.asStaffOf(SALON_A, role);
    m.txRows.push([{ settingsJson: { privacyNoticeUrl: NOTICE_URL } }]);
    const res = await GET();
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain(NOTICE_URL);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("403 dla recepcji także z grantem temporary_access (trasa tylko dla właściciela)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    m.hasTemporaryAccess.mockResolvedValue(true);
    expect((await GET()).status).toBe(403);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await GET()).status).toBe(404);
  });

  it("500: błąd bazy — stały komunikat, bez szczegółów błędu", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await GET();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ success: false, error: "Nie udało się pobrać adresu informacji o danych" });
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });
});
