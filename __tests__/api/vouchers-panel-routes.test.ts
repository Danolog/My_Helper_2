/**
 * API panelu bonów (PR bony 1b-ii): GET /api/vouchers, POST /api/vouchers/[id]
 * (mark_paid / resend / cancel / extend), GET/PUT /api/vouchers/settings.
 *
 * Przez prawdziwą bramkę (requireSalonStaff, requireVoucherStaff) i prawdziwe forSalon dla
 * ustawień — krawędzie z salon-staff-harness (sesja, pule bazy), stan modułów, tryb tylko do
 * odczytu. Funkcje serwera bonów (zapis ze zdarzeniem, wyzwalacz) mockowane: sprawdza je
 * vouchers-server.test i vouchers-order.pg (CI); wysyłka PDF mockowana (voucher-delivery.test).
 * Salon zawsze z sesji; od części B wszystko tylko właściciel (recepcja 403). Dane fikcyjne.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/vouchers/[id]/route";
import { GET as LIST } from "@/app/api/vouchers/route";
import { GET as GET_SETTINGS, PUT as PUT_SETTINGS } from "@/app/api/vouchers/settings/route";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const state = { failDb: false };
  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) => (state.failDb ? Promise.reject(new Error("connection refused")) : m.db.transaction(fn)),
  };
  return {
    m,
    state,
    db,
    logger,
    policy: { href: "/polityka-prywatnosci" as string | null },
    getSalonModules: vi.fn(),
    requireWritableSalon: vi.fn(),
    listVouchers: vi.fn(),
    markVoucherPayment: vi.fn(),
    cancelVoucher: vi.fn(),
    extendVoucherValidity: vi.fn(),
    reissueVoucherCode: vi.fn(),
    readVoucherResendOrigin: vi.fn(),
    inSalonSaleEmailLimitReached: vi.fn(),
    deliverVoucherPdf: vi.fn(),
    readSalonPrivacyNoticeUrl: vi.fn(),
    voucherSaleReadiness: vi.fn(),
    isOnlineBookingOpen: vi.fn(),
  };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: h.getSalonModules }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: h.requireWritableSalon, isOnlineBookingOpen: h.isOnlineBookingOpen }));
vi.mock("@/lib/server/vouchers", () => ({
  listVouchers: h.listVouchers,
  markVoucherPayment: h.markVoucherPayment,
  cancelVoucher: h.cancelVoucher,
  extendVoucherValidity: h.extendVoucherValidity,
  reissueVoucherCode: h.reissueVoucherCode,
  readVoucherResendOrigin: h.readVoucherResendOrigin,
  inSalonSaleEmailLimitReached: h.inSalonSaleEmailLimitReached,
  voucherSaleReadiness: h.voucherSaleReadiness,
}));
vi.mock("@/lib/server/voucher-delivery", () => ({ deliverVoucherPdf: h.deliverVoucherPdf }));
vi.mock("@/lib/server/salon-privacy-notice", () => ({ readSalonPrivacyNoticeUrl: h.readSalonPrivacyNoticeUrl }));
vi.mock("@/lib/blik-consent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/blik-consent")>();
  return {
    ...actual,
    get BLIK_PRIVACY_POLICY_HREF() {
      return h.policy.href;
    },
  };
});

const { m } = h;
const VOUCHER = "66666666-6666-4666-8666-666666666666";
const CODE = "ABCD-EFGH-JKLM-NPQR";
const PRIVACY_URL = "https://salon-a.example/informacja-o-danych";
const MARKED_AT = new Date("2026-12-07T10:00:00Z");
const VALID_UNTIL = new Date("2027-12-07T10:00:00Z");

const ctx = (id = VOUCHER) => ({ params: Promise.resolve({ id }) });
const action = (body: unknown, id = VOUCHER) =>
  POST(
    new Request(`http://localhost/api/vouchers/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    ctx(id)
  );
const putSettings = (body: unknown) =>
  PUT_SETTINGS(
    new Request("http://localhost/api/vouchers/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  m.reset();
  h.state.failDb = false;
  vi.clearAllMocks();
  h.policy.href = "/polityka-prywatnosci";
  h.getSalonModules.mockResolvedValue({ giftVouchers: true });
  h.requireWritableSalon.mockResolvedValue(null);
  h.listVouchers.mockResolvedValue([]);
  h.markVoucherPayment.mockResolvedValue({ ok: true, paymentMarkedAt: MARKED_AT, validUntil: VALID_UNTIL, code: CODE });
  h.cancelVoucher.mockResolvedValue({ ok: true, previousStatus: "pending_payment" });
  h.reissueVoucherCode.mockResolvedValue({ ok: true, code: CODE });
  h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: false, buyerEmailIsSalon: false });
  h.inSalonSaleEmailLimitReached.mockResolvedValue(false);
  h.readSalonPrivacyNoticeUrl.mockResolvedValue(PRIVACY_URL);
  // Jak prawdziwa dostawa po przejściu odczytu i limitu: wydaje kod przez obtainCode, potem wysyła.
  h.deliverVoucherPdf.mockImplementation(async (_salonId: string, _voucherId: string, obtainCode: () => Promise<{ ok: boolean; error?: string }>) => {
    const issued = await obtainCode();
    return issued.ok ? { sent: true } : { sent: false, reason: issued.error };
  });
  h.voucherSaleReadiness.mockResolvedValue({ found: true, blockedBy: null, missing: [], sellerFields: [] });
  h.isOnlineBookingOpen.mockResolvedValue(true);
  h.extendVoucherValidity.mockResolvedValue({ ok: true, previousValidUntil: VALID_UNTIL, validUntil: new Date("2028-06-01T00:00:00Z"), status: "active" });
});

describe("GET /api/vouchers", () => {
  it("200: lista salonu z sesji (właściciel); 403 recepcja (od części B)", async () => {
    m.asOwnerOf(SALON_A);
    h.listVouchers.mockResolvedValue([{ id: VOUCHER, status: "pending_payment" }]);
    const res = await LIST();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual([{ id: VOUCHER, status: "pending_payment" }]);
    expect(h.listVouchers).toHaveBeenCalledWith(SALON_A);

    m.asStaffOf(SALON_A, "receptionist");
    expect((await LIST()).status).toBe(403);
    expect(h.listVouchers).toHaveBeenCalledTimes(1);
  });

  it("401 bez sesji; 403 pracownik; 403 MODULE_DISABLED; 404 konto bez salonu", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await LIST()).status).toBe(401);
    m.asStaffOf(SALON_A, "employee");
    expect((await LIST()).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    const off = await LIST();
    expect(off.status).toBe(403);
    expect((await off.json()).code).toBe("MODULE_DISABLED");
    h.getSalonModules.mockResolvedValue({ giftVouchers: true });
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await LIST()).status).toBe(404);
    expect(h.listVouchers).not.toHaveBeenCalled();
  });

  it("500: błąd bazy — stały komunikat", async () => {
    m.asOwnerOf(SALON_A);
    h.listVouchers.mockRejectedValue(new Error("connection refused"));
    const res = await LIST();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się pobrać bonów");
  });
});

describe("POST /api/vouchers/[id]", () => {
  it("200 mark_paid: właściciel; PDF z kodem z zapisu; bez kodu w odpowiedzi i logach; aktor z sesji", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    const res = await action({ action: "mark_paid" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      status: "active",
      paymentMarkedAt: MARKED_AT.toISOString(),
      validUntil: VALID_UNTIL.toISOString(),
      emailSent: true,
    });
    expect(h.markVoucherPayment).toHaveBeenCalledWith(SALON_A, VOUCHER, { kind: "staff", userId: "owner-a" });
    expect(h.deliverVoucherPdf).toHaveBeenCalledWith(SALON_A, VOUCHER, expect.any(Function), { kind: "staff", userId: "owner-a" });
    // Przy wpłacie kod już jest (z markVoucherPayment); obtainCode go tylko podaje, bez nowego kodu.
    expect(await h.deliverVoucherPdf.mock.calls[0]![2]()).toEqual({ ok: true, code: CODE });
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
    expect(JSON.stringify(body) + logged()).not.toContain(CODE);
  });

  it("200 mark_paid: e-mail nie wyszedł → wpłata zapisana, emailSent false", async () => {
    m.asOwnerOf(SALON_A);
    h.deliverVoucherPdf.mockResolvedValue({ sent: false, reason: "recipient_limit" });
    const res = await action({ action: "mark_paid" });
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    expect(data.emailSent).toBe(false);
    expect(data.emailSkipReason).toBe("recipient_limit");
  });

  it("200 mark_paid: brak danych sprzedawcy → wpłata zapisana, przyczyna w odpowiedzi dla panelu", async () => {
    m.asOwnerOf(SALON_A);
    h.deliverVoucherPdf.mockResolvedValue({ sent: false, reason: "seller_data_missing" });
    const res = await action({ action: "mark_paid" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ status: "active", emailSent: false, emailSkipReason: "seller_data_missing" });
  });

  it("200 resend: nowy kod i wysyłka; bez kodu w odpowiedzi i logach", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    const res = await action({ action: "resend" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ emailSent: true });
    expect(h.reissueVoucherCode).toHaveBeenCalledWith(SALON_A, VOUCHER, { kind: "staff", userId: "owner-a" });
    expect(h.deliverVoucherPdf).toHaveBeenCalledWith(SALON_A, VOUCHER, expect.any(Function), { kind: "staff", userId: "owner-a" });
    expect(JSON.stringify(body) + logged()).not.toContain(CODE);
  });

  it("resend: 409 bon nieaktywny, 404 bon innego salonu (przy wydaniu kodu)", async () => {
    m.asOwnerOf(SALON_A);
    h.reissueVoucherCode.mockResolvedValue({ ok: false, error: "invalid_state" });
    const res = await action({ action: "resend" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("VOUCHER_INVALID_STATE");
    m.asOwnerOf(SALON_A);
    h.reissueVoucherCode.mockResolvedValue({ ok: false, error: "not_found" });
    expect((await action({ action: "resend" })).status).toBe(404);
  });

  it.each([
    ["invalid_state", 409],
    ["not_found", 404],
  ] as const)("resend: odczyt bonu %s → %i bez nowego kodu", async (reason, status) => {
    m.asOwnerOf(SALON_A);
    h.deliverVoucherPdf.mockResolvedValue({ sent: false, reason });
    expect((await action({ action: "resend" })).status).toBe(status);
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
  });

  it.each(["recipient_limit", "seller_data_missing"] as const)(
    "resend: %s przed wydaniem kodu → 200 emailSent false, stary kod działa (bez reissueVoucherCode)",
    async (reason) => {
      m.asOwnerOf(SALON_A);
      h.deliverVoucherPdf.mockResolvedValue({ sent: false, reason });
      const res = await action({ action: "resend" });
      expect(res.status).toBe(200);
      expect((await res.json()).data).toEqual({ emailSent: false, emailSkipReason: reason });
      expect(h.reissueVoucherCode).not.toHaveBeenCalled();
      expect(logged()).not.toContain("Voucher code reissued");
    }
  );

  it("resend: bon zamówienia online → limit salonu nie jest sprawdzany, wysyłka jak dotąd", async () => {
    m.asOwnerOf(SALON_A);
    const res = await action({ action: "resend" });
    expect(res.status).toBe(200);
    expect(h.readVoucherResendOrigin).toHaveBeenCalledWith(SALON_A, VOUCHER);
    expect(h.inSalonSaleEmailLimitReached).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).toHaveBeenCalledTimes(1);
    expect(h.readSalonPrivacyNoticeUrl).not.toHaveBeenCalled();
    expect(h.deliverVoucherPdf).toHaveBeenCalledWith(SALON_A, VOUCHER, expect.any(Function), { kind: "staff", userId: "owner-a" });
  });

  it("resend: bon sprzedany w salonie → e-mail z linkiem do informacji salonu o danych, odczyt przed wydaniem kodu", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
    const res = await action({ action: "resend" });
    expect(res.status).toBe(200);
    expect(h.readSalonPrivacyNoticeUrl).toHaveBeenCalledWith(SALON_A);
    expect(h.deliverVoucherPdf).toHaveBeenCalledWith(SALON_A, VOUCHER, expect.any(Function), { kind: "staff", userId: "owner-a" }, { privacyNoticeUrl: PRIVACY_URL });
    expect(h.readSalonPrivacyNoticeUrl.mock.invocationCallOrder[0]!).toBeLessThan(h.reissueVoucherCode.mock.invocationCallOrder[0]!);
  });

  it("resend: bon sprzedany w salonie, salon bez informacji o danych → wysyłka z null (szablon bez linku)", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
    h.readSalonPrivacyNoticeUrl.mockResolvedValue(null);
    expect((await action({ action: "resend" })).status).toBe(200);
    expect(h.deliverVoucherPdf.mock.calls[0]![4]).toEqual({ privacyNoticeUrl: null });
  });

  it("resend: błąd odczytu informacji salonu o danych → 503 bez e-maila i bez nowego kodu; log bez treści błędu", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
    h.readSalonPrivacyNoticeUrl.mockRejectedValue(new Error("db secret detail"));
    const res = await action({ action: "resend" });
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await res.json()).code).toBe("PRIVACY_NOTICE_UNAVAILABLE");
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
    expect(logged()).toContain(VOUCHER);
    expect(logged()).not.toContain("db secret detail");
  });

  it("resend: bon sprzedany w salonie, limit wolny → limit sprawdzony przed wydaniem kodu, 200", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
    const res = await action({ action: "resend" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ emailSent: true });
    expect(h.inSalonSaleEmailLimitReached).toHaveBeenCalledWith(SALON_A);
    expect(h.inSalonSaleEmailLimitReached.mock.invocationCallOrder[0]!).toBeLessThan(h.reissueVoucherCode.mock.invocationCallOrder[0]!);
  });

  it("resend: bon sprzedany w salonie, dzienny limit salonu wyczerpany → 429 bez e-maila i bez nowego kodu", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
    h.inSalonSaleEmailLimitReached.mockResolvedValue(true);
    const res = await action({ action: "resend" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    expect((await res.json()).code).toBe("SALON_EMAIL_DAILY_LIMIT");
    expect(h.readSalonPrivacyNoticeUrl).not.toHaveBeenCalled();
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
  });

  it("resend: błąd odczytu limitu salonu → 503 bez e-maila i bez nowego kodu; log bez treści błędu", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
    h.inSalonSaleEmailLimitReached.mockRejectedValue(new Error("db secret detail"));
    const res = await action({ action: "resend" });
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await res.json()).code).toBe("EMAIL_LIMIT_UNAVAILABLE");
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
    expect(logged()).not.toContain("db secret detail");
  });

  it("resend: bon sprzedany w salonie bez adresu kupującego (e-mail salonu) → 409 NO_BUYER_EMAIL, bez limitu, e-maila i kodu", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: true, issuedByStaff: true, buyerEmailIsSalon: true });
    const res = await action({ action: "resend" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NO_BUYER_EMAIL");
    expect(h.inSalonSaleEmailLimitReached).not.toHaveBeenCalled();
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
  });

  it("resend: bon nieznany przy odczycie pochodzenia → 404 bez wysyłki; błąd odczytu → 500 bez wysyłki", async () => {
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockResolvedValue({ found: false });
    expect((await action({ action: "resend" })).status).toBe(404);
    m.asOwnerOf(SALON_A);
    h.readVoucherResendOrigin.mockRejectedValue(new Error("connection refused"));
    expect((await action({ action: "resend" })).status).toBe(500);
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
  });

  it("resend: awaria dostawcy po wydaniu kodu → 200 emailSent false (nowy kod już jest)", async () => {
    m.asOwnerOf(SALON_A);
    h.deliverVoucherPdf.mockImplementation(async (_s: string, _v: string, obtainCode: () => Promise<unknown>) => {
      await obtainCode();
      return { sent: false, reason: "send_failed" };
    });
    const res = await action({ action: "resend" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ emailSent: false, emailSkipReason: "send_failed" });
    expect(h.reissueVoucherCode).toHaveBeenCalledTimes(1);
  });

  it.each([
    { action: "mark_paid" },
    { action: "resend" },
    { action: "cancel", expectedStatus: "pending_payment" },
    { action: "extend", validUntil: "2028-06-01T00:00:00.000Z" },
  ])("403 recepcja: %o tylko właściciel; bez zapisu i wysyłki", async (body) => {
    m.asStaffOf(SALON_A, "receptionist");
    expect((await action(body)).status).toBe(403);
    expect(h.markVoucherPayment).not.toHaveBeenCalled();
    expect(h.reissueVoucherCode).not.toHaveBeenCalled();
    expect(h.cancelVoucher).not.toHaveBeenCalled();
    expect(h.extendVoucherValidity).not.toHaveBeenCalled();
    expect(h.deliverVoucherPdf).not.toHaveBeenCalled();
  });

  it("200 cancel i extend: właściciel; anulowanie z oczekiwanym stanem z listy", async () => {
    m.asOwnerOf(SALON_A);
    const c = await action({ action: "cancel", expectedStatus: "pending_payment" });
    expect(c.status).toBe(200);
    expect((await c.json()).data).toEqual({ status: "cancelled" });
    expect(h.cancelVoucher).toHaveBeenCalledWith(SALON_A, VOUCHER, { kind: "staff", userId: "owner-a" }, "pending_payment");
    m.asOwnerOf(SALON_A);
    const e = await action({ action: "extend", validUntil: "2028-06-01T00:00:00.000Z" });
    expect(e.status).toBe(200);
    expect(h.extendVoucherValidity).toHaveBeenCalledWith(SALON_A, VOUCHER, new Date("2028-06-01T00:00:00.000Z"), { kind: "staff", userId: "owner-a" });
  });

  it("401 bez sesji; 403 pracownik; 403 moduł wyłączony", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await action({ action: "mark_paid" })).status).toBe(401);
    m.asStaffOf(SALON_A, "employee");
    expect((await action({ action: "mark_paid" })).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    expect((await action({ action: "mark_paid" })).status).toBe(403);
    expect(h.markVoucherPayment).not.toHaveBeenCalled();
  });

  it("403 salon tylko do odczytu (odpowiedź bramki zapisu), bez zapisu", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(new Response(JSON.stringify({ success: false }), { status: 403 }));
    expect((await action({ action: "mark_paid" })).status).toBe(403);
    expect(h.markVoucherPayment).not.toHaveBeenCalled();
  });

  it("400: złe id, zły JSON, nieznane działanie, przedłużenie bez daty, anulowanie bez albo ze złym stanem", async () => {
    for (const [body, id] of [
      [{ action: "mark_paid" }, "nie-uuid"],
      ["{zly", VOUCHER],
      [{ action: "delete" }, VOUCHER],
      [{ action: "extend" }, VOUCHER],
      [{ action: "cancel" }, VOUCHER],
      [{ action: "cancel", expectedStatus: "used" }, VOUCHER],
      [{ action: "resend", code: "x" }, VOUCHER],
    ] as const) {
      m.asOwnerOf(SALON_A);
      expect((await action(body, id)).status, JSON.stringify(body)).toBe(400);
    }
    m.asOwnerOf(SALON_A);
    expect((await (await action({ action: "mark_paid" }, "nie-uuid")).json()).error).toBe("Nieprawidłowy identyfikator bonu");
    expect(h.markVoucherPayment).not.toHaveBeenCalled();
    expect(h.cancelVoucher).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid_date", "Podaj nową datę ważności"],
    ["not_later", "Nowa data musi być późniejsza niż obecna data ważności"],
    ["not_in_future", "Nowa data musi być w przyszłości"],
  ])("400 extend: %s", async (error, message) => {
    m.asOwnerOf(SALON_A);
    h.extendVoucherValidity.mockResolvedValue({ ok: false, error });
    const res = await action({ action: "extend", validUntil: "2028-06-01T00:00:00.000Z" });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ validUntil: message });
  });

  it("404 bon innego salonu albo nieznany; 409 zły stan", async () => {
    m.asOwnerOf(SALON_A);
    h.markVoucherPayment.mockResolvedValue({ ok: false, error: "not_found" });
    expect((await action({ action: "mark_paid" })).status).toBe(404);
    m.asOwnerOf(SALON_A);
    h.cancelVoucher.mockResolvedValue({ ok: false, error: "invalid_state" });
    const res = await action({ action: "cancel", expectedStatus: "pending_payment" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("VOUCHER_INVALID_STATE");
  });

  it("500: błąd bazy — stały komunikat", async () => {
    m.asOwnerOf(SALON_A);
    h.markVoucherPayment.mockRejectedValue(new Error("connection refused"));
    const res = await action({ action: "mark_paid" });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("Nie udało się zapisać zmiany bonu");
    expect(logged()).toContain(VOUCHER);
  });
});

describe("/api/vouchers/settings", () => {
  const SALE_ENABLED = { enabled: true, blockedBy: null, missing: [], sellerFields: [], salePath: `/salons/${SALON_A}/vouchers` };
  const stored = { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2026-12-07" };

  it("GET 200: numer bonów z salonu z sesji (nie numer zadatków)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: { vouchers: stored, deposits: { blikPhone: "+48111222333" } } }]);
    const res = await GET_SETTINGS();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ ...stored, consentCurrent: true, saveAvailable: true, sale: SALE_ENABLED });
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
    expect(h.voucherSaleReadiness).toHaveBeenCalledWith(SALON_A);
    expect(h.isOnlineBookingOpen).toHaveBeenCalledWith(SALON_A);
  });

  it("GET 200: braki z funkcji serwera sprzedaży przechodzą bez zmian; komplet tylko bez braków", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: {} }]);
    h.voucherSaleReadiness.mockResolvedValue({ found: true, blockedBy: null, missing: ["privacy_notice", "seller_data"], sellerFields: ["nip"] });
    const sale = (await (await GET_SETTINGS()).json()).data.sale;
    expect(sale).toEqual({ ...SALE_ENABLED, enabled: false, missing: ["privacy_notice", "seller_data"], sellerFields: ["nip"] });
  });

  it("GET 200: tryb tylko do odczytu blokuje sprzedaż (jak trasa publiczna); blokada z serwera ma pierwszeństwo", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: {} }]);
    h.isOnlineBookingOpen.mockResolvedValue(false);
    expect((await (await GET_SETTINGS()).json()).data.sale).toMatchObject({ enabled: false, blockedBy: "read_only", missing: [] });
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: {} }]);
    h.voucherSaleReadiness.mockResolvedValue({ found: true, blockedBy: "demo_salon", missing: [], sellerFields: [] });
    expect((await (await GET_SETTINGS()).json()).data.sale).toMatchObject({ enabled: false, blockedBy: "demo_salon" });
  });

  it("GET 401 bez sesji; 404 gdy funkcja sprzedaży nie znajdzie salonu; 500 błąd listy kontrolnej", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET_SETTINGS()).status).toBe(401);
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: {} }]);
    h.voucherSaleReadiness.mockResolvedValue({ found: false });
    expect((await GET_SETTINGS()).status).toBe(404);
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ settingsJson: {} }]);
    h.voucherSaleReadiness.mockRejectedValue(new Error("connection refused"));
    const res = await GET_SETTINGS();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się pobrać ustawień bonów");
  });

  it("GET 403 recepcja; 403 moduł wyłączony; 404 brak salonu; 500 błąd bazy", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    expect((await GET_SETTINGS()).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    expect((await GET_SETTINGS()).status).toBe(403);
    h.getSalonModules.mockResolvedValue({ giftVouchers: true });
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await GET_SETTINGS()).status).toBe(404);
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    expect((await GET_SETTINGS()).status).toBe(500);
  });

  it("PUT 200: zapis z datą i wersją potwierdzenia od serwera, zawężony do salonu z sesji; numer nie w logach", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: SALON_A }]);
    const res = await putSettings({ blikPhone: "+48500600700", consent: true, consentVersion: "2026-12-07", blikConsentAt: "2000-01-01" });
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    expect(data).toMatchObject({ blikPhone: "+48500600700", blikConsentVersion: "2026-12-07", consentCurrent: true });
    expect(data.blikConsentAt).not.toBe("2000-01-01");
    expect(data.sale).toEqual(SALE_ENABLED);
    expect(m.writes).toHaveLength(1);
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
    expect(logged()).not.toContain("500600700");
  });

  it("PUT 200: usunięcie numeru działa także bez opublikowanej polityki", async () => {
    h.policy.href = null;
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: SALON_A }]);
    const res = await putSettings({ blikPhone: null });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ blikPhone: null, consentCurrent: false, saveAvailable: false });
  });

  it("PUT 409: zapis numeru bez polityki prywatności albo ze starą wersją potwierdzenia; bez zapisu", async () => {
    h.policy.href = null;
    m.asOwnerOf(SALON_A);
    const closed = await putSettings({ blikPhone: "+48500600700", consent: true, consentVersion: "2026-12-07" });
    expect(closed.status).toBe(409);
    expect((await closed.json()).code).toBe("BLIK_SETTINGS_NOT_AVAILABLE");
    h.policy.href = "/polityka-prywatnosci";
    m.asOwnerOf(SALON_A);
    const stale = await putSettings({ blikPhone: "+48500600700", consent: true, consentVersion: "2020-01-01" });
    expect(stale.status).toBe(409);
    expect((await stale.json()).code).toBe("BLIK_CONSENT_VERSION_STALE");
    expect(m.writes).toEqual([]);
  });

  it("PUT 400: bez zgody albo zły numer; 401 bez sesji; 403 recepcja; 404 brak salonu", async () => {
    m.asOwnerOf(SALON_A);
    expect((await putSettings({ blikPhone: "+48500600700", consentVersion: "2026-12-07" })).status).toBe(400);
    m.asOwnerOf(SALON_A);
    expect((await putSettings({ blikPhone: "123", consent: true, consentVersion: "2026-12-07" })).status).toBe(400);
    m.getSession.mockResolvedValue(null);
    expect((await putSettings({ blikPhone: null })).status).toBe(401);
    m.asStaffOf(SALON_A, "receptionist");
    expect((await putSettings({ blikPhone: null })).status).toBe(403);
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await putSettings({ blikPhone: null })).status).toBe(404);
  });

  it("PUT 500: błąd bazy — stały komunikat", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await putSettings({ blikPhone: null });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się zapisać ustawień bonów");
  });
});
