/**
 * API oferty bonów (PR bony 1a): GET/POST /api/vouchers/definitions,
 * PUT/PATCH /api/vouchers/definitions/[id].
 *
 * Przez prawdziwą bramkę (requireSalonStaff) i prawdziwe forSalon — mockowane krawędzie
 * z salon-staff-harness (sesja, pule bazy) oraz stan modułów i dostęp do zapisu salonu.
 * Rozdzielenie salonów: salon zawsze z sesji (salonId z body ignorowany), zapytania
 * w kontekście RLS salonu z sesji, zapis zawężony do salonu z sesji; definicja innego
 * salonu = 404. Dane fikcyjne.
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH, PUT } from "@/app/api/vouchers/definitions/[id]/route";
import { GET, POST } from "@/app/api/vouchers/definitions/route";
import { SALON_A, SALON_B } from "./salon-staff-harness";
import type { SQL } from "drizzle-orm";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  const state = { failDb: false };
  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) =>
      state.failDb ? Promise.reject(new Error("connection refused")) : m.db.transaction(fn),
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const getSalonModules = vi.fn();
  const requireWritableSalon = vi.fn();
  return { m, state, db, logger, getSalonModules, requireWritableSalon };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: h.getSalonModules }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: h.requireWritableSalon }));

const { m } = h;
const DEF_ID = "11111111-1111-4111-8111-111111111111";
const SERVICE_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-06T10:00:00Z");

const row = (over: Record<string, unknown> = {}) => ({
  id: DEF_ID,
  kind: "amount",
  serviceId: null,
  serviceName: null,
  name: "Bon 200 zł",
  grossAmountGr: 20000,
  vatRate: "23",
  validityMonths: 12,
  isActive: true,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const validBody = { kind: "amount", name: "Bon 200 zł", grossAmountGr: 20000, vatRate: "23", validityMonths: 12 };

const jsonRequest = (method: string, body: unknown, url = "http://localhost/api/vouchers/definitions") =>
  new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
/** Parametry warunku WHERE zapisu (wyrenderowany SQL drizzle). */
const whereParams = (w: unknown): unknown[] => new PgDialect().sqlToQuery(w as SQL).params;

beforeEach(() => {
  m.reset();
  h.state.failDb = false;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
  h.getSalonModules.mockResolvedValue({ giftVouchers: true });
  h.requireWritableSalon.mockResolvedValue(null);
});

describe("GET /api/vouchers/definitions", () => {
  it("200: lista z ceną brutto wpisaną przez salon, VAT i netto z brutto; zapytanie w kontekście salonu z sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([row(), row({ id: "x", kind: "service", serviceId: SERVICE_ID, serviceName: "Strzyżenie", vatRate: "zw", grossAmountGr: 8000 })]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);
    expect(body.data[0].price).toEqual({ netGr: 16260, vatGr: 3740, grossGr: 20000 });
    expect(body.data[1].price).toEqual({ netGr: 8000, vatGr: 0, grossGr: 8000 });
    expect(body.data[1].serviceName).toBe("Strzyżenie");
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
    expect(h.getSalonModules).toHaveBeenCalledWith(SALON_A);
  });

  it("401 bez sesji: bez zapytania", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("403 dla roli %s (tylko właściciel)", async (role) => {
    m.asStaffOf(SALON_A, role);
    expect((await GET()).status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("403 MODULE_DISABLED, gdy moduł bonów wyłączony", async () => {
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    const res = await GET();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("MODULE_DISABLED");
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await GET()).status).toBe(404);
  });

  it("500: błąd bazy — stały komunikat", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: "Nie udało się pobrać bonów" });
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/vouchers/definitions", () => {
  it("201: bon na kwotę zapisany w salonie z sesji (salonId z body ignorowany), autor z sesji", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([{ id: DEF_ID }], [row()]);

    const res = await POST(jsonRequest("POST", { ...validBody, salonId: SALON_B, createdBy: "ktos" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.price.grossGr).toBe(20000);
    expect(m.insertedValues).toEqual([
      expect.objectContaining({ salonId: SALON_A, createdBy: "owner-a", serviceId: null, kind: "amount", isActive: true, grossAmountGr: 20000 }),
    ]);
    // Zapisana jest cena brutto wpisana przez salon; netto nie trafia do definicji.
    expect(m.insertedValues[0]).not.toHaveProperty("netAmountGr");
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("201: bon na usługę — usługa sprawdzona w salonie z sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: SERVICE_ID }], [{ id: DEF_ID }], [row({ kind: "service", serviceId: SERVICE_ID, serviceName: "Strzyżenie" })]);

    const res = await POST(jsonRequest("POST", { ...validBody, kind: "service", serviceId: SERVICE_ID }));
    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([expect.objectContaining({ salonId: SALON_A, serviceId: SERVICE_ID })]);
  });

  it("400: usługa spoza salonu albo nieaktywna — bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    const res = await POST(jsonRequest("POST", { ...validBody, kind: "service", serviceId: SERVICE_ID }));
    expect(res.status).toBe(400);
    expect((await res.json()).details.serviceId).toBeTruthy();
    expect(m.insertedValues).toEqual([]);
  });

  it.each([
    ["ważność 11 miesięcy", { validityMonths: 11 }],
    ["kwota 0", { grossAmountGr: 0 }],
    ["cena ponad 100 000 zł brutto", { grossAmountGr: 10_000_001 }],
    ["sama dawna kwota netto bez ceny brutto", { grossAmountGr: undefined, netAmountGr: 16260 }],
    ["stawka 7%", { vatRate: "7" }],
    ["brak nazwy", { name: "" }],
  ])("400: %s — bez zapisu", async (_n, over) => {
    m.asOwnerOf(SALON_A);
    const res = await POST(jsonRequest("POST", { ...validBody, ...over }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Validation failed");
    expect(m.insertedValues).toEqual([]);
  });

  it("400: niepoprawny JSON", async () => {
    m.asOwnerOf(SALON_A);
    expect((await POST(jsonRequest("POST", "{nie-json"))).status).toBe(400);
  });

  it("401 bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await POST(jsonRequest("POST", validBody))).status).toBe(401);
    expect(m.insertedValues).toEqual([]);
  });

  it("403 dla recepcji — bez zapisu", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    expect((await POST(jsonRequest("POST", validBody))).status).toBe(403);
    expect(m.insertedValues).toEqual([]);
  });

  it("salon tylko do odczytu: odpowiedź bramki zapisu, bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(Response.json({ success: false, code: "SALON_READ_ONLY" }, { status: 402 }));
    expect((await POST(jsonRequest("POST", validBody))).status).toBe(402);
    expect(m.insertedValues).toEqual([]);
  });

  it("500: błąd bazy", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await POST(jsonRequest("POST", validBody));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się zapisać bonu");
  });
});

describe("PUT /api/vouchers/definitions/[id]", () => {
  const url = `http://localhost/api/vouchers/definitions/${DEF_ID}`;

  it("200: edycja zawężona do salonu z sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: DEF_ID }], [row({ grossAmountGr: 10000, vatRate: "8" })]);

    const res = await PUT(jsonRequest("PUT", { ...validBody, grossAmountGr: 10000, vatRate: "8" }, url), params(DEF_ID));
    expect(res.status).toBe(200);
    // Okrągłe 100 zł brutto przy 8%: VAT 7,41 zł, netto 92,59 zł; brutto bez zmian.
    expect((await res.json()).data.price).toEqual({ netGr: 9259, vatGr: 741, grossGr: 10000 });
    expect(m.writes).toHaveLength(1);
    expect(whereParams(m.writes[0]!.where)).toEqual([DEF_ID, SALON_A]);
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("404: definicja innego salonu (salon B edytuje bon A) — zapis zawężony do B, nic nie zmienione", async () => {
    m.asOwnerOf(SALON_B, "owner-b");
    m.txRows.push([]);

    const res = await PUT(jsonRequest("PUT", validBody, url), params(DEF_ID));
    expect(res.status).toBe(404);
    expect(m.rlsSalonIds()).toEqual([SALON_B]);
    expect(whereParams(m.writes[0]!.where)).toEqual([DEF_ID, SALON_B]);
  });

  it("400: id nie-uuid — bez zapytania", async () => {
    m.asOwnerOf(SALON_A);
    expect((await PUT(jsonRequest("PUT", validBody, url), params("abc"))).status).toBe(400);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("400: ważność poniżej 12 miesięcy — bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    expect((await PUT(jsonRequest("PUT", { ...validBody, validityMonths: 6 }, url), params(DEF_ID))).status).toBe(400);
    expect(m.writes).toEqual([]);
  });

  it("401 / 403", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await PUT(jsonRequest("PUT", validBody, url), params(DEF_ID))).status).toBe(401);
    m.reset();
    m.asStaffOf(SALON_A, "employee");
    expect((await PUT(jsonRequest("PUT", validBody, url), params(DEF_ID))).status).toBe(403);
    expect(m.writes).toEqual([]);
  });

  it("500: błąd bazy", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    expect((await PUT(jsonRequest("PUT", validBody, url), params(DEF_ID))).status).toBe(500);
  });
});

describe("PATCH /api/vouchers/definitions/[id] (włącz / wyłącz)", () => {
  const url = `http://localhost/api/vouchers/definitions/${DEF_ID}`;

  it("200: wyłączenie bonu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: DEF_ID }], [row({ isActive: false })]);
    const res = await PATCH(jsonRequest("PATCH", { isActive: false }, url), params(DEF_ID));
    expect(res.status).toBe(200);
    expect((await res.json()).data.isActive).toBe(false);
  });

  it("404: bon innego salonu", async () => {
    m.asOwnerOf(SALON_B, "owner-b");
    m.txRows.push([]);
    expect((await PATCH(jsonRequest("PATCH", { isActive: false }, url), params(DEF_ID))).status).toBe(404);
    expect(m.rlsSalonIds()).toEqual([SALON_B]);
  });

  it("400: isActive nie-boolean", async () => {
    m.asOwnerOf(SALON_A);
    expect((await PATCH(jsonRequest("PATCH", { isActive: "nie" }, url), params(DEF_ID))).status).toBe(400);
    expect(m.writes).toEqual([]);
  });

  it("401 bez sesji — bez zapisu", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await PATCH(jsonRequest("PATCH", { isActive: false }, url), params(DEF_ID))).status).toBe(401);
    expect(m.writes).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("403 dla roli %s — bez zapisu", async (role) => {
    m.asStaffOf(SALON_A, role);
    expect((await PATCH(jsonRequest("PATCH", { isActive: false }, url), params(DEF_ID))).status).toBe(403);
    expect(m.writes).toEqual([]);
  });

  it("400: id nie-uuid — bez zapytania i zapisu", async () => {
    m.asOwnerOf(SALON_A);
    expect((await PATCH(jsonRequest("PATCH", { isActive: false }, url), params("abc"))).status).toBe(400);
    expect(m.rlsSalonIds()).toEqual([]);
    expect(m.writes).toEqual([]);
  });

  it("salon tylko do odczytu: odpowiedź bramki zapisu, bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(Response.json({ success: false, code: "SALON_READ_ONLY" }, { status: 402 }));
    expect((await PATCH(jsonRequest("PATCH", { isActive: false }, url), params(DEF_ID))).status).toBe(402);
    expect(m.writes).toEqual([]);
  });

  it("403 MODULE_DISABLED przy wyłączonym module", async () => {
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    expect((await PATCH(jsonRequest("PATCH", { isActive: true }, url), params(DEF_ID))).status).toBe(403);
    expect(m.writes).toEqual([]);
  });

  it("500: błąd bazy", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    expect((await PATCH(jsonRequest("PATCH", { isActive: true }, url), params(DEF_ID))).status).toBe(500);
  });
});