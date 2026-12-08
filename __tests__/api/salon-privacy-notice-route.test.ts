/**
 * GET /api/salon/privacy-notice — adres klauzuli salonu do edycji w panelu.
 *
 * Przez prawdziwą bramkę (requireSalonStaff) i prawdziwe forSalon oraz
 * readSalonNoticeRow — mockowane tylko krawędzie z salon-staff-harness
 * (sesja, pule bazy) i tryb dostępu salonu. Adresy fikcyjne.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/salon/privacy-notice/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { CURRENT_SALON_NOTICE_TEMPLATE } from "@/lib/legal/salon-notice";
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
  const readSalonWriteAccess = vi.fn();
  return { m, state, db, logger, readSalonWriteAccess };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/salon-write-access", () => ({ readSalonWriteAccess: h.readSalonWriteAccess }));

const { m } = h;
const NOTICE_URL = "https://salon-a.example/klauzula";

beforeEach(() => {
  m.reset();
  h.state.failDb = false;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
  h.readSalonWriteAccess.mockResolvedValue({ mode: "full", state: "active" });
});

describe("GET /api/salon/privacy-notice", () => {
  it("200: właściciel dostaje adres klauzuli; zapytanie w kontekście salonu z sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { privacyNoticeUrl: NOTICE_URL } }]);

    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).data.privacyNoticeUrl).toBe(NOTICE_URL);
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
    expect(body.success).toBe(true);
    expect(body.data.privacyNoticeUrl).toBeNull();
    expect(JSON.stringify(body)).not.toContain("/klauzula");
  });

  it("200: brak adresu => null", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { privacyNoticeUrl: null } }]);
    expect((await (await GET()).json()).data.privacyNoticeUrl).toBeNull();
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

  describe("hosted: informacja przygotowana przez MyHelper", () => {
    const FULL_ROW = {
      name: "Studio Ania",
      email: "kontakt@studio-ania.example",
      address: null,
      phone: null,
      settingsJson: { sellerLegalName: "Anna Kowalska Studio Ania" },
    };
    const ACCEPTANCE = {
      templateId: CURRENT_SALON_NOTICE_TEMPLATE,
      acceptedAt: "2026-12-05T10:00:00.000Z",
      acceptedBy: "owner-a",
    };

    it("200 bez akceptacji, dane komplet: podgląd bieżącej wersji, bez braków, bez blokady", async () => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([FULL_ROW]);
      const { hosted } = (await (await GET()).json()).data;
      expect(hosted).toMatchObject({
        accepted: false,
        templateId: null,
        acceptedAt: null,
        publishable: false,
        missing: [],
        currentTemplateId: CURRENT_SALON_NOTICE_TEMPLATE,
        lock: null,
      });
      expect(hosted.preview.templateId).toBe(CURRENT_SALON_NOTICE_TEMPLATE);
      expect(JSON.stringify(hosted.preview)).toContain("Anna Kowalska Studio Ania");
    });

    it("200 z akceptacją: accepted, publishable, data z akceptacji; adres hostowany nie trafia do privacyNoticeUrl", async () => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ ...FULL_ROW, settingsJson: { ...FULL_ROW.settingsJson, hostedNotice: ACCEPTANCE } }]);
      const body = await (await GET()).json();
      expect(body.data.privacyNoticeUrl).toBeNull();
      expect(body.data.hosted).toMatchObject({
        accepted: true,
        templateId: CURRENT_SALON_NOTICE_TEMPLATE,
        acceptedAt: ACCEPTANCE.acceptedAt,
        publishable: true,
        missing: [],
        lock: null,
      });
      expect(JSON.stringify(body)).not.toContain("/klauzula");
      expect(JSON.stringify(body)).not.toContain("acceptedBy");
    });

    it("200 akceptacja, a dane zniknęły: publishable false i lista braków", async () => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ ...FULL_ROW, email: null, settingsJson: { hostedNotice: ACCEPTANCE } }]);
      const { hosted } = (await (await GET()).json()).data;
      expect(hosted).toMatchObject({ accepted: true, publishable: false, missing: ["legalName", "email"] });
      expect(hosted.preview).toBeNull();
    });

    it.each([
      ["null (po wycofaniu)", null],
      ["obcy kształt", { templateId: "x" }],
    ])("200 hostedNotice %s: brak akceptacji (fail-closed)", async (_label, value) => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ ...FULL_ROW, settingsJson: { ...FULL_ROW.settingsJson, hostedNotice: value } }]);
      const { hosted } = (await (await GET()).json()).data;
      expect(hosted).toMatchObject({ accepted: false, publishable: false, templateId: null });
    });

    it("200 salon tylko do odczytu: lock read_only", async () => {
      m.asOwnerOf(SALON_A);
      h.readSalonWriteAccess.mockResolvedValue({ mode: "read_only", state: "trial_expired" });
      m.txRows.push([{ ...FULL_ROW, settingsJson: { ...FULL_ROW.settingsJson, hostedNotice: ACCEPTANCE } }]);
      const { hosted } = (await (await GET()).json()).data;
      expect(hosted.lock).toBe("read_only");
      expect(h.readSalonWriteAccess).toHaveBeenCalledWith(SALON_A);
    });

    it("200 salon demo: lock demo, bez podglądu i bez odczytu trybu dostępu", async () => {
      m.asOwnerOf(DEMO_SALON_ID);
      m.txRows.push([FULL_ROW]);
      const { hosted } = (await (await GET()).json()).data;
      expect(hosted).toMatchObject({ lock: "demo", publishable: false, preview: null });
      expect(h.readSalonWriteAccess).not.toHaveBeenCalled();
    });

    it("200 zapisany własny adres wskazujący na naszą stronę klauzuli => null", async () => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ ...FULL_ROW, settingsJson: { privacyNoticeUrl: `https://app.example/salons/${SALON_A}/klauzula` } }]);
      expect((await (await GET()).json()).data.privacyNoticeUrl).toBeNull();
    });
  });

  it("404: wiersz salonu nie istnieje w kontekście salonu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await GET()).status).toBe(404);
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
