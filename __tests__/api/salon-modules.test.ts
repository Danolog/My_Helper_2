/**
 * Faza 2 — feature flags per salon: /api/salons/[id]/modules.
 *
 * GET zwraca rozwiązany stan modułów (defaults + zapis, hardOff zawsze false).
 * PUT zapisuje TYLKO znane, przełączalne klucze do settingsJson.modules —
 * hardOff i nieznane klucze są ignorowane. Autoryzacja jak w trasach
 * *-settings: requireAuth + ownerId === user.id (403 dla nie-właściciela).
 *
 * Mocki wzorowane na __tests__/api/salon-settings.test.ts (warstwa repo
 * forSalon otwiera db.transaction i woła tx.select/update/execute).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockRequest, createRouteParams, parseResponse, TEST_IDS } from "./helpers";
import { DEFAULT_MODULES } from "@/lib/features";

// Test sprawdza logikę trasy, nie plan: salon z zakresem Pro (przełącznik planów
// wyłączony w atrapie). Zakres Basic sprawdzają testy bramek planu.
vi.mock("@/lib/plan-access", async (importOriginal) =>
  (await import("../helpers/plan-tiers-off")).planAccessWithTiersOff(importOriginal),
);

// -------------------------------------------------------
// Mocks
// -------------------------------------------------------

const mockDbSelect = vi.fn();
const mockDbUpdate = vi.fn();

// `tx` deleguje do tych samych mocków co `db` — warstwa repo (forSalon) otwiera
// db.transaction() i woła tx.select/update (ADR-001 R1).
const mockTx = {
  select: (...args: unknown[]) => mockDbSelect(...args),
  update: (...args: unknown[]) => mockDbUpdate(...args),
  execute: vi.fn().mockResolvedValue(undefined), // SET LOCAL role / app.current_salon_id
};

vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    update: (...args: unknown[]) => mockDbUpdate(...args),
    transaction: (fn: (tx: typeof mockTx) => unknown) => fn(mockTx),
  },
}));

vi.mock("@/lib/schema", () => {
  const createTable = (name: string) =>
    new Proxy({}, {
      get: (_target, prop) => {
        if (prop === "_table") return name;
        return `${name}.${String(prop)}`;
      },
    });
  return { salons: createTable("salons") };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
  // `sql` używa warstwa repo (forSalon): sql`...` do set_config oraz
  // sql.raw(...) do SET LOCAL ROLE — mock musi mieć oba.
  sql: Object.assign(
    vi.fn((...args: unknown[]) => ({ type: "sql", args })),
    { raw: vi.fn((query: string) => ({ type: "sql.raw", query })) }
  ),
}));

const mockRequireAuth = vi.fn();
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  isAuthError: vi.fn().mockReturnValue(false),
}));

const mockValidateBody = vi.fn();
vi.mock("@/lib/api-validation", () => ({
  validateBody: (...args: unknown[]) => mockValidateBody(...args),
  salonModulesSchema: {},
}));

// -------------------------------------------------------
// Chain builder
// -------------------------------------------------------

function chainMock(result: unknown[] = []) {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const methods = ["select", "from", "where", "limit", "update", "set", "returning"];
  for (const m of methods) chain[m] = vi.fn().mockReturnValue(chain);
  (chain as Record<string, unknown>).then = (resolve: (v: unknown[]) => unknown) => resolve(result);
  return chain;
}

const OWNER_ID = "owner-A";
const OTHER_USER_ID = "other-user-B";
const URL_BASE = `http://localhost:3000/api/salons/${TEST_IDS.SALON_UUID}/modules`;

import { GET as getModules, PUT as putModules } from "@/app/api/salons/[id]/modules/route";

// -------------------------------------------------------
// Tests
// -------------------------------------------------------

describe("/api/salons/[id]/modules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockValidateBody.mockReturnValue(null);
  });

  it("GET zwraca defaults (wszystko false) dla pustego settingsJson", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
    mockDbSelect.mockReturnValue(
      chainMock([{ id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: {} }])
    );

    const response = await getModules(
      createMockRequest(URL_BASE),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual(DEFAULT_MODULES);
  });

  it("GET zwraca 403 dla zalogowanego NIE-wlasciciela", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OTHER_USER_ID } });
    mockDbSelect.mockReturnValue(
      chainMock([{ id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: {} }])
    );

    const response = await getModules(
      createMockRequest(URL_BASE),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(403);
    expect(body.success).toBe(false);
    expect(body.error).toContain("uprawnień");
  });

  it("PUT zapisuje przelaczalne klucze i ignoruje hardOff/nieznane", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
    mockDbSelect.mockReturnValue(
      chainMock([{ id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: {} }])
    );
    const updateChain = chainMock([{ id: TEST_IDS.SALON_UUID }]);
    mockDbUpdate.mockReturnValue(updateChain);

    const response = await putModules(
      createMockRequest(URL_BASE, {
        method: "PUT",
        body: {
          modules: {
            products: true, // przelaczalny => zapisany
            loyalty: true, // hardOff => ignorowany
            notAModule: true, // nieznany => ignorowany
          },
        },
      }),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);

    // Do settingsJson.modules trafil TYLKO przelaczalny klucz — jako wartosc
    // jsonb_set na kluczu `modules` (SQL renderowany sprawdza
    // salon-settings-atomic-write.test.ts; tu drizzle-orm jest zmockowany).
    expect(updateChain.set).toHaveBeenCalledTimes(1);
    const setArg = updateChain.set!.mock.calls[0]![0] as {
      settingsJson: { type: string; args: unknown[] };
    };
    expect(Object.keys(setArg)).toEqual(["settingsJson"]);
    expect(setArg.settingsJson.type).toBe("sql");
    expect(setArg.settingsJson.args).toContain(JSON.stringify({ products: true }));

    // Odpowiedz zwraca rozwiazany stan: products wlaczony, hardOff nadal false.
    const data = body.data as Record<string, boolean>;
    expect(data.products).toBe(true);
    expect(data.loyalty).toBe(false);
    expect(data.notAModule).toBeUndefined();
  });

  it("PUT z aiVisitSummary (w modules i obok) nie zmienia opcji podsumowania wizyty", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
    mockDbSelect.mockReturnValue(
      chainMock([{ id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: {} }])
    );
    const updateChain = chainMock([{ id: TEST_IDS.SALON_UUID }]);
    mockDbUpdate.mockReturnValue(updateChain);

    const response = await putModules(
      createMockRequest(URL_BASE, {
        method: "PUT",
        body: {
          modules: { products: true, aiVisitSummary: true },
          aiVisitSummary: { enabled: true, noticeVersion: "2026-11-29" },
        },
      }),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    // Zapis tylko klucza `modules` (jsonb_set na '{modules}'), bez opcji.
    expect(updateChain.set).toHaveBeenCalledTimes(1);
    const setArg = updateChain.set!.mock.calls[0]![0] as {
      settingsJson: { type: string; args: unknown[] };
    };
    const [strings, ...values] = setArg.settingsJson.args as [readonly string[], ...unknown[]];
    expect(strings.join("?")).toContain("'{modules}'");
    expect(strings.join("?")).not.toContain("aiVisitSummary");
    expect(values).toContain(JSON.stringify({ products: true }));
    expect(JSON.stringify(values)).not.toContain("aiVisitSummary");
    expect((body.data as Record<string, unknown>).aiVisitSummary).toBeUndefined();
  });

  it("PUT zwraca 400 przy zlym body i nie dotyka bazy", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
    mockValidateBody.mockReturnValue({
      success: false,
      error: "Nieprawidlowe dane",
    });

    const response = await putModules(
      createMockRequest(URL_BASE, {
        method: "PUT",
        body: { modules: "not-an-object" },
      }),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(mockDbSelect).not.toHaveBeenCalled();
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("PUT zwraca 404, gdy salon nie istnieje", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
    mockDbSelect.mockReturnValue(chainMock([]));

    const response = await putModules(
      createMockRequest(URL_BASE, {
        method: "PUT",
        body: { modules: { products: true } },
      }),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("PUT zwraca 403 dla NIE-wlasciciela i nie wykonuje update", async () => {
    mockRequireAuth.mockResolvedValue({ user: { id: OTHER_USER_ID } });
    mockDbSelect.mockReturnValue(
      chainMock([{ id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: {} }])
    );

    const response = await putModules(
      createMockRequest(URL_BASE, {
        method: "PUT",
        body: { modules: { products: true } },
      }),
      createRouteParams(TEST_IDS.SALON_UUID)
    );
    const { status, body } = await parseResponse(response);

    expect(status).toBe(403);
    expect(body.success).toBe(false);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  describe("Bony podarunkowe: włączenie wymaga danych sprzedawcy", () => {
    // NIP fikcyjny z poprawną sumą kontrolną.
    const SELLER = { name: "Salon A", address: "ul. Testowa 1, 00-001 Warszawa", email: "salon@example.invalid" };
    const VALID_NIP = "1234563218";
    const LEGAL_NAME = "Anna Testowa Salon A";
    const putVouchers = (enabled: boolean) =>
      putModules(
        createMockRequest(URL_BASE, { method: "PUT", body: { modules: { giftVouchers: enabled } } }),
        createRouteParams(TEST_IDS.SALON_UUID)
      );
    const salonRow = (over: Record<string, unknown>) => [
      { id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: {}, ...SELLER, ...over },
    ];

    it("moduł domyślnie wyłączony i niezależny od zadatków", () => {
      expect(DEFAULT_MODULES.giftVouchers).toBe(false);
    });

    it("400 z listą braków (nazwa, pełna nazwa firmy, adres, NIP, e-mail), bez zapisu", async () => {
      mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
      mockDbSelect.mockReturnValue(chainMock(salonRow({ name: " ", address: null, email: "bez-maila" })));

      const { status, body } = await parseResponse(await putVouchers(true));

      expect(status).toBe(400);
      expect(body.success).toBe(false);
      expect(body.code).toBe("VOUCHER_SELLER_DATA_MISSING");
      expect(body.missing).toEqual(["name", "legalName", "address", "nip", "email"]);
      expect(body.error).toContain("NIP");
      expect(mockDbUpdate).not.toHaveBeenCalled();
    });

    it("400 przy niepoprawnym NIP w ustawieniach (zła suma kontrolna)", async () => {
      mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
      mockDbSelect.mockReturnValue(chainMock(salonRow({ settingsJson: { nip: "1234563217", sellerLegalName: LEGAL_NAME } })));

      const { status, body } = await parseResponse(await putVouchers(true));

      expect(status).toBe(400);
      expect(body.missing).toEqual(["nip"]);
      expect(mockDbUpdate).not.toHaveBeenCalled();
    });

    it("200 przy komplecie danych: moduł włączony", async () => {
      mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
      mockDbSelect.mockReturnValue(chainMock(salonRow({ settingsJson: { nip: VALID_NIP, sellerLegalName: LEGAL_NAME } })));
      mockDbUpdate.mockReturnValue(chainMock([{ id: TEST_IDS.SALON_UUID }]));

      const { status, body } = await parseResponse(await putVouchers(true));

      expect(status).toBe(200);
      expect((body.data as Record<string, boolean>).giftVouchers).toBe(true);
      expect(mockDbUpdate).toHaveBeenCalledTimes(1);
    });

    it("400 bez pełnej nazwy firmy (nazwa salonu jej nie zastępuje), bez zapisu", async () => {
      mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
      mockDbSelect.mockReturnValue(chainMock(salonRow({ settingsJson: { nip: VALID_NIP } })));

      const { status, body } = await parseResponse(await putVouchers(true));

      expect(status).toBe(400);
      expect(body.code).toBe("VOUCHER_SELLER_DATA_MISSING");
      expect(body.missing).toEqual(["legalName"]);
      expect(body.error).toContain("pełna nazwa firmy");
      expect(mockDbUpdate).not.toHaveBeenCalled();
    });

    it("200 przy wyłączeniu i przy ponownym zapisie włączonego modułu, nawet bez danych", async () => {
      mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
      mockDbUpdate.mockReturnValue(chainMock([{ id: TEST_IDS.SALON_UUID }]));
      const enabledNoData = salonRow({ settingsJson: { modules: { giftVouchers: true } }, address: null });

      mockDbSelect.mockReturnValue(chainMock(enabledNoData));
      expect((await putVouchers(false)).status).toBe(200);
      mockDbSelect.mockReturnValue(chainMock(enabledNoData));
      expect((await putVouchers(true)).status).toBe(200);
    });

    it("inne moduły zapisują się bez danych sprzedawcy", async () => {
      mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
      mockDbSelect.mockReturnValue(chainMock(salonRow({ address: null })));
      mockDbUpdate.mockReturnValue(chainMock([{ id: TEST_IDS.SALON_UUID }]));

      const response = await putModules(
        createMockRequest(URL_BASE, { method: "PUT", body: { modules: { products: true } } }),
        createRouteParams(TEST_IDS.SALON_UUID)
      );
      expect(response.status).toBe(200);
    });
  });
});