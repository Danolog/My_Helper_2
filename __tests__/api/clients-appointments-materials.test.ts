/**
 * GET /api/clients/[id]/appointments — materiały z dawnych wizyt w historii
 * klientki: nazwa, kategoria, jednostka i cena produktu, bez bieżącego stanu
 * magazynu (`products.quantity`). Stan magazynu to praca w magazynie (plan Pro),
 * a historia wizyt jest w każdym planie (recenzja PR #868, W2).
 *
 * Atrapa transakcji oddaje wiersz zbudowany z wybranych kolumn: gdy trasa
 * wybiera cały wiersz `products`, w odpowiedzi jest też stan — test czerwony.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockRequest, createRouteParams, parseResponse, TEST_IDS } from "./helpers";
import { products } from "@/lib/schema";

const m = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getUserSalonId: vi.fn(),
  findOne: vi.fn(),
  rawResults: [] as Array<(selection: Record<string, unknown>) => unknown[]>,
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => m.requireAuth(...a),
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: (...a: unknown[]) => m.getUserSalonId(...a) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

/** Łańcuch zapytania: zapamiętuje wybrane kolumny, wynik z kolejnej funkcji w `rawResults`. */
function txFor(next: (selection: Record<string, unknown>) => unknown[]) {
  return {
    select: (selection: Record<string, unknown>) => {
      const rows = next(selection);
      const chain: Record<string, unknown> = {};
      for (const k of ["from", "leftJoin", "where", "orderBy"]) chain[k] = () => chain;
      chain.then = (resolve: (v: unknown[]) => unknown) => resolve(rows);
      return chain;
    },
  };
}

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({
    findOne: (...a: unknown[]) => m.findOne(...a),
    raw: async (fn: (tx: unknown) => unknown) => {
      const next = m.rawResults.shift();
      if (!next) throw new Error("nieoczekiwane zapytanie");
      return fn(txFor(next));
    },
  }),
}));

import { GET } from "@/app/api/clients/[id]/appointments/route";

const PRODUCT_ROW = {
  id: TEST_IDS.PRODUCT_UUID,
  salonId: TEST_IDS.SALON_UUID,
  name: "Farba 6.0",
  category: "farby",
  quantity: "12",
  minQuantity: "5",
  unit: "ml",
  pricePerUnit: "0.50",
};

/** Wiersz produktu taki, jaki dałaby baza dla wybranych kolumn. */
function productFor(selection: unknown): unknown {
  if (selection === products) return { ...PRODUCT_ROW };
  const cols = selection as Record<string, unknown>;
  const byColumn = new Map(Object.entries(products).map(([key, col]) => [col, key]));
  return Object.fromEntries(
    Object.entries(cols).map(([alias, col]) => [alias, PRODUCT_ROW[byColumn.get(col) as keyof typeof PRODUCT_ROW]])
  );
}

const APPOINTMENT = { id: TEST_IDS.APPOINTMENT_UUID, salonId: TEST_IDS.SALON_UUID, clientId: TEST_IDS.CLIENT_UUID };
const MATERIAL = {
  id: "mat-1",
  appointmentId: TEST_IDS.APPOINTMENT_UUID,
  productId: TEST_IDS.PRODUCT_UUID,
  quantityUsed: "3",
  notes: null,
  createdAt: new Date("2026-11-01T10:00:00.000Z"),
};

async function call() {
  const res = await GET(
    createMockRequest(`http://localhost:3000/api/clients/${TEST_IDS.CLIENT_UUID}/appointments`),
    createRouteParams(TEST_IDS.CLIENT_UUID)
  );
  return parseResponse(res);
}

describe("GET /api/clients/[id]/appointments — materiały bez stanu magazynu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.requireAuth.mockResolvedValue({ user: { id: "u1" }, session: {} });
    m.getUserSalonId.mockResolvedValue(TEST_IDS.SALON_UUID);
    m.findOne.mockResolvedValue({ id: TEST_IDS.CLIENT_UUID });
    m.rawResults = [
      () => [{ appointment: APPOINTMENT, employee: null, service: null, treatment: null }],
      (selection) => [{ material: MATERIAL, product: productFor(selection.product) }],
    ];
  });

  it("200: materiał z nazwą, kategorią, jednostką i ceną; bez product.quantity", async () => {
    const { status, body } = await call();

    expect(status).toBe(200);
    const materials = (body as { data: Array<{ materials: Array<{ quantityUsed: string; product: Record<string, unknown> }> }> }).data[0]!
      .materials;
    expect(materials).toHaveLength(1);
    expect(materials[0]!.quantityUsed).toBe("3");
    expect(materials[0]!.product).toEqual({
      id: TEST_IDS.PRODUCT_UUID,
      name: "Farba 6.0",
      category: "farby",
      unit: "ml",
      pricePerUnit: "0.50",
    });
    expect(materials[0]!.product).not.toHaveProperty("quantity");
    expect(JSON.stringify(body)).not.toContain('"12"');
  });

  it("produkt usunięty (brak wiersza) → product: null", async () => {
    m.rawResults[1] = () => [{ material: MATERIAL, product: null }];
    const { status, body } = await call();
    expect(status).toBe(200);
    expect((body as { data: Array<{ materials: Array<{ product: unknown }> }> }).data[0]!.materials[0]!.product).toBeNull();
  });

  it("401 bez sesji", async () => {
    m.requireAuth.mockResolvedValue(Response.json({ error: "Unauthorized" }, { status: 401 }));
    expect((await call()).status).toBe(401);
  });

  it("404, gdy klientka nie należy do salonu", async () => {
    m.findOne.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
  });

  it("500 przy błędzie bazy", async () => {
    m.rawResults = [];
    expect((await call()).status).toBe(500);
  });
});
