/**
 * Ustawienia → Moduły według planu: `PUT /api/salons/[id]/modules`.
 *
 * Włączenie modułu planu Pro (magazyn, rabaty, raporty zaawansowane) na
 * Basic → 403 `PLAN_UPGRADE_REQUIRED`, nic nie zapisane. Wyłączenie i ponowny
 * zapis modułu już włączonego (np. z okresu próbnego) przechodzą — inaczej
 * salon Basic nie zapisałby żadnej innej zmiany. Pro i okres próbny włączają
 * moduły jak dziś; przy wyłączonym przełączniku planów każdy salon jak dziś.
 *
 * Przełącznik `PLAN_TIERS_ENFORCED` podmienia atrapa modułu; stan dostępu
 * salonu podaje atrapa `readSalonWriteAccess` (setup.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import type { SalonAccess } from "@/lib/subscription-predicates";
import { createMockRequest, createRouteParams, parseResponse, TEST_IDS } from "./helpers";

const planTiers = vi.hoisted(() => ({ enforced: true }));
vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return planTiers.enforced;
    },
  };
});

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
const URL_BASE = `http://localhost:3000/api/salons/${TEST_IDS.SALON_UUID}/modules`;


const UNTIL = new Date("2099-01-01T00:00:00.000Z");
const BASIC: SalonAccess = { state: "active", mode: "full", planSlug: "basic", until: UNTIL, pilot: false };
const PRO: SalonAccess = { state: "active", mode: "full", planSlug: "pro", until: UNTIL, pilot: false };
const TRIAL: SalonAccess = { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL, pilot: false };

import { PUT as putModules } from "@/app/api/salons/[id]/modules/route";

function givenSalon(access: SalonAccess, savedModules: Record<string, boolean> = {}) {
  vi.mocked(readSalonWriteAccess).mockResolvedValue(access);
  mockRequireAuth.mockResolvedValue({ user: { id: OWNER_ID } });
  mockDbSelect.mockReturnValue(
    chainMock([{ id: TEST_IDS.SALON_UUID, ownerId: OWNER_ID, settingsJson: { modules: savedModules } }])
  );
  const updateChain = chainMock([{ id: TEST_IDS.SALON_UUID }]);
  mockDbUpdate.mockReturnValue(updateChain);
  return updateChain;
}

async function put(modules: Record<string, boolean>) {
  const response = await putModules(
    createMockRequest(URL_BASE, { method: "PUT", body: { modules } }),
    createRouteParams(TEST_IDS.SALON_UUID)
  );
  return parseResponse(response);
}

describe("PUT /api/salons/[id]/modules — moduły planu Pro", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    planTiers.enforced = true;
    mockValidateBody.mockReturnValue(null);
  });

  it.each([
    ["products", "inventory", "Magazyn"],
    ["promotions", "promotions", "Rabaty i kody rabatowe"],
    ["reportsAdvanced", "reportsAdvanced", "Raporty zaawansowane"],
  ])("Basic włącza %s → 403 PLAN_UPGRADE_REQUIRED, nic nie zapisane", async (key, feature, label) => {
    const updateChain = givenSalon(BASIC);

    const { status, body } = await put({ [key]: true });

    expect(status).toBe(403);
    expect(body).toMatchObject({ success: false, code: "PLAN_UPGRADE_REQUIRED", feature });
    expect(body.error).toContain(label);
    expect(body.error).toContain("planie Pro");
    expect(updateChain.set).not.toHaveBeenCalled();
  });

  it("Basic wyłącza moduł Pro (włączony z okresu próbnego) → 200 i zapis", async () => {
    const updateChain = givenSalon(BASIC, { products: true });

    const { status, body } = await put({ products: false });

    expect(status).toBe(200);
    expect((body.data as Record<string, boolean>).products).toBe(false);
    expect(updateChain.set).toHaveBeenCalledTimes(1);
  });

  it("Basic zapisuje inną zmianę przy module Pro już włączonym → 200 (to nie jest włączenie)", async () => {
    const updateChain = givenSalon(BASIC, { products: true });

    const { status } = await put({ products: true, waitingList: true });

    expect(status).toBe(200);
    expect(updateChain.set).toHaveBeenCalledTimes(1);
  });

  it("Basic włącza moduł bez planu (lista oczekujących) → 200", async () => {
    givenSalon(BASIC);
    const { status } = await put({ waitingList: true });
    expect(status).toBe(200);
  });

  it("Basic: odmowa także, gdy w jednym żądaniu wyłącza jeden moduł Pro i włącza drugi", async () => {
    const updateChain = givenSalon(BASIC, { products: true });
    const { status } = await put({ products: false, promotions: true });
    expect(status).toBe(403);
    expect(updateChain.set).not.toHaveBeenCalled();
  });

  it.each([
    ["Pro", PRO],
    ["okres próbny", TRIAL],
  ])("%s włącza wszystkie moduły Pro → 200", async (_name, access) => {
    const updateChain = givenSalon(access);
    const { status, body } = await put({ products: true, promotions: true, reportsAdvanced: true });
    expect(status).toBe(200);
    expect(body.data).toMatchObject({ products: true, promotions: true, reportsAdvanced: true });
    expect(updateChain.set).toHaveBeenCalledTimes(1);
  });

  it("przełącznik planów wyłączony: Basic włącza magazyn jak dziś → 200", async () => {
    planTiers.enforced = false;
    givenSalon(BASIC);
    const { status } = await put({ products: true });
    expect(status).toBe(200);
  });

  it("tylko do odczytu ma pierwszeństwo przed planem → 403 SALON_READ_ONLY", async () => {
    const { requireWritableSalon } = await import("@/lib/salon-write-access");
    vi.mocked(requireWritableSalon).mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: "SALON_READ_ONLY", error: "tylko odczyt" }), { status: 403 }) as never
    );
    const updateChain = givenSalon(BASIC);
    const { status, body } = await put({ products: true });
    expect(status).toBe(403);
    expect(body.code).toBe("SALON_READ_ONLY");
    expect(updateChain.set).not.toHaveBeenCalled();
  });
});
