/**
 * Publiczna sprzedaż bonów (PR bony 1b-ii): GET/POST /api/salons/[id]/vouchers.
 *
 * Krawędzie mockowane (limit IP, warunki salonu, funkcje serwera bonów, e-mail, logger); trasa
 * prawdziwa: kolejność sprawdzeń (limit → id → demo → ciało → walidacja → tryb tylko do odczytu →
 * zapis), mapowanie odmów na kody HTTP, brak danych kupującej i kodu w logach i odpowiedzi.
 * Prawdziwą bazę (warunki w transakcji, limity salonu i adresu) sprawdza vouchers-order.pg (CI).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  strict: vi.fn(),
  api: vi.fn(),
  isOnlineBookingOpen: vi.fn(),
  requireWritableSalon: vi.fn(),
  issueVoucher: vi.fn(),
  voucherSaleOffer: vi.fn(),
  sendEmail: vi.fn(),
  allowEmail: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  getClientIp: () => "203.0.113.7",
  strictRateLimit: { checkAsync: h.strict },
  apiRateLimit: { checkAsync: h.api },
}));
vi.mock("@/lib/salon-write-access", () => ({ isOnlineBookingOpen: h.isOnlineBookingOpen, requireWritableSalon: h.requireWritableSalon }));
vi.mock("@/lib/server/vouchers", () => ({ issueVoucher: h.issueVoucher, voucherSaleOffer: h.voucherSaleOffer }));
vi.mock("@/lib/email", () => ({ sendEmail: h.sendEmail, renderEmailLayout: (_title: string, body: string) => body }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/email-recipient-limit", () => ({ allowEmailToRecipient: h.allowEmail }));

import { GET, POST } from "@/app/api/salons/[id]/vouchers/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";

const SALON = "33333333-3333-4333-8333-333333333333";
const DEF = "44444444-4444-4444-8444-444444444444";
const VOUCHER = "55555555-5555-4555-8555-555555555555";
const SELLER = {
  name: "Salon Testowy",
  legalName: "Ewa Testowa Salon Testowy",
  address: "ul. Testowa 1, 00-001 Warszawa",
  nip: "1234563218",
  email: "salon@example.invalid",
  phone: null,
  privacyNoticeUrl: "https://example.invalid/rodo",
};
const BUYER_EMAIL = "kupujaca@example.invalid";
const order = { definitionId: DEF, buyerName: "Anna Kowalska", buyerEmail: BUYER_EMAIL, recipientName: "Ola", dedication: "Sto lat", acceptTerms: true };
const issued = {
  ok: true,
  voucherId: VOUCHER,
  code: "ABCD-EFGH-JKLM-NPQR",
  vatKind: "multi_purpose",
  initialValueGr: 20000,
  title: "Bon 200 zł",
  validityMonths: 12,
  orderedAt: new Date("2026-12-07T10:00:00Z"),
  sale: { seller: SELLER, blikPhone: "+48500600700" },
};

const ctx = (id = SALON) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown, id = SALON) =>
  POST(
    new Request(`http://localhost/api/salons/${id}/vouchers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    ctx(id)
  );
const get = (id = SALON) => GET(new Request(`http://localhost/api/salons/${id}/vouchers`), ctx(id));
/** Wszystko, co trafiło do logów (do sprawdzenia, że nie ma danych kupującej ani kodu). */
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  vi.clearAllMocks();
  h.strict.mockResolvedValue({ success: true, reset: 0 });
  h.api.mockResolvedValue({ success: true, reset: 0 });
  h.isOnlineBookingOpen.mockResolvedValue(true);
  h.requireWritableSalon.mockResolvedValue(null);
  h.issueVoucher.mockResolvedValue(issued);
  h.sendEmail.mockResolvedValue({ success: true });
  h.allowEmail.mockResolvedValue(true);
  h.voucherSaleOffer.mockResolvedValue({
    ok: true,
    seller: SELLER,
    definitions: [{ id: DEF, name: "Bon 200 zł", kind: "amount", serviceName: null, grossGr: 20000, vatKind: "multi_purpose", validityMonths: 12 }],
  });
});

describe("GET /api/salons/[id]/vouchers", () => {
  it("200: oferta z danymi sprzedawcy, bez numeru BLIK", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ available: true, seller: SELLER });
    expect(body.data.definitions).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("+48500600700");
  });

  it.each([
    ["demo_salon", "DEMO_SALON"],
    ["online_sale_closed", "VOUCHER_SALE_UNAVAILABLE"],
    ["module_disabled", "VOUCHER_SALE_UNAVAILABLE"],
    ["seller_data_missing", "VOUCHER_SALE_UNAVAILABLE"],
    ["payment_not_configured", "VOUCHER_SALE_UNAVAILABLE"],
  ])("200 niedostępna (%s) → %s, bez danych salonu", async (reason, code) => {
    h.voucherSaleOffer.mockResolvedValue({ ok: false, reason });
    const body = await (await get()).json();
    expect(body.data).toEqual({ available: false, reason: code });
  });

  it("200 niedostępna: salon tylko do odczytu", async () => {
    h.isOnlineBookingOpen.mockResolvedValue(false);
    expect((await (await get()).json()).data).toEqual({ available: false, reason: "VOUCHER_SALE_UNAVAILABLE" });
  });

  it("400: zły identyfikator; 404: brak salonu", async () => {
    expect((await get("nie-uuid")).status).toBe(400);
    expect(h.voucherSaleOffer).not.toHaveBeenCalled();
    h.voucherSaleOffer.mockResolvedValue({ ok: false, reason: "salon_not_found" });
    expect((await get()).status).toBe(404);
  });

  it("429: limit IP przed odczytem", async () => {
    h.api.mockResolvedValue({ success: false, reset: 30_000 });
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(h.voucherSaleOffer).not.toHaveBeenCalled();
  });

  it("500: błąd bazy — stały komunikat", async () => {
    h.voucherSaleOffer.mockRejectedValue(new Error("connection refused"));
    const res = await get();
    expect(res.status).toBe(500);
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/salons/[id]/vouchers", () => {
  it("201: zamówienie kupującej, dane przelewu BLIK, e-mail z potwierdzeniem; bez kodu", async () => {
    const res = await post(order);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data).toEqual({
      voucherId: VOUCHER,
      title: "Bon 200 zł",
      amountGr: 20000,
      vatKind: "multi_purpose",
      blik: { phone: "+48500600700", recipient: "Ewa Testowa Salon Testowy", title: expect.stringMatching(/^Bon MH-[A-Z0-9]{6}$/) },
      emailSent: true,
    });
    expect(h.issueVoucher).toHaveBeenCalledWith(SALON, {
      definitionId: DEF,
      buyerName: "Anna Kowalska",
      buyerEmail: BUYER_EMAIL,
      recipientName: "Ola",
      dedication: "Sto lat",
      actor: { kind: "buyer" },
    });
    const mail = h.sendEmail.mock.calls[0]![0] as { to: string; salonId: string; html: string; text: string };
    expect(mail.to).toBe(BUYER_EMAIL);
    expect(mail.salonId).toBe(SALON);
    expect(mail.text).toContain("Wzór formularza odstąpienia od umowy");
    // E-mail bez tekstu z formularza: imię kupującej, imię obdarowanej, dedykacja.
    expect(mail.html + mail.text + (mail as { subject?: string }).subject).not.toMatch(/Anna|Kowalska|Ola|Sto lat/);
    expect(h.allowEmail).toHaveBeenCalledWith(BUYER_EMAIL);
    expect(JSON.stringify(body) + mail.html + mail.text).not.toContain(issued.code);
    expect(logged()).not.toMatch(/Anna|kupujaca@|Sto lat|ABCD-EFGH|\+48500600700/);
  });

  it("201 także gdy e-mail nie wyszedł (emailSent: false)", async () => {
    h.sendEmail.mockRejectedValue(new Error("smtp down"));
    const res = await post(order);
    expect(res.status).toBe(201);
    expect((await res.json()).data.emailSent).toBe(false);
  });

  it("201 bez e-maila po przekroczeniu limitu wysyłek na adres; odpowiedź jak przy awarii wysyłki", async () => {
    h.sendEmail.mockRejectedValue(new Error("smtp down"));
    const failed = await (await post(order)).json();
    vi.clearAllMocks();
    h.sendEmail.mockResolvedValue({ success: true });
    h.allowEmail.mockResolvedValue(false);
    const res = await post(order);
    expect(res.status).toBe(201);
    const limited = await res.json();
    expect(h.issueVoucher).toHaveBeenCalledTimes(1);
    expect(h.sendEmail).not.toHaveBeenCalled();
    // Ta sama odpowiedź co przy awarii dostawcy: limit nie jest widoczny dla wołającego.
    expect(limited).toEqual(failed);
    expect(limited.data.emailSent).toBe(false);
    expect(h.logger.warn).toHaveBeenCalledWith(
      "[Vouchers API] Order e-mail skipped",
      expect.objectContaining({ reason: "recipient_email_limit" })
    );
    expect(logged()).not.toContain(BUYER_EMAIL);
  });

  it("201 bez e-maila, gdy sprawdzenie limitu wysyłek rzuca (zamknięte na błąd)", async () => {
    h.allowEmail.mockRejectedValue(new Error("redis down"));
    const res = await post(order);
    expect(res.status).toBe(201);
    expect((await res.json()).data.emailSent).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("odmowa zamówienia (walidacja, 429 bazy) nie zużywa limitu wysyłek", async () => {
    await post({ ...order, buyerEmail: "zly-adres" });
    h.issueVoucher.mockResolvedValue({ ok: false, error: "rate_limited" });
    await post(order);
    expect(h.allowEmail).not.toHaveBeenCalled();
  });

  it("400: zły identyfikator salonu, zły JSON, brak zgody i zły adres e-mail — bez zapisu", async () => {
    expect((await post(order, "nie-uuid")).status).toBe(400);
    expect((await post("{zly json")).status).toBe(400);
    const noTerms = await post({ ...order, acceptTerms: false });
    expect(noTerms.status).toBe(400);
    expect((await noTerms.json()).code).toBe("VALIDATION_FAILED");
    expect((await post({ ...order, buyerEmail: "zly-adres" })).status).toBe(400);
    expect((await post({ ...order, extra: 1 })).status).toBe(400);
    expect(h.issueVoucher).not.toHaveBeenCalled();
    // Do logu tylko nazwy pól.
    expect(logged()).not.toContain("zly-adres");
  });

  it("409 DEMO_SALON przed odczytem ciała", async () => {
    const res = await post("{zly json", DEMO_SALON_ID);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("DEMO_SALON");
    expect(h.issueVoucher).not.toHaveBeenCalled();
  });

  it("403 SALON_READ_ONLY: salon tylko do odczytu (bramka dla gościa), bez zapisu", async () => {
    h.requireWritableSalon.mockResolvedValue(Response.json({ success: false, code: "SALON_READ_ONLY" }, { status: 403 }));
    const res = await post(order);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("SALON_READ_ONLY");
    expect(h.requireWritableSalon).toHaveBeenCalledWith(SALON, "public");
    expect(h.issueVoucher).not.toHaveBeenCalled();
  });

  it.each(["online_sale_closed", "module_disabled", "seller_data_missing", "payment_not_configured"])(
    "409 VOUCHER_SALE_UNAVAILABLE: odmowa w transakcji (%s), bez e-maila",
    async (error) => {
      h.issueVoucher.mockResolvedValue({ ok: false, error });
      const res = await post(order);
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("VOUCHER_SALE_UNAVAILABLE");
      expect(h.sendEmail).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["salon_not_found", 404],
    ["definition_not_found", 404],
    ["definition_inactive", 404],
    ["service_not_available", 404],
    ["demo_salon", 409],
  ])("odmowa %s → %i", async (error, status) => {
    h.issueVoucher.mockResolvedValue({ ok: false, error });
    expect((await post(order)).status).toBe(status);
  });

  it("429: limit zamówień salonu/adresu z Retry-After 3600; limit IP przed wszystkim", async () => {
    h.issueVoucher.mockResolvedValue({ ok: false, error: "rate_limited" });
    const res = await post(order);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");

    vi.clearAllMocks();
    h.strict.mockResolvedValue({ success: false, reset: 60_000 });
    const ip = await post(order);
    expect(ip.status).toBe(429);
    expect(ip.headers.get("Retry-After")).toBe("60");
    expect(h.issueVoucher).not.toHaveBeenCalled();
  });

  it("500: błąd bazy — stały komunikat, w logu tylko tożsamość błędu", async () => {
    h.issueVoucher.mockRejectedValue(new Error(`Failed query: insert into vouchers\nparams: ${BUYER_EMAIL}`));
    const res = await post(order);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się złożyć zamówienia. Spróbuj ponownie.");
    expect(logged()).not.toContain(BUYER_EMAIL);
  });
});
