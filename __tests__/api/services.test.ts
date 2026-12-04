/**
 * Integration tests for /api/services endpoints.
 *
 * Tests cover:
 * - GET /api/services (list with filtering)
 * - POST /api/services (create with validation)
 * - GET /api/services/[id] (single service with variants)
 * - PUT /api/services/[id] (update)
 * - DELETE /api/services/[id] (delete with cascade)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createMockRequest,
  createRouteParams,
  parseResponse,
  makeService,
  TEST_IDS,
} from "./helpers";

// -------------------------------------------------------
// Mocks
// -------------------------------------------------------

const mockDbSelect = vi.fn();
const mockDbInsert = vi.fn();
const mockDbUpdate = vi.fn();
const mockDbDelete = vi.fn();

// `tx` deleguje do tych samych mocków co `db` — warstwa repo (forSalon) otwiera
// db.transaction() i woła tx.select/update/delete/insert + tx.execute (SET LOCAL).
const mockTx = {
  select: (...args: unknown[]) => mockDbSelect(...args),
  insert: (...args: unknown[]) => mockDbInsert(...args),
  update: (...args: unknown[]) => mockDbUpdate(...args),
  delete: (...args: unknown[]) => mockDbDelete(...args),
  execute: vi.fn().mockResolvedValue(undefined),
};

vi.mock("@/lib/db", () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    insert: (...args: unknown[]) => mockDbInsert(...args),
    update: (...args: unknown[]) => mockDbUpdate(...args),
    delete: (...args: unknown[]) => mockDbDelete(...args),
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
  return {
    services: createTable("services"),
    serviceCategories: createTable("serviceCategories"),
    serviceVariants: createTable("serviceVariants"),
    employees: createTable("employees"),
    employeeServices: createTable("employeeServices"),
  };
});

vi.mock("drizzle-orm", () => {
  const sql = Object.assign(
    vi.fn((...args: unknown[]) => ({ type: "sql", args })),
    { raw: vi.fn((s: string) => ({ type: "sql.raw", s })) }
  );
  return {
    eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
    // `and` is required since the P0-A tenant-isolation fix scopes the [id]
    // queries with `and(eq(id), eq(salonId))`. Without it the route throws -> 500.
    and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
    ne: vi.fn((...args: unknown[]) => ({ type: "ne", args })),
    inArray: vi.fn((...args: unknown[]) => ({ type: "inArray", args })),
    notInArray: vi.fn((...args: unknown[]) => ({ type: "notInArray", args })),
    isNull: vi.fn((...args: unknown[]) => ({ type: "isNull", args })),
    sql,
  };
});

vi.mock("@/lib/validations", () => ({
  isValidUuid: vi.fn((id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)),
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: vi.fn().mockResolvedValue({
    session: { user: { id: "test-user-id", email: "test@test.com", name: "Test User" } },
    user: { id: "test-user-id", email: "test@test.com", name: "Test User" },
  }),
  isAuthError: vi.fn().mockReturnValue(false),
}));

// Tenant isolation (P0-A): scoped routes resolve the salon from the session.
// Faza 3 (role): fallback salonu w GET listy przeszedł na getSalonContext.
// Domyślnie właściciel — scenariusze właścicielskie przechodzą bez zmian.
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: vi.fn().mockResolvedValue({
    salonId: TEST_IDS.SALON_UUID,
    role: "owner",
    employeeId: null,
    userId: "user-1",
  }),
  hasFeatureAccess: vi.fn(async (ctx: { role: string }) => ctx.role === "owner"),
  // P1: POST przeszedł na requireSalonStaff — izolację salonu testuje
  // services-tenant.test.ts (prawdziwa bramka); tu właściciel salonu testowego.
  requireSalonStaff: vi.fn(async () => ({
    ctx: { salonId: TEST_IDS.SALON_UUID, role: "owner", employeeId: null, userId: "user-1" },
  })),
}));

vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: vi.fn().mockResolvedValue(TEST_IDS.SALON_UUID),
  getUserSalon: vi.fn().mockResolvedValue({ id: TEST_IDS.SALON_UUID }),
}));

// -------------------------------------------------------
// Chain builder
// -------------------------------------------------------

function chainMock(result: unknown[] = []) {
  const chain: Record<string, ReturnType<typeof vi.fn>> = {};
  const methods = [
    "select", "from", "where", "leftJoin", "innerJoin",
    "limit", "orderBy", "groupBy",
    "insert", "values", "update", "set", "delete",
    "returning",
  ];
  for (const method of methods) {
    chain[method] = vi.fn().mockReturnValue(chain);
  }
  (chain as Record<string, unknown>).then = (resolve: (val: unknown[]) => unknown) => resolve(result);
  return chain;
}

// -------------------------------------------------------
// Import route handlers
// -------------------------------------------------------

import {
  GET as getService,
  PUT as updateService,
  DELETE as deleteService,
} from "@/app/api/services/[id]/route";
import { GET as listServices, POST as createService } from "@/app/api/services/route";

// Mocked tenant resolver — flip it to simulate "no salon" / wrong tenant.
import { getUserSalonId } from "@/lib/get-user-salon";
import { requireSalonStaff } from "@/lib/salon-context";
const mockGetUserSalonId = vi.mocked(getUserSalonId);
const mockRequireSalonStaff = vi.mocked(requireSalonStaff);

// -------------------------------------------------------
// Tests
// -------------------------------------------------------

describe("GET /api/services", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 200 with services list", async () => {
    const service = makeService();
    mockDbSelect.mockReturnValue(chainMock([{ service, category: null }]));

    const request = createMockRequest(
      `http://localhost:3000/api/services?salonId=${TEST_IDS.SALON_UUID}`
    );
    const response = await listServices(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
    expect(body.count).toBe(1);
    expect((body as any).data[0].name).toBe("Strzyzenie");
  });

  it("does not allow browser HTTP caching (read-after-write w panelu)", async () => {
    // UAT B-6: Cache-Control max-age powodowal, ze refetch listy po POST
    // dostawal stara odpowiedz z cache przegladarki (lista o 1 w tyle)
    const service = makeService();
    mockDbSelect.mockReturnValue(chainMock([{ service, category: null }]));

    const request = createMockRequest(
      `http://localhost:3000/api/services?salonId=${TEST_IDS.SALON_UUID}`
    );
    const response = await listServices(request);

    const cacheControl = response.headers.get("Cache-Control");
    expect(cacheControl ?? "").not.toMatch(/max-age=(?!0\b)\d+/);
    expect(cacheControl ?? "").not.toContain("stale-while-revalidate");
  });

  it("should return 200 with empty list", async () => {
    mockDbSelect.mockReturnValue(chainMock([]));

    const request = createMockRequest("http://localhost:3000/api/services");
    const response = await listServices(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(0);
  });

  it("should return 500 when database throws", async () => {
    const errorChain: Record<string, unknown> = {};
    const methods = ["select", "from", "where", "leftJoin"];
    for (const m of methods) {
      (errorChain as Record<string, ReturnType<typeof vi.fn>>)[m] = vi.fn().mockReturnValue(errorChain);
    }
    errorChain.then = (_: unknown, reject: (err: Error) => void) => reject(new Error("DB error"));
    mockDbSelect.mockReturnValue(errorChain);

    const request = createMockRequest("http://localhost:3000/api/services");
    const response = await listServices(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(500);
    expect(body.success).toBe(false);
  });
});

describe("POST /api/services", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 201 when creating a valid service", async () => {
    const newService = makeService();
    mockDbInsert.mockReturnValue(chainMock([newService]));
    // Zapytanie o jedynego pracownika salonu: brak pracowników => bez przypisania.
    mockDbSelect.mockReturnValue(chainMock([]));

    const request = createMockRequest("http://localhost:3000/api/services", {
      method: "POST",
      body: {
        salonId: TEST_IDS.SALON_UUID,
        name: "Strzyzenie",
        basePrice: 100,
        baseDuration: 60,
      },
    });

    const response = await createService(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();
  });

  it("should return 400 when required fields are missing", async () => {
    const request = createMockRequest("http://localhost:3000/api/services", {
      method: "POST",
      body: {
        // Missing salonId, name, basePrice, baseDuration
      },
    });

    const response = await createService(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toBe("Validation failed");
    expect(body.details).toBeDefined();
  });

  it("should return 400 for negative price", async () => {
    const request = createMockRequest("http://localhost:3000/api/services", {
      method: "POST",
      body: {
        salonId: TEST_IDS.SALON_UUID,
        name: "Strzyzenie",
        basePrice: -10,
        baseDuration: 60,
      },
    });

    const response = await createService(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
  });

  it("should return 400 for zero duration", async () => {
    const request = createMockRequest("http://localhost:3000/api/services", {
      method: "POST",
      body: {
        salonId: TEST_IDS.SALON_UUID,
        name: "Strzyzenie",
        basePrice: 100,
        baseDuration: 0,
      },
    });

    const response = await createService(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
  });
});

describe("GET /api/services/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 200 with service details and variants", async () => {
    const service = makeService();
    // First select: service with category
    // Second select: variants
    mockDbSelect
      .mockReturnValueOnce(chainMock([{ service, category: null }]))
      .mockReturnValueOnce(chainMock([
        { id: "variant-1", serviceId: TEST_IDS.SERVICE_UUID, name: "Krotkie", priceModifier: "-20", durationModifier: -15 },
      ]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await getService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect((body as any).data.name).toBe("Strzyzenie");
    expect((body as any).data.variants).toHaveLength(1);
  });

  it("should return 400 for invalid UUID format", async () => {
    const request = createMockRequest("http://localhost:3000/api/services/bad-id");
    const params = createRouteParams("bad-id");
    const response = await getService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toContain("Invalid service ID format");
  });

  it("should return 404 when service not found", async () => {
    mockDbSelect.mockReturnValue(chainMock([]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await getService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error).toContain("not found");
  });

  it("should return 500 when database throws", async () => {
    const errorChain: Record<string, unknown> = {};
    const methods = ["select", "from", "where", "leftJoin"];
    for (const m of methods) {
      (errorChain as Record<string, ReturnType<typeof vi.fn>>)[m] = vi.fn().mockReturnValue(errorChain);
    }
    errorChain.then = (_: unknown, reject: (err: Error) => void) => reject(new Error("DB error"));
    mockDbSelect.mockReturnValue(errorChain);

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await getService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain("Failed to fetch service");
  });
});

describe("PUT /api/services/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 200 when updating a service", async () => {
    const updated = makeService({ name: "Updated Service" });
    mockDbUpdate.mockReturnValue(chainMock([updated]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
      method: "PUT",
      body: { name: "Updated Service" },
    });
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await updateService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect((body as any).data.name).toBe("Updated Service");
  });

  it("should return 400 for invalid UUID format", async () => {
    const request = createMockRequest("http://localhost:3000/api/services/bad-id", {
      method: "PUT",
      body: { name: "X" },
    });
    const params = createRouteParams("bad-id");
    const response = await updateService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
  });

  it("should return 404 when service not found for update", async () => {
    mockDbUpdate.mockReturnValue(chainMock([]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
      method: "PUT",
      body: { name: "X" },
    });
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await updateService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
  });

  it("should return 200 when updating with all fields", async () => {
    const categoryUuid = "77777777-7777-7777-7777-777777777777";
    const updated = makeService({
      name: "Full Update",
      description: "A full description",
      basePrice: "200.00",
      baseDuration: 90,
      isActive: false,
      categoryId: categoryUuid,
      // Zadatek wyłączony (isDepositEnabled): pełna aktualizacja z false;
      // true daje 409 — blok „zadatek wyłączony” niżej.
      depositRequired: false,
      depositPercentage: 30,
    });
    mockDbUpdate.mockReturnValue(chainMock([updated]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
      method: "PUT",
      body: {
        name: "Full Update",
        description: "A full description",
        basePrice: 200,
        baseDuration: "90",
        isActive: false,
        categoryId: categoryUuid,
        depositRequired: false,
        depositPercentage: "30",
      },
    });
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await updateService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect((body as any).data.name).toBe("Full Update");
    expect((body as any).data.description).toBe("A full description");
    expect((body as any).data.baseDuration).toBe(90);
    expect((body as any).data.isActive).toBe(false);
    expect((body as any).data.categoryId).toBe(categoryUuid);
    expect((body as any).data.depositRequired).toBe(false);
    expect((body as any).data.depositPercentage).toBe(30);
  });

  it.each([[-100], ["-100"], ["NaN"], ["Infinity"], ["abc"], [""], [null], [100000000]])(
    "basePrice %j → 400 bez zapisu",
    async (basePrice) => {
      const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
        method: "PUT",
        body: { basePrice },
      });
      const response = await updateService(request, createRouteParams(TEST_IDS.SERVICE_UUID));
      const { status, body } = await parseResponse(response);

      expect(status).toBe(400);
      expect(body.success).toBe(false);
      expect((body as any).details.basePrice).toEqual(expect.any(String));
      expect(mockDbUpdate).not.toHaveBeenCalled();
    }
  );

  it.each([[0], ["0"], ["149.99"]])("basePrice %j → 200", async (basePrice) => {
    mockDbUpdate.mockReturnValue(chainMock([makeService({ basePrice: "0.00" })]));
    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
      method: "PUT",
      body: { basePrice },
    });
    const response = await updateService(request, createRouteParams(TEST_IDS.SERVICE_UUID));

    expect(response.status).toBe(200);
  });

  it("should return 500 when database throws on update", async () => {
    const errorChain: Record<string, unknown> = {};
    const methods = ["update", "set", "where", "returning"];
    for (const m of methods) {
      (errorChain as Record<string, ReturnType<typeof vi.fn>>)[m] = vi.fn().mockReturnValue(errorChain);
    }
    errorChain.then = (_: unknown, reject: (err: Error) => void) => reject(new Error("DB update error"));
    mockDbUpdate.mockReturnValue(errorChain);

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
      method: "PUT",
      body: { name: "X" },
    });
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await updateService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain("Failed to update service");
  });
});

// Zadatek wyłączony (isDepositEnabled = false): usługa nie dostaje wymogu
// zadatku; wyłączenie i zapis bez pola przechodzą.
describe("PUT /api/services/[id] — zadatek wyłączony", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserSalonId.mockResolvedValue(TEST_IDS.SALON_UUID);
  });

  function put(body: Record<string, unknown>, id: string = TEST_IDS.SERVICE_UUID) {
    return updateService(
      createMockRequest(`http://localhost:3000/api/services/${id}`, { method: "PUT", body }),
      createRouteParams(id)
    );
  }

  function setArg(chain: Record<string, unknown>) {
    return (chain.set as ReturnType<typeof vi.fn>).mock.calls[0]![0];
  }

  it("depositRequired: true → 409 DEPOSITS_DISABLED z polskim komunikatem, bez UPDATE", async () => {
    const { status, body } = await parseResponse(await put({ depositRequired: true, depositPercentage: 30 }));

    expect(status).toBe(409);
    expect(body).toEqual({
      success: false,
      code: "DEPOSITS_DISABLED",
      error: "Zadatki są obecnie wyłączone. Wizyty rezerwuje się bez zadatku.",
    });
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("depositRequired: true razem z innymi polami → 409, żadne pole nie jest zapisane", async () => {
    const { status } = await parseResponse(await put({ name: "Nowa nazwa", depositRequired: true }));

    expect(status).toBe(409);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("depositRequired: false → 200, wyłączenie zapisane", async () => {
    const chain = chainMock([makeService({ depositRequired: false })]);
    mockDbUpdate.mockReturnValue(chain);

    const { status, body } = await parseResponse(await put({ depositRequired: false }));

    expect(status).toBe(200);
    expect((body as any).data.depositRequired).toBe(false);
    expect(setArg(chain)).toEqual({ depositRequired: false });
  });

  it("brak pola depositRequired → 200, pole nie trafia do UPDATE", async () => {
    const chain = chainMock([makeService({ name: "Bez zadatku" })]);
    mockDbUpdate.mockReturnValue(chain);

    const { status } = await parseResponse(await put({ name: "Bez zadatku", depositPercentage: 20 }));

    expect(status).toBe(200);
    expect(setArg(chain)).not.toHaveProperty("depositRequired");
  });

  it("depositRequired jako napis \"true\" → 400 walidacji (nie 409), bez UPDATE", async () => {
    const { status, body } = await parseResponse(await put({ depositRequired: "true" }));

    expect(status).toBe(400);
    expect((body as any).code).not.toBe("DEPOSITS_DISABLED");
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("zły UUID z depositRequired: true → 400 (format sprawdzany pierwszy)", async () => {
    const { status } = await parseResponse(await put({ depositRequired: true }, "bad-id"));

    expect(status).toBe(400);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("konto bez salonu z depositRequired: true → 404, bez UPDATE", async () => {
    mockGetUserSalonId.mockResolvedValue(null);

    const { status } = await parseResponse(await put({ depositRequired: true }));

    expect(status).toBe(404);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("bez sesji z depositRequired: true → 401, bez UPDATE", async () => {
    const { requireAuth, isAuthError } = await import("@/lib/auth-middleware");
    const { NextResponse } = await import("next/server");
    vi.mocked(requireAuth).mockResolvedValueOnce(
      NextResponse.json({ success: false, error: "Wymagane logowanie" }, { status: 401 })
    );
    vi.mocked(isAuthError).mockReturnValueOnce(true);

    const { status } = await parseResponse(await put({ depositRequired: true }));

    expect(status).toBe(401);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  // Kolejność kodów: bramka zadatku stoi przed odczytem usługi, więc przy
  // depositRequired: true brak usługi i usługa innego salonu dają 409, nie 404.
  // 409 jest celowo taki sam dla usługi własnej i obcej: odpowiedź nie zdradza,
  // czy usługa o tym id istnieje w innym salonie.
  it.each([
    ["nieistniejąca usługa", "99999999-9999-4999-8999-999999999999"],
    ["usługa innego salonu", TEST_IDS.SERVICE_UUID],
  ])("depositRequired: true, %s → 409 DEPOSITS_DISABLED (nie 404), bez UPDATE", async (_label, id) => {
    // Gdyby trasa doszła do zapisu, UPDATE w obrębie salonu nie znalazłby wiersza (404).
    mockDbUpdate.mockReturnValue(chainMock([]));

    const { status, body } = await parseResponse(await put({ depositRequired: true }, id));

    expect(status).toBe(409);
    expect((body as any).code).toBe("DEPOSITS_DISABLED");
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("depositRequired: true — ta sama odpowiedź 409 dla usługi własnej i obcej", async () => {
    mockDbUpdate.mockReturnValue(chainMock([makeService()]));
    const own = await parseResponse(await put({ depositRequired: true }));

    mockDbUpdate.mockReturnValue(chainMock([]));
    const foreign = await parseResponse(await put({ depositRequired: true }));

    expect(own.status).toBe(409);
    expect(foreign.status).toBe(409);
    expect(foreign.body).toEqual(own.body);
    expect(mockDbUpdate).not.toHaveBeenCalled();
  });

  it("depositRequired: false dla cudzej/nieistniejącej usługi → 404", async () => {
    mockDbUpdate.mockReturnValue(chainMock([]));

    const { status } = await parseResponse(await put({ depositRequired: false }));

    expect(status).toBe(404);
  });

  it("depositRequired: false i błąd bazy → 500", async () => {
    const errorChain = chainMock([]);
    (errorChain as Record<string, unknown>).then = (_: unknown, reject: (err: Error) => void) =>
      reject(new Error("DB update error"));
    mockDbUpdate.mockReturnValue(errorChain);

    const { status, body } = await parseResponse(await put({ depositRequired: false }));

    expect(status).toBe(500);
    expect(body.error).toContain("Failed to update service");
  });
});

describe("DELETE /api/services/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return 200 when deleting a service", async () => {
    const deleted = makeService();
    mockDbDelete.mockReturnValue(chainMock([deleted]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await deleteService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect((body as any).data.id).toBe(TEST_IDS.SERVICE_UUID);
  });

  it("should return 400 for invalid UUID format", async () => {
    const request = createMockRequest("http://localhost:3000/api/services/bad-id");
    const params = createRouteParams("bad-id");
    const response = await deleteService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
  });

  it("should return 404 when service not found for deletion", async () => {
    mockDbDelete.mockReturnValue(chainMock([]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await deleteService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
  });

  it("should return 500 when database throws on delete", async () => {
    const errorChain: Record<string, unknown> = {};
    const methods = ["delete", "where", "returning"];
    for (const m of methods) {
      (errorChain as Record<string, ReturnType<typeof vi.fn>>)[m] = vi.fn().mockReturnValue(errorChain);
    }
    errorChain.then = (_: unknown, reject: (err: Error) => void) => reject(new Error("DB delete error"));
    mockDbDelete.mockReturnValue(errorChain);

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await deleteService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain("Failed to delete service");
  });
});

// =======================================================
// P0-A · Tenant isolation regression (IDOR) — services/[id]
// The salon is derived from the session; a foreign-salon record is invisible
// (scoped WHERE -> empty -> 404), and a caller without a salon never queries.
// =======================================================
describe("P0-A tenant isolation — /api/services/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserSalonId.mockResolvedValue(TEST_IDS.SALON_UUID);
  });

  it("GET returns 404 when the caller has no salon and never queries", async () => {
    mockGetUserSalonId.mockResolvedValue(null);

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await getService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error).toContain("Salon not found");
    expect(mockDbSelect).not.toHaveBeenCalled();
  });

  it("GET returns 404 for a service owned by another salon (foreign record invisible)", async () => {
    mockDbSelect.mockReturnValue(chainMock([]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`);
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await getService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(mockGetUserSalonId).toHaveBeenCalled();
  });

  it("PUT returns 404 for a service owned by another salon (no cross-tenant mutation)", async () => {
    mockDbUpdate.mockReturnValue(chainMock([]));

    const request = createMockRequest(`http://localhost:3000/api/services/${TEST_IDS.SERVICE_UUID}`, {
      method: "PUT",
      body: { name: "X" },
    });
    const params = createRouteParams(TEST_IDS.SERVICE_UUID);
    const response = await updateService(request, params);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(404);
    expect(body.success).toBe(false);
    expect(mockGetUserSalonId).toHaveBeenCalled();
  });
});

// =======================================================
// Faza 3 · Role — GET /api/services dostępny dla pracownika/recepcji
// (podgląd kalendarza wymaga listy usług).
// =======================================================
describe("Faza 3 role — GET /api/services", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("employee czyta listę usług swojego salonu (200, salon z kontekstu)", async () => {
    // #73: GET listy przeszedł z getSalonContext na requireSalonStaff (salon z sesji).
    mockRequireSalonStaff.mockResolvedValueOnce({
      ctx: {
        salonId: TEST_IDS.SALON_UUID,
        role: "employee",
        employeeId: TEST_IDS.EMPLOYEE_UUID,
        userId: "user-emp",
      },
    });
    mockDbSelect.mockReturnValue(chainMock([{ service: makeService(), category: null }]));

    const request = createMockRequest("http://localhost:3000/api/services");
    const response = await listServices(request);
    const { status, body } = await parseResponse(response);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
  });
});
