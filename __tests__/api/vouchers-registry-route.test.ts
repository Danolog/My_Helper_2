/**
 * API rejestru bonów (PR bony 2b): GET /api/vouchers/registry (JSON, CSV, XLSX) i GET
 * /api/vouchers/[id] (szczegóły z historią).
 *
 * Przez prawdziwą bramkę (requireSalonStaff, requireVoucherStaff) — krawędzie z salon-staff-harness
 * (sesja, pule bazy) i stan modułów. Funkcje serwera rejestru mockowane (zapytania, izolację salonów
 * i rozjazd salda sprawdza vouchers-registry.pg w CI); eksport (CSV, XLSX) prawdziwy. Tylko
 * właścicielka: recepcja i pracownik 403 (dane kupujących; Ryan, #744). Dane fikcyjne.
 */
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as DETAILS } from "@/app/api/vouchers/[id]/route";
import { GET as REGISTRY } from "@/app/api/vouchers/registry/route";
import { VOUCHER_EXPORT_HEADERS } from "@/lib/vouchers/registry-export";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  return {
    m,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    getSalonModules: vi.fn(),
    listVoucherRegistry: vi.fn(),
    getVoucherDetails: vi.fn(),
  };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: h.getSalonModules }));
vi.mock("@/lib/server/voucher-registry", () => ({
  listVoucherRegistry: h.listVoucherRegistry,
  getVoucherDetails: h.getVoucherDetails,
}));

const { m } = h;
const VOUCHER = "1a2b3c4d-6666-4666-8666-666666666666";
const BOM = String.fromCharCode(0xfeff);

const item = (over: Record<string, unknown> = {}) => ({
  id: VOUCHER,
  reference: "MH-1A2B3C",
  title: "Bon 200 zł",
  kind: "amount",
  serviceName: null,
  state: "partially_used",
  vatKind: "multi_purpose",
  vatRate: "23",
  netValueGr: 16260,
  initialValueGr: 20000,
  balanceGr: 12000,
  redeemedGr: 8000,
  redemptionCount: 1,
  balanceMismatch: false,
  buyerName: "=Anna",
  buyerEmail: "anna@example.invalid",
  buyerEmailIsSalon: false,
  saleChannel: "online",
  seller: null,
  recipientName: "Ola",
  orderedAt: new Date("2026-12-07T09:00:00Z"),
  paymentMarkedAt: new Date("2026-12-07T10:00:00Z"),
  validUntil: new Date("2027-12-07T10:00:00Z"),
  lastRedeemedAt: new Date("2026-12-08T11:30:00Z"),
  ...over,
});

const registry = (query = "") => REGISTRY(new Request(`http://localhost/api/vouchers/registry${query}`));
const details = (id = VOUCHER) =>
  DETAILS(new Request(`http://localhost/api/vouchers/${id}`), { params: Promise.resolve({ id }) });
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  m.reset();
  vi.clearAllMocks();
  h.getSalonModules.mockResolvedValue({ giftVouchers: true });
  h.listVoucherRegistry.mockResolvedValue({ items: [item()], truncated: false });
  h.getVoucherDetails.mockResolvedValue({
    voucher: item(),
    events: [{ kind: "issued", previousValue: null, newValue: "pending_payment", actorKind: "buyer", createdAt: new Date("2026-12-07T09:00:00Z") }],
    redemptions: [{ id: "r-1", amountGr: 8000, redeemedAt: new Date("2026-12-08T11:30:00Z"), appointment: null }],
  });
});

describe("GET /api/vouchers/registry — dostęp", () => {
  it("401 bez sesji; 403 recepcja i pracownik; 403 moduł wyłączony; 404 konto bez salonu; rejestr nieczytany", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await registry()).status).toBe(401);
    m.asStaffOf(SALON_A, "receptionist");
    expect((await registry()).status).toBe(403);
    m.asStaffOf(SALON_A, "employee");
    expect((await registry("?format=csv")).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    const off = await registry();
    expect(off.status).toBe(403);
    expect((await off.json()).code).toBe("MODULE_DISABLED");
    h.getSalonModules.mockResolvedValue({ giftVouchers: true });
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await registry()).status).toBe(404);
    expect(h.listVoucherRegistry).not.toHaveBeenCalled();
  });
});

describe("GET /api/vouchers/registry — JSON i filtr", () => {
  it("200: salon z sesji, filtr domyślnie all; pozycje z rozjazdem i flagą truncated", async () => {
    m.asOwnerOf(SALON_A);
    h.listVoucherRegistry.mockResolvedValueOnce({ items: [item({ balanceMismatch: true })], truncated: true });
    const res = await registry();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.truncated).toBe(true);
    expect(body.data.items[0]).toMatchObject({ id: VOUCHER, state: "partially_used", balanceMismatch: true, redeemedGr: 8000 });
    expect(h.listVoucherRegistry).toHaveBeenCalledWith(SALON_A, "all", { all: false });
  });

  it.each(["pending_payment", "active", "partially_used", "used", "expired", "cancelled"])("200: filtr %s", async (state) => {
    m.asOwnerOf(SALON_A);
    expect((await registry(`?state=${state}`)).status).toBe(200);
    expect(h.listVoucherRegistry).toHaveBeenCalledWith(SALON_A, state, { all: false });
  });

  it("400: nieznany stan albo format, pusty stan; bez odczytu", async () => {
    for (const q of ["?state=sold", "?format=pdf", "?state="]) {
      m.asOwnerOf(SALON_A);
      expect((await registry(q)).status, q).toBe(400);
    }
    expect(h.listVoucherRegistry).not.toHaveBeenCalled();
  });

  it("salonId w adresie nie zmienia salonu: zawsze salon z sesji", async () => {
    m.asOwnerOf(SALON_A);
    expect((await registry("?salonId=00000000-0000-4000-8000-00000000000b")).status).toBe(200);
    expect(h.listVoucherRegistry).toHaveBeenCalledWith(SALON_A, "all", { all: false });
  });

  it("500: błąd bazy — stały komunikat, salon w logu", async () => {
    m.asOwnerOf(SALON_A);
    h.listVoucherRegistry.mockRejectedValueOnce(new Error("connection refused"));
    const res = await registry();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się pobrać rejestru bonów");
    expect(logged()).toContain(SALON_A);
  });
});

describe("GET /api/vouchers/registry — eksport", () => {
  it("CSV: plik do pobrania, BOM, nagłówek, ochrona przed formułą, bez kodu i pełnego id", async () => {
    m.asOwnerOf(SALON_A);
    const res = await registry("?state=partially_used&format=csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="rejestr-bonow-partially-used-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain(VOUCHER_EXPORT_HEADERS.join(","));
    expect(text).toContain("MH-1A2B3C");
    expect(text).toContain("'=Anna");
    expect(text).not.toContain(VOUCHER);
    expect(text.toLowerCase()).not.toContain("code");
    expect(h.listVoucherRegistry).toHaveBeenCalledWith(SALON_A, "partially_used", { all: true });
  });

  // 2001 wierszy przez ExcelJS (zapis i odczyt): pod pokryciem w CI trwa dłużej niż domyślne 5 s.
  it("eksport CSV i XLSX nie ma limitu panelu: wszystkie wiersze z odczytu, a JSON go zachowuje", async () => {
    m.asOwnerOf(SALON_A);
    const many = Array.from({ length: 2001 }, (_, i) => item({ reference: `MH-${String(i).padStart(6, "0")}` }));
    h.listVoucherRegistry.mockResolvedValue({ items: many, truncated: false });
    const csv = await (await registry("?format=csv")).text();
    expect(csv.match(/MH-\d{6}/g)).toHaveLength(2001);
    expect(csv).toContain("MH-002000");
    expect(h.listVoucherRegistry).toHaveBeenLastCalledWith(SALON_A, "all", { all: true });
    const wb = new ExcelJS.Workbook();
    m.asOwnerOf(SALON_A);
    const xres = await registry("?format=xlsx");
    expect(xres.status).toBe(200);
    await wb.xlsx.load(await xres.arrayBuffer());
    expect(wb.getWorksheet("Rejestr bonów")!.rowCount).toBe(2002);
    expect(h.listVoucherRegistry).toHaveBeenLastCalledWith(SALON_A, "all", { all: true });
    m.asOwnerOf(SALON_A);
    await registry();
    expect(h.listVoucherRegistry).toHaveBeenLastCalledWith(SALON_A, "all", { all: false });
  }, 30_000);

  it("XLSX: arkusz z nagłówkiem i wierszem, kwoty w złotych, bez kodu", async () => {
    m.asOwnerOf(SALON_A);
    const res = await registry("?format=xlsx");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("Content-Disposition")).toMatch(/filename="rejestr-bonow-wszystkie-.*\.xlsx"/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.getWorksheet("Rejestr bonów")!;
    expect(ws.getRow(1).values).toEqual([undefined, ...VOUCHER_EXPORT_HEADERS]);
    const row = ws.getRow(2).values as unknown[];
    expect(row[1]).toBe("MH-1A2B3C");
    expect(row[9]).toBe(200);
    expect(row[11]).toBe(120);
    expect(JSON.stringify(row)).not.toContain(VOUCHER);
  });

  it("CSV pustego rejestru: sam nagłówek", async () => {
    m.asOwnerOf(SALON_A);
    h.listVoucherRegistry.mockResolvedValueOnce({ items: [], truncated: false });
    const text = await (await registry("?format=csv")).text();
    expect(text.replace(BOM, "")).toBe(VOUCHER_EXPORT_HEADERS.join(","));
  });

  it("403 recepcja także przy eksporcie", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    expect((await registry("?format=xlsx")).status).toBe(403);
    expect(h.listVoucherRegistry).not.toHaveBeenCalled();
  });
});

describe("GET /api/vouchers/[id] — szczegóły", () => {
  it("200: właścicielka, salon z sesji; historia zdarzeń i wykorzystań", async () => {
    m.asOwnerOf(SALON_A);
    const res = await details();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.voucher).toMatchObject({ id: VOUCHER, reference: "MH-1A2B3C" });
    expect(body.data.events).toHaveLength(1);
    expect(body.data.redemptions[0]).toMatchObject({ amountGr: 8000, appointment: null });
    expect(h.getVoucherDetails).toHaveBeenCalledWith(SALON_A, VOUCHER);
  });

  it("401 bez sesji; 403 recepcja, pracownik, moduł wyłączony; bez odczytu", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await details()).status).toBe(401);
    m.asStaffOf(SALON_A, "receptionist");
    expect((await details()).status).toBe(403);
    m.asStaffOf(SALON_A, "employee");
    expect((await details()).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    expect((await details()).status).toBe(403);
    expect(h.getVoucherDetails).not.toHaveBeenCalled();
  });

  it("400: id nie jest uuid", async () => {
    m.asOwnerOf(SALON_A);
    const res = await details("nie-uuid");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Nieprawidłowy identyfikator bonu");
    expect(h.getVoucherDetails).not.toHaveBeenCalled();
  });

  it("404: bon nieznany albo innego salonu; 404 konto bez salonu", async () => {
    m.asOwnerOf(SALON_A);
    h.getVoucherDetails.mockResolvedValueOnce(null);
    const res = await details();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Nie znaleziono bonu");
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await details()).status).toBe(404);
  });

  it("500: błąd bazy — stały komunikat, id bonu w logu", async () => {
    m.asOwnerOf(SALON_A);
    h.getVoucherDetails.mockRejectedValueOnce(new Error("connection refused"));
    const res = await details();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się pobrać szczegółów bonu");
    expect(logged()).toContain(VOUCHER);
  });
});
