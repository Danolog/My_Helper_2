/**
 * POST /api/vouchers/sell — sprzedaż bonu w salonie. Przez prawdziwą bramkę (requireSalonStaff,
 * requireVoucherStaff): salon tylko z sesji, rola z VOUCHER_PANEL_ROLES.sellInSalon (dziś tylko
 * właściciel). Funkcje serwera bonów, wysyłka PDF i limit żądań mockowane (logikę sprawdzają
 * vouchers-server.test i voucher-delivery.test). Dane fikcyjne.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/vouchers/sell/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { SALON_A, SALON_B } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  return {
    m,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    getSalonModules: vi.fn(),
    requireWritableSalon: vi.fn(),
    sellVoucherInSalon: vi.fn(),
    inSalonSaleEmailLimitReached: vi.fn(),
    readVoucherForDelivery: vi.fn(),
    deliverVoucherPdf: vi.fn(),
    readSalonPrivacyNoticeUrl: vi.fn(),
    renderVoucherPdf: vi.fn(),
    rateCheck: vi.fn(),
  };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: h.getSalonModules }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: h.requireWritableSalon }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: h.rateCheck }) }));
vi.mock("@/lib/server/vouchers", () => ({
  sellVoucherInSalon: h.sellVoucherInSalon,
  inSalonSaleEmailLimitReached: h.inSalonSaleEmailLimitReached,
  readVoucherForDelivery: h.readVoucherForDelivery,
}));
vi.mock("@/lib/server/voucher-delivery", () => ({
  deliverVoucherPdf: h.deliverVoucherPdf,
  voucherBookingUrl: () => "https://app.example.invalid/book",
}));
vi.mock("@/lib/server/salon-privacy-notice", () => ({ readSalonPrivacyNoticeUrl: h.readSalonPrivacyNoticeUrl }));
vi.mock("@/lib/vouchers/voucher-pdf", () => ({ renderVoucherPdf: h.renderVoucherPdf, VOUCHER_PDF_FILE_NAME: "bon-podarunkowy.pdf" }));

const { m } = h;
const DEF = "33333333-3333-4333-8333-333333333333";
const VOUCHER = "66666666-6666-4666-8666-666666666666";
const KEY = "11111111-1111-4111-8111-111111111111";
const CODE = "ABCD-EFGH-JKLM-NPQR";
const BUYER = "kupujacy@example.invalid";
const PRIVACY = "https://salon.example.invalid/rodo";
const MARKED_AT = new Date("2026-12-07T10:00:00Z");
const VALID_UNTIL = new Date("2027-12-07T10:00:00Z");
const PDF_BYTES = new Uint8Array([37, 80, 68, 70, 45]);

const sold = (over: Record<string, unknown> = {}) => ({
  ok: true,
  replayed: false,
  voucherId: VOUCHER,
  code: CODE,
  validUntil: VALID_UNTIL,
  paymentMarkedAt: MARKED_AT,
  title: "Bon 200 zł",
  initialValueGr: 20000,
  vatKind: "multi_purpose",
  buyerEmail: "salon@example.invalid",
  buyerEmailIsSalon: true,
  ...over,
});

const sell = (body: unknown, key: string | null = KEY) =>
  POST(
    new Request("http://localhost/api/vouchers/sell", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key === null ? {} : { "Idempotency-Key": key }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  m.reset();
  vi.clearAllMocks();
  h.getSalonModules.mockResolvedValue({ giftVouchers: true });
  h.requireWritableSalon.mockResolvedValue(null);
  h.rateCheck.mockResolvedValue({ success: true, remaining: 10, reset: 60_000 });
  h.sellVoucherInSalon.mockResolvedValue(sold());
  h.inSalonSaleEmailLimitReached.mockResolvedValue(false);
  h.readSalonPrivacyNoticeUrl.mockResolvedValue(PRIVACY);
  h.deliverVoucherPdf.mockResolvedValue({ sent: true });
  h.readVoucherForDelivery.mockResolvedValue({
    ok: true,
    data: {
      title: "Bon 200 zł",
      kind: "amount",
      serviceName: null,
      initialValueGr: 20000,
      vatKind: "multi_purpose",
      validUntil: VALID_UNTIL,
      buyerEmail: "salon@example.invalid",
      recipientName: null,
      dedication: null,
      seller: { name: "Salon Ala", address: "ul. Testowa 1", nip: "1234563218", email: "salon@example.invalid", phone: null },
    },
  });
  h.renderVoucherPdf.mockReturnValue(PDF_BYTES);
});

describe("POST /api/vouchers/sell — dostęp i walidacja", () => {
  it("401 bez sesji; 404 konto bez salonu; bez sprzedaży", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await sell({ definitionId: DEF })).status).toBe(401);
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await sell({ definitionId: DEF })).status).toBe(404);
    expect(h.sellVoucherInSalon).not.toHaveBeenCalled();
  });

  it("403 recepcja (sprzedaż na razie tylko właściciel), 403 pracownik, 403 moduł wyłączony", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    expect((await sell({ definitionId: DEF })).status).toBe(403);
    m.asStaffOf(SALON_A, "employee");
    expect((await sell({ definitionId: DEF })).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    const off = await sell({ definitionId: DEF });
    expect(off.status).toBe(403);
    expect((await off.json()).code).toBe("MODULE_DISABLED");
    expect(h.sellVoucherInSalon).not.toHaveBeenCalled();
  });

  it("salon wyłącznie z sesji: właściciel salonu B sprzedaje w B; salonId w ciele → 400", async () => {
    m.asOwnerOf(SALON_B, "owner-b");
    expect((await sell({ definitionId: DEF })).status).toBe(200);
    expect(h.sellVoucherInSalon).toHaveBeenCalledWith(SALON_B, { kind: "staff", userId: "owner-b" }, expect.objectContaining({ definitionId: DEF, requestKey: KEY }));
    m.asOwnerOf(SALON_B, "owner-b");
    expect((await sell({ definitionId: DEF, salonId: SALON_A })).status).toBe(400);
    expect(h.sellVoucherInSalon).toHaveBeenCalledTimes(1);
  });

  it("400: brak albo zły Idempotency-Key, zły JSON, wysyłka bez adresu, zła definicja", async () => {
    for (const key of [null, "", "abc"]) {
      m.asOwnerOf(SALON_A);
      const res = await sell({ definitionId: DEF }, key);
      expect(res.status, String(key)).toBe(400);
      expect((await res.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    }
    for (const body of ["{nie json", { definitionId: DEF, sendEmail: true }, { definitionId: "x" }, {}]) {
      m.asOwnerOf(SALON_A);
      expect((await sell(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(h.sellVoucherInSalon).not.toHaveBeenCalled();
  });

  it("403 salon tylko do odczytu (bramka requireWritableSalon) przed sprzedażą", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(Response.json({ success: false, code: "SALON_READ_ONLY" }, { status: 403 }));
    expect((await sell({ definitionId: DEF })).status).toBe(403);
    expect(h.requireWritableSalon).toHaveBeenCalledWith(SALON_A);
    expect(h.sellVoucherInSalon).not.toHaveBeenCalled();
  });

  it("429 z Retry-After po limicie żądań salonu", async () => {
    m.asOwnerOf(SALON_A);
    h.rateCheck.mockResolvedValue({ success: false, remaining: 0, reset: 12_300 });
    const res = await sell({ definitionId: DEF });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("13");
    expect(h.rateCheck).toHaveBeenCalledWith(SALON_A);
    expect(h.sellVoucherInSalon).not.toHaveBeenCalled();
  });
});

describe("POST /api/vouchers/sell — odmowy sprzedaży i błędy", () => {
  it.each([
    ["definition_not_found", 404, undefined],
    ["salon_not_found", 404, undefined],
    ["definition_inactive", 409, "VOUCHER_DEFINITION_INACTIVE"],
    ["service_not_available", 409, "VOUCHER_SERVICE_UNAVAILABLE"],
    ["seller_data_missing", 409, "VOUCHER_SELLER_DATA_MISSING"],
    ["request_key_reused", 409, "IDEMPOTENCY_KEY_REUSED"],
    ["module_disabled", 403, "MODULE_DISABLED"],
    ["read_only", 403, "SALON_READ_ONLY"],
  ])("%s → %i", async (error, status, code) => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockResolvedValue({ ok: false, error });
    const res = await sell({ definitionId: DEF });
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
  });

  it("500 przy błędzie bazy, bez treści błędu; blokada klucza zajęta → 409 RETRY", async () => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockRejectedValue(new Error(`boom ${BUYER}`));
    const res = await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain(BUYER);
    expect(logged()).not.toContain(BUYER);
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockRejectedValue(Object.assign(new Error("lock"), { code: "55P03" }));
    const busy = await sell({ definitionId: DEF });
    expect(busy.status).toBe(409);
    expect((await busy.json()).code).toBe("RETRY");
  });
});

describe("POST /api/vouchers/sell — sprzedaż, PDF i e-mail", () => {
  it("200 bez danych kupującego: bez e-maila, PDF do wydruku w odpowiedzi, bez pamięci podręcznej; kod nie w logach", async () => {
    m.asOwnerOf(SALON_A);
    const res = await sell({ definitionId: DEF });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { data } = await res.json();
    expect(data).toMatchObject({ voucherId: VOUCHER, status: "active", replayed: false, emailSent: false, emailSkipReason: "not_requested" });
    expect(data.pdf).toEqual({ fileName: "bon-podarunkowy.pdf", contentBase64: Buffer.from(PDF_BYTES).toString("base64") });
    expect(h.renderVoucherPdf).toHaveBeenCalledWith(expect.objectContaining({ code: CODE }));
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(data).not.toHaveProperty("code");
    expect(logged()).not.toContain(CODE);
  });

  it("e-mail salonu w bonie (buyerEmailIsSalon) → PDF nie idzie e-mailem nawet przy sendEmail", async () => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockResolvedValue(sold({ buyerEmailIsSalon: true }));
    const { data } = await (await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true })).json();
    expect(data).toMatchObject({ emailSent: false, emailSkipReason: "not_requested" });
    expect(data.pdf).not.toBeNull();
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
  });

  it("wysyłka do kupującego: z linkiem do informacji salonu, bez PDF w odpowiedzi; adres i kod nie w logach", async () => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockResolvedValue(sold({ buyerEmail: BUYER, buyerEmailIsSalon: false }));
    const { data } = await (await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true })).json();
    expect(data).toMatchObject({ emailSent: true, emailSkipReason: null, pdf: null });
    expect(h.inSalonSaleEmailLimitReached).toHaveBeenCalledWith(SALON_A);
    expect(h.deliverVoucherPdf).toHaveBeenCalledWith(SALON_A, VOUCHER, expect.any(Function), { kind: "staff", userId: "owner-a" }, { privacyNoticeUrl: PRIVACY });
    const obtain = h.deliverVoucherPdf.mock.calls[0]![2] as () => Promise<unknown>;
    expect(await obtain()).toEqual({ ok: true, code: CODE });
    expect(logged()).not.toContain(CODE);
    expect(logged()).not.toContain(BUYER);
  });

  it("dzienny limit e-maili salonu wyczerpany → bon sprzedany, e-mail nie idzie, PDF w odpowiedzi", async () => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockResolvedValue(sold({ buyerEmail: BUYER, buyerEmailIsSalon: false }));
    h.inSalonSaleEmailLimitReached.mockResolvedValue(true);
    const res = await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ voucherId: VOUCHER, emailSent: false, emailSkipReason: "salon_daily_limit" });
    expect(data.pdf).not.toBeNull();
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
  });

  it("błąd odczytu limitu albo informacji salonu → bez e-maila (powód error), sprzedaż 200", async () => {
    h.sellVoucherInSalon.mockResolvedValue(sold({ buyerEmail: BUYER, buyerEmailIsSalon: false }));
    m.asOwnerOf(SALON_A);
    h.inSalonSaleEmailLimitReached.mockRejectedValue(new Error("db"));
    expect((await (await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true })).json()).data).toMatchObject({ emailSent: false, emailSkipReason: "error" });
    m.asOwnerOf(SALON_A);
    h.inSalonSaleEmailLimitReached.mockResolvedValue(false);
    h.readSalonPrivacyNoticeUrl.mockRejectedValue(new Error("db"));
    expect((await (await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true })).json()).data).toMatchObject({ emailSent: false, emailSkipReason: "error" });
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
  });

  it("limit na adres albo awaria dostawcy → emailSent false z powodem i PDF w odpowiedzi", async () => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockResolvedValue(sold({ buyerEmail: BUYER, buyerEmailIsSalon: false }));
    h.deliverVoucherPdf.mockResolvedValue({ sent: false, reason: "recipient_limit" });
    const { data } = await (await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true })).json();
    expect(data).toMatchObject({ emailSent: false, emailSkipReason: "recipient_limit" });
    expect(data.pdf).not.toBeNull();
  });

  it("salon demo: sprzedaż działa, e-mail nie (demo_salon), PDF w odpowiedzi", async () => {
    m.asOwnerOf(DEMO_SALON_ID);
    h.sellVoucherInSalon.mockResolvedValue(sold({ buyerEmail: BUYER, buyerEmailIsSalon: false }));
    const res = await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ emailSent: false, emailSkipReason: "demo_salon" });
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
  });

  it("powtórzone żądanie z tym samym kluczem → ten sam bon (replayed), bez PDF i bez e-maila", async () => {
    m.asOwnerOf(SALON_A);
    h.sellVoucherInSalon.mockResolvedValue({ ok: true, replayed: true, voucherId: VOUCHER, status: "active", validUntil: VALID_UNTIL, paymentMarkedAt: MARKED_AT });
    const res = await sell({ definitionId: DEF, buyerEmail: BUYER, sendEmail: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ voucherId: VOUCHER, replayed: true, emailSent: false, pdf: null });
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(h.renderVoucherPdf).not.toHaveBeenCalled();
  });

  it("błąd PDF po sprzedaży → 200 z pdf null (bon sprzedany), nie 500", async () => {
    m.asOwnerOf(SALON_A);
    h.renderVoucherPdf.mockImplementation(() => {
      throw new Error("pdf");
    });
    const res = await sell({ definitionId: DEF });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ voucherId: VOUCHER, pdf: null });
  });
});
