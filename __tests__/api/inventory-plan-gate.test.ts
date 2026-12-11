// @vitest-environment node
/**
 * Magazyn w planie Pro: każda trasa magazynu odmawia salonowi w planie Basic
 * (403 `PLAN_UPGRADE_REQUIRED`, funkcja `inventory`) zanim dotknie bazy,
 * a salonowi w planie Pro i w okresie próbnym odpowiada jak dotąd.
 *
 * Przełącznik `PLAN_TIERS_ENFORCED` podmienia atrapa modułu: `true` to stan
 * po wdrożeniu planów, `false` to dzisiejsze zachowanie (bez zmian także dla
 * planu Basic). Stan dostępu salonu daje atrapa `readSalonWriteAccess`, więc
 * zakres liczy prawdziwa bramka (`@/lib/server/plan-gate`).
 *
 * Baza to atrapa łańcucha zapytań: każde zapytanie zwraca kolejny wynik z
 * kolejki `queuedResults` albo jeden „uniwersalny” wiersz z polami, których
 * potrzebują trasy magazynu.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { flags, mockReadAccess, db } = vi.hoisted(() => {
  const db = {
    calls: 0,
    queuedResults: [] as unknown[][],
    defaultRow: {} as Record<string, unknown>,
  };
  return { flags: { enforced: true }, mockReadAccess: vi.fn(), db };
});

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return flags.enforced;
    },
  };
});

vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: (...args: unknown[]) => mockReadAccess(...args),
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
}));

/** Łańcuch zapytania: każda metoda zwraca łańcuch, `await` daje kolejny wynik. */
function chain(): Record<string, unknown> {
  const c: Record<string, unknown> = {};
  for (const m of [
    "select", "from", "where", "leftJoin", "innerJoin", "limit", "orderBy", "groupBy", "offset",
    "insert", "values", "update", "set", "delete", "returning", "onConflictDoNothing", "for",
  ]) {
    c[m] = () => c;
  }
  c.then = (resolve: (rows: unknown[]) => unknown, reject: (e: unknown) => unknown) => {
    db.calls += 1;
    const rows = db.queuedResults.length > 0 ? db.queuedResults.shift()! : [{ ...db.defaultRow }];
    return Promise.resolve(rows).then(resolve, reject);
  };
  return c;
}

vi.mock("@/lib/db", () => {
  const tx = {
    select: () => chain(),
    insert: () => chain(),
    update: () => chain(),
    delete: () => chain(),
    execute: async () => undefined,
    transaction: async (fn: (t: unknown) => unknown) => fn(tx),
  };
  return {
    db: {
      ...tx,
      transaction: async (fn: (t: unknown) => unknown) => {
        db.calls += 1;
        return fn(tx);
      },
    },
  };
});

vi.mock("@/lib/auth-middleware", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/auth-middleware")>()),
  requireAuth: vi.fn(async () => ({
    session: { user: { id: "user-1", email: "owner@example.test", name: "Właściciel" } },
    user: { id: "user-1", email: "owner@example.test", name: "Właściciel" },
  })),
  isAuthError: vi.fn(() => false),
  requireCronSecret: vi.fn(async () => null),
}));

vi.mock("@/lib/salon-context", () => {
  const ctx = { salonId: "11111111-1111-1111-1111-111111111111", role: "owner", employeeId: null, userId: "user-1" };
  return {
    getSalonContext: vi.fn(async () => ctx),
    hasFeatureAccess: vi.fn(async () => true),
    requireSalonStaff: vi.fn(async () => ({ ctx })),
  };
});

vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: vi.fn(async () => "11111111-1111-1111-1111-111111111111"),
  getUserSalon: vi.fn(async () => ({ id: "11111111-1111-1111-1111-111111111111" })),
}));

vi.mock("@/lib/rate-limit", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/rate-limit")>()),
  apiRateLimit: { check: () => ({ success: true, remaining: 99, reset: 0 }) },
}));

import { GET as getAppointmentMaterials, POST as addAppointmentMaterial, DELETE as removeAppointmentMaterial } from "@/app/api/appointments/[id]/materials/route";
import { GET as checkLowStock, POST as notifyLowStock } from "@/app/api/notifications/low-stock/route";
import { GET as getCategory, PUT as updateCategory, DELETE as deleteCategory } from "@/app/api/product-categories/[id]/route";
import { GET as listCategories, POST as createCategory } from "@/app/api/product-categories/route";
import { GET as getProduct, PUT as updateProduct, DELETE as deleteProduct } from "@/app/api/products/[id]/route";
import { GET as getUsageHistory } from "@/app/api/products/[id]/usage-history/route";
import { GET as listProducts, POST as createProduct } from "@/app/api/products/route";
import { GET as getServiceProducts, POST as linkServiceProduct, DELETE as unlinkServiceProduct } from "@/app/api/services/[id]/products/route";
import { PLAN_FEATURE_PRO_ONLY_MESSAGE } from "@/lib/plan-access";
import { SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";
import type { SalonAccess } from "@/lib/subscription-predicates";
import { createMockRequest, parseResponse, TEST_IDS } from "./helpers";

const SALON = TEST_IDS.SALON_UUID;
const PRODUCT = TEST_IDS.PRODUCT_UUID;
const SERVICE = TEST_IDS.SERVICE_UUID;
const APPOINTMENT = TEST_IDS.APPOINTMENT_UUID;
const CATEGORY = TEST_IDS.VALID_UUID;
const MATERIAL = "77777777-7777-7777-7777-777777777777";
const LINK = "88888888-8888-8888-8888-888888888888";
const BASE = "http://localhost:3000/api";
// Trasa alertu niskiego stanu (zadanie systemowe) przyjmuje tylko poprawne UUID (wersja i wariant).
const CRON_SALON = "0b6f3c1e-8d2a-4f7b-9c3e-5a1d2e3f4a5b";
const CRON_PRODUCT = "1c7a4d2f-9e3b-4a8c-8d4f-6b2e3f4a5b6c";
const UNTIL = new Date("2027-01-01T00:00:00.000Z");

const ACCESS = {
  basic: { state: "active", mode: "full", planSlug: "basic", until: null, pilot: false },
  pro: { state: "active", mode: "full", planSlug: "pro", until: null, pilot: false },
  trial: { state: "trialing", mode: "full", planSlug: "basic", until: UNTIL, pilot: false },
  readOnly: { state: "expired", mode: "read_only", planSlug: "basic", until: null, pilot: false },
} satisfies Record<string, SalonAccess>;

/** Wiersz pasujący do każdego zapytania tras magazynu (produkt, kategoria, wizyta, materiał, powiązanie). */
const ROW: Record<string, unknown> = {
  id: PRODUCT,
  salonId: SALON,
  name: "Farba 6.0",
  category: null,
  categoryId: null,
  quantity: "10",
  minQuantity: null,
  unit: "ml",
  pricePerUnit: "1.50",
  productId: PRODUCT,
  serviceId: SERVICE,
  appointmentId: APPOINTMENT,
  quantityUsed: "1",
  defaultQuantity: "1",
  notes: null,
  status: "scheduled",
  productCount: 0,
  count: 0,
  createdAt: new Date("2026-12-01T10:00:00.000Z"),
  updatedAt: new Date("2026-12-01T10:00:00.000Z"),
};

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

type RouteCase = {
  name: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  handler: Handler;
  url: string;
  params?: Record<string, string>;
  body?: unknown;
  /** Wyniki kolejnych zapytań na ścieżce szczęśliwej (reszta: wiersz uniwersalny). */
  results?: unknown[][];
  okStatus: 200 | 201;
};

const asHandler = (h: unknown) => h as Handler;

const ROUTES: RouteCase[] = [
  { name: "GET /api/products", method: "GET", handler: asHandler(listProducts), url: `${BASE}/products`, okStatus: 200 },
  {
    name: "POST /api/products",
    method: "POST",
    handler: asHandler(createProduct),
    url: `${BASE}/products`,
    body: { salonId: SALON, name: "Farba 6.0", quantity: "10" },
    okStatus: 201,
  },
  { name: "GET /api/products/[id]", method: "GET", handler: asHandler(getProduct), url: `${BASE}/products/${PRODUCT}`, params: { id: PRODUCT }, okStatus: 200 },
  {
    name: "PUT /api/products/[id]",
    method: "PUT",
    handler: asHandler(updateProduct),
    url: `${BASE}/products/${PRODUCT}`,
    params: { id: PRODUCT },
    body: { name: "Farba 7.0" },
    okStatus: 200,
  },
  { name: "DELETE /api/products/[id]", method: "DELETE", handler: asHandler(deleteProduct), url: `${BASE}/products/${PRODUCT}`, params: { id: PRODUCT }, okStatus: 200 },
  {
    name: "GET /api/products/[id]/usage-history",
    method: "GET",
    handler: asHandler(getUsageHistory),
    url: `${BASE}/products/${PRODUCT}/usage-history`,
    params: { id: PRODUCT },
    // produkt salonu, historia zużycia pusta
    results: [[ROW], []],
    okStatus: 200,
  },
  { name: "GET /api/product-categories", method: "GET", handler: asHandler(listCategories), url: `${BASE}/product-categories`, okStatus: 200 },
  {
    name: "POST /api/product-categories",
    method: "POST",
    handler: asHandler(createCategory),
    url: `${BASE}/product-categories`,
    body: { salonId: SALON, name: "Farby" },
    results: [[]],
    okStatus: 201,
  },
  {
    name: "GET /api/product-categories/[id]",
    method: "GET",
    handler: asHandler(getCategory),
    url: `${BASE}/product-categories/${CATEGORY}`,
    params: { id: CATEGORY },
    okStatus: 200,
  },
  {
    name: "PUT /api/product-categories/[id]",
    method: "PUT",
    handler: asHandler(updateCategory),
    url: `${BASE}/product-categories/${CATEGORY}`,
    params: { id: CATEGORY },
    // ta sama nazwa: trasa pomija sprawdzenie duplikatu
    body: { name: "Farba 6.0" },
    okStatus: 200,
  },
  {
    name: "DELETE /api/product-categories/[id]",
    method: "DELETE",
    handler: asHandler(deleteCategory),
    url: `${BASE}/product-categories/${CATEGORY}`,
    params: { id: CATEGORY },
    okStatus: 200,
  },
  {
    name: "GET /api/appointments/[id]/materials",
    method: "GET",
    handler: asHandler(getAppointmentMaterials),
    url: `${BASE}/appointments/${APPOINTMENT}/materials`,
    params: { id: APPOINTMENT },
    okStatus: 200,
  },
  {
    name: "POST /api/appointments/[id]/materials",
    method: "POST",
    handler: asHandler(addAppointmentMaterial),
    url: `${BASE}/appointments/${APPOINTMENT}/materials`,
    params: { id: APPOINTMENT },
    body: { productId: PRODUCT, quantityUsed: "1" },
    okStatus: 201,
  },
  {
    name: "DELETE /api/appointments/[id]/materials",
    method: "DELETE",
    handler: asHandler(removeAppointmentMaterial),
    url: `${BASE}/appointments/${APPOINTMENT}/materials?materialId=${MATERIAL}`,
    params: { id: APPOINTMENT },
    okStatus: 200,
  },
  {
    name: "GET /api/services/[id]/products",
    method: "GET",
    handler: asHandler(getServiceProducts),
    url: `${BASE}/services/${SERVICE}/products`,
    params: { id: SERVICE },
    okStatus: 200,
  },
  {
    name: "POST /api/services/[id]/products",
    method: "POST",
    handler: asHandler(linkServiceProduct),
    url: `${BASE}/services/${SERVICE}/products`,
    params: { id: SERVICE },
    body: { productId: PRODUCT, defaultQuantity: "1" },
    // usługa i produkt salonu, produkt jeszcze nieprzypięty
    results: [[ROW], [ROW], []],
    okStatus: 201,
  },
  {
    name: "DELETE /api/services/[id]/products",
    method: "DELETE",
    handler: asHandler(unlinkServiceProduct),
    url: `${BASE}/services/${SERVICE}/products?linkId=${LINK}`,
    params: { id: SERVICE },
    okStatus: 200,
  },
  {
    name: "GET /api/notifications/low-stock",
    method: "GET",
    handler: asHandler(checkLowStock),
    url: `${BASE}/notifications/low-stock?salonId=${CRON_SALON}`,
    okStatus: 200,
  },
  {
    name: "POST /api/notifications/low-stock",
    method: "POST",
    handler: asHandler(notifyLowStock),
    url: `${BASE}/notifications/low-stock`,
    body: { salonId: CRON_SALON, productId: CRON_PRODUCT, productName: "Farba 6.0", quantity: "1", minQuantity: "2" },
    results: [[]],
    okStatus: 200,
  },
];

async function call(route: RouteCase) {
  const request = createMockRequest(route.url, { method: route.method, body: route.body });
  const response = await route.handler(request, { params: Promise.resolve(route.params ?? {}) });
  return parseResponse<Record<string, unknown>>(response);
}

beforeEach(() => {
  flags.enforced = true;
  db.calls = 0;
  db.queuedResults = [];
  db.defaultRow = ROW;
  mockReadAccess.mockReset();
});

describe("trasy magazynu: plan Basic przy włączonym przełączniku", () => {
  it.each(ROUTES.map((r) => [r.name, r] as const))("%s → 403 PLAN_UPGRADE_REQUIRED bez zapytania do bazy", async (_name, route) => {
    mockReadAccess.mockResolvedValue({ ...ACCESS.basic });

    const { status, body } = await call(route);

    expect(status).toBe(403);
    expect(body).toEqual({
      success: false,
      code: "PLAN_UPGRADE_REQUIRED",
      feature: "inventory",
      error: PLAN_FEATURE_PRO_ONLY_MESSAGE,
    });
    expect(db.calls).toBe(0);
  });

  it("odmowa liczy zakres salonu z sesji (odczyt dostępu dla salonu sesji)", async () => {
    mockReadAccess.mockResolvedValue({ ...ACCESS.basic });
    await call(ROUTES[0]!);
    expect(mockReadAccess).toHaveBeenCalledWith(SALON);
  });

  it("błąd odczytu dostępu (unavailable) → 403 PLAN_UPGRADE_REQUIRED (fail-closed)", async () => {
    mockReadAccess.mockResolvedValue({ state: "unavailable", mode: "read_only", planSlug: null, until: null, pilot: false });
    const { status, body } = await call(ROUTES[0]!);
    expect(status).toBe(403);
    expect(body.code).toBe("PLAN_UPGRADE_REQUIRED");
  });
});

describe("trasy magazynu: plan Pro i okres próbny", () => {
  it.each(
    ROUTES.flatMap((r) => (["pro", "trial"] as const).map((scope) => [r.name, scope, r] as const))
  )("%s (%s) → odpowiedź jak dotąd", async (_name, scope, route) => {
    mockReadAccess.mockResolvedValue({ ...ACCESS[scope] });
    db.queuedResults = (route.results ?? []).map((rows) => [...rows]);

    const { status, body } = await call(route);

    expect(status).toBe(route.okStatus);
    expect(body.success).toBe(true);
  });
});

describe("trasy magazynu: przełącznik wyłączony", () => {
  it.each(ROUTES.map((r) => [r.name, r] as const))("%s na planie Basic → odpowiedź jak dotąd", async (_name, route) => {
    flags.enforced = false;
    mockReadAccess.mockResolvedValue({ ...ACCESS.basic });
    db.queuedResults = (route.results ?? []).map((rows) => [...rows]);

    const { status } = await call(route);

    expect(status).toBe(route.okStatus);
  });
});

describe("trasy zapisu magazynu w trybie tylko do odczytu", () => {
  const WRITES = ROUTES.filter((r) => r.method !== "GET" && !r.url.includes("/notifications/"));

  it.each(WRITES.map((r) => [r.name, r] as const))("%s → 403 SALON_READ_ONLY (tryb ma pierwszeństwo przed planem)", async (_name, route) => {
    mockReadAccess.mockResolvedValue({ ...ACCESS.readOnly });

    const { status, body } = await call(route);

    expect(status).toBe(403);
    expect(body.code).toBe(SALON_READ_ONLY_CODE);
    expect(db.calls).toBe(0);
  });
});
