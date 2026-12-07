/**
 * API realizacji bonu (PR bony, część 2): POST /api/vouchers/redeem (check / redeem).
 *
 * Przez prawdziwą bramkę (requireSalonStaff, requireVoucherStaff) — krawędzie z salon-staff-harness
 * (sesja, pule bazy), stan modułów, tryb tylko do odczytu. Funkcje serwera realizacji mockowane
 * (sprawdza je voucher-redemption.test i vouchers-redemption.pg w CI); czysta reguła odmowy
 * i limit prób prawdziwe (licznik w pamięci, bez Upstash). Salon zawsze z sesji; właściciel
 * i recepcja tak, pracownik nie. Dane fikcyjne.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/vouchers/redeem/route";
import {
  resetVoucherCodeAttemptsForTests,
  VOUCHER_CODE_SALON_FAILED_LIMIT,
  VOUCHER_CODE_USER_FAILED_LIMIT,
} from "@/lib/server/voucher-code-attempts";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  return {
    m,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    getSalonModules: vi.fn(),
    requireWritableSalon: vi.fn(),
    findVoucherByCode: vi.fn(),
    redeemVoucher: vi.fn(),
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
vi.mock("@/lib/server/voucher-redemption", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/voucher-redemption")>()),
  findVoucherByCode: h.findVoucherByCode,
  redeemVoucher: h.redeemVoucher,
}));

const { m } = h;
const CODE = "ABCD-EFGH-JKLM-NPQR";
const CANONICAL = "ABCDEFGHJKLMNPQR";
const VOUCHER_ID = "66666666-6666-4666-8666-666666666666";
const APPOINTMENT = "77777777-7777-4777-8777-777777777777";

const voucher = (over: Record<string, unknown> = {}) => ({
  id: VOUCHER_ID,
  title: "Bon 200 zł",
  kind: "amount",
  vatKind: "multi_purpose",
  serviceName: null,
  status: "active",
  initialValueGr: 20000,
  balanceGr: 20000,
  validUntil: new Date("2027-12-07T10:00:00Z"),
  recipientName: "Ola",
  ...over,
});

/**
 * Kontekst salonu z uprzęży starcza na jedno żądanie: testy z kilkoma żądaniami jednej osoby
 * ustawiają `actAs`, a `post` odnawia sesję przed każdym żądaniem.
 */
let actAs: (() => void) | null = null;
const post = (body: unknown) => {
  actAs?.();
  return POST(
    new Request("http://localhost/api/vouchers/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
};
const logged = () => JSON.stringify([h.logger.info.mock.calls, h.logger.warn.mock.calls, h.logger.error.mock.calls]);

beforeEach(() => {
  m.reset();
  actAs = null;
  vi.clearAllMocks();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  resetVoucherCodeAttemptsForTests();
  h.getSalonModules.mockResolvedValue({ giftVouchers: true });
  h.requireWritableSalon.mockResolvedValue(null);
  h.findVoucherByCode.mockResolvedValue(voucher());
  h.redeemVoucher.mockResolvedValue({
    ok: true,
    redemptionId: "88888888-8888-4888-8888-888888888888",
    amountGr: 5000,
    voucher: voucher({ balanceGr: 15000 }),
  });
});

describe("POST /api/vouchers/redeem — dostęp", () => {
  it("401 bez sesji; 403 pracownik; 403 MODULE_DISABLED; 404 konto bez salonu; nic nie czyta bonów", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await post({ action: "check", code: CODE })).status).toBe(401);
    m.asStaffOf(SALON_A, "employee");
    expect((await post({ action: "check", code: CODE })).status).toBe(403);
    m.asOwnerOf(SALON_A);
    h.getSalonModules.mockResolvedValue({ giftVouchers: false });
    const off = await post({ action: "check", code: CODE });
    expect(off.status).toBe(403);
    expect((await off.json()).code).toBe("MODULE_DISABLED");
    h.getSalonModules.mockResolvedValue({ giftVouchers: true });
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await post({ action: "check", code: CODE })).status).toBe(404);
    expect(h.findVoucherByCode).not.toHaveBeenCalled();
    expect(h.redeemVoucher).not.toHaveBeenCalled();
  });

  it("200 check: recepcja i właściciel; salon z sesji, kod w postaci kanonicznej; kod nie w logach", async () => {
    for (const asRole of [() => m.asStaffOf(SALON_A, "receptionist"), () => m.asOwnerOf(SALON_A)]) {
      asRole();
      const res = await post({ action: "check", code: ` ${CODE.toLowerCase()} ` });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data).toMatchObject({ redeemable: true, refusal: null, message: null });
      expect(body.data.voucher).toMatchObject({ id: VOUCHER_ID, balanceGr: 20000 });
      expect(h.findVoucherByCode).toHaveBeenLastCalledWith(SALON_A, CANONICAL);
    }
    expect(logged()).not.toContain(CANONICAL);
    expect(logged()).not.toContain(CODE);
  });
});

describe("POST /api/vouchers/redeem — check", () => {
  it("200 check: bon nieopłacony, wykorzystany, przeterminowany, anulowany → redeemable false z komunikatem", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    const cases = [
      ["pending_payment", "not_paid"],
      ["used", "used"],
      ["expired", "expired"],
      ["cancelled", "cancelled"],
    ] as const;
    for (const [status, refusal] of cases) {
      h.findVoucherByCode.mockResolvedValueOnce(voucher({ status }));
      const body = await (await post({ action: "check", code: CODE })).json();
      expect(body.data.redeemable).toBe(false);
      expect(body.data.refusal).toBe(refusal);
      expect(typeof body.data.message).toBe("string");
    }
  });

  it("400: puste ciało, nieznane działanie, kod spoza alfabetu (liczony do limitu), pole nadmiarowe", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    expect((await post("nie-json")).status).toBe(400);
    expect((await post({ action: "delete", code: CODE })).status).toBe(400);
    expect((await post({ action: "check", code: CODE, salonId: SALON_A })).status).toBe(400);
    const bad = await post({ action: "check", code: "ABCD-EFGH-JKLM-NPQ0" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).details.code).toBeDefined();
    expect(h.findVoucherByCode).not.toHaveBeenCalled();
  });

  it("404: kod nieznany w salonie (także bon innego salonu) — jeden komunikat", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    h.findVoucherByCode.mockResolvedValue(null);
    const res = await post({ action: "check", code: CODE });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Nie znaleziono bonu o tym kodzie w Twoim salonie");
  });

  it("429: po wyczerpaniu nieudanych prób konta; udane sprawdzenia nie zużywają limitu; Retry-After", async () => {
    actAs = () => m.asStaffOf(SALON_A, "receptionist", "rec-1");
    for (let i = 0; i < 3 * VOUCHER_CODE_USER_FAILED_LIMIT; i++) {
      expect((await post({ action: "check", code: CODE })).status).toBe(200);
    }
    h.findVoucherByCode.mockResolvedValue(null);
    for (let i = 0; i < VOUCHER_CODE_USER_FAILED_LIMIT; i++) {
      expect((await post({ action: "check", code: CODE })).status).toBe(404);
    }
    const limited = await post({ action: "check", code: CODE });
    expect(limited.status).toBe(429);
    expect((await limited.json()).code).toBe("RATE_LIMITED");
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    // Także właściwy kod i wykorzystanie są zablokowane, bez zapytania do bazy.
    h.findVoucherByCode.mockClear();
    h.findVoucherByCode.mockResolvedValue(voucher());
    expect((await post({ action: "check", code: CODE })).status).toBe(429);
    expect((await post({ action: "redeem", code: CODE, amountGr: 100 })).status).toBe(429);
    expect(h.findVoucherByCode).not.toHaveBeenCalled();
    expect(h.redeemVoucher).not.toHaveBeenCalled();
  });

  it("429: limit salonu łączy konta (inne konto tego salonu też zablokowane)", async () => {
    h.findVoucherByCode.mockResolvedValue(null);
    let user = 0;
    for (let i = 0; i < VOUCHER_CODE_SALON_FAILED_LIMIT; i++) {
      if (i % VOUCHER_CODE_USER_FAILED_LIMIT === 0) user++;
      m.asStaffOf(SALON_A, "receptionist", `rec-${user}`);
      expect((await post({ action: "check", code: CODE })).status).toBe(404);
    }
    m.asStaffOf(SALON_A, "receptionist", "rec-new");
    expect((await post({ action: "check", code: CODE })).status).toBe(429);
  });
});

describe("POST /api/vouchers/redeem — redeem", () => {
  it("200: kwota i wizyta do funkcji, aktor z sesji; odpowiedź z saldem; log bez kodu", async () => {
    actAs = () => m.asStaffOf(SALON_A, "receptionist", "rec-1");
    const res = await post({ action: "redeem", code: CODE, amountGr: 5000, appointmentId: APPOINTMENT });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.voucher.balanceGr).toBe(15000);
    expect(body.data.amountGr).toBe(5000);
    expect(h.redeemVoucher).toHaveBeenCalledWith(
      SALON_A,
      { code: CANONICAL, amountGr: 5000, appointmentId: APPOINTMENT },
      { kind: "staff", userId: "rec-1" }
    );
    expect(h.logger.info).toHaveBeenCalledWith("[Vouchers API] Voucher redeemed", expect.objectContaining({ salonId: SALON_A, amountGr: 5000 }));
    expect(logged()).not.toContain(CANONICAL);
  });

  it("400: kwota ułamkowa, zero, ujemna, za duża, tekst; wizyta nie-uuid; wizyta spoza salonu", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    for (const amountGr of [12.5, 0, -100, 20_000_001, "100"]) {
      expect((await post({ action: "redeem", code: CODE, amountGr })).status).toBe(400);
    }
    expect((await post({ action: "redeem", code: CODE, amountGr: 100, appointmentId: "x" })).status).toBe(400);
    expect(h.redeemVoucher).not.toHaveBeenCalled();
    h.redeemVoucher.mockResolvedValue({ ok: false, error: "appointment_not_found" });
    const res = await post({ action: "redeem", code: CODE, amountGr: 100, appointmentId: APPOINTMENT });
    expect(res.status).toBe(400);
    expect((await res.json()).details.appointmentId).toBeDefined();
  });

  it("403: salon tylko do odczytu — bez zapisu", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    const { NextResponse } = await import("next/server");
    h.requireWritableSalon.mockResolvedValue(NextResponse.json({ success: false }, { status: 403 }));
    expect((await post({ action: "redeem", code: CODE, amountGr: 100 })).status).toBe(403);
    expect(h.redeemVoucher).not.toHaveBeenCalled();
  });

  it("404: kod nieznany przy wykorzystaniu (liczony do limitu)", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    h.redeemVoucher.mockResolvedValue({ ok: false, error: "not_found" });
    expect((await post({ action: "redeem", code: CODE, amountGr: 100 })).status).toBe(404);
  });

  it("409: saldo za małe, bon na usługę nie w całości, stan — z powodem i komunikatem", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    for (const error of ["insufficient_balance", "service_whole_only", "used", "expired", "cancelled", "not_paid"]) {
      h.redeemVoucher.mockResolvedValueOnce({ ok: false, error, voucher: voucher() });
      const res = await post({ action: "redeem", code: CODE, amountGr: 100 });
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.reason).toBe(error);
      expect(body.code).toBe("VOUCHER_NOT_REDEEMABLE");
      expect(body.error.length).toBeGreaterThan(5);
    }
  });

  it("500: błąd bazy — stały komunikat, bez kodu w logu", async () => {
    actAs = () => m.asOwnerOf(SALON_A);
    h.redeemVoucher.mockRejectedValue(new Error(`connection refused ${CANONICAL}`));
    const res = await post({ action: "redeem", code: CODE, amountGr: 100 });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się obsłużyć bonu");
    expect(logged()).not.toContain(CANONICAL);
  });
});
