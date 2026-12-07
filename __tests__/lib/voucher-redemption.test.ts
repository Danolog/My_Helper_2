/**
 * Realizacja bonu bez bazy (PR bony, część 2): reguła odmowy, przebieg `redeemVoucher` i
 * `findVoucherByCode` na atrapie transakcji (kolejność zapisów, filtr po salonie, wycofanie przy
 * braku wiersza z warunkowego UPDATE), walidacja ciała i limit prób kodu.
 * Prawdziwą bazę, wyzwalacz (MHV11, MHV12), wyścig i niezmiennik salda sprawdza
 * `__tests__/pg/vouchers-redemption.pg.test.ts` (CI).
 */
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    results: [] as unknown[],
    calls: [] as Array<{ op: string; values?: unknown; set?: unknown; where?: unknown; forArgs?: unknown[] }>,
    rolledBack: false,
  };
  function chain(op: string) {
    const call: { op: string; values?: unknown; set?: unknown; where?: unknown; forArgs?: unknown[] } = { op };
    state.calls.push(call);
    const proxy: unknown = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            const next = state.results.shift();
            return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
              next instanceof Error ? Promise.reject(next).then(res, rej) : Promise.resolve(next).then(res, rej);
          }
          return (...args: unknown[]) => {
            if (prop === "values") call.values = args[0];
            if (prop === "set") call.set = args[0];
            if (prop === "where") call.where = args[0];
            if (prop === "for") call.forArgs = args;
            return proxy;
          };
        },
      }
    );
    return proxy;
  }
  const tx = {
    select: () => chain("select"),
    insert: () => chain("insert"),
    update: () => chain("update"),
  };
  return {
    state,
    tx,
    forSalon: vi.fn((_salonId: string) => ({
      raw: async (fn: (tx: unknown) => Promise<unknown>) => {
        try {
          return await fn(tx);
        } catch (e) {
          state.rolledBack = true;
          throw e;
        }
      },
    })),
  };
});

vi.mock("@/lib/server/repository", () => ({ forSalon: h.forSalon }));

import {
  recordFailedVoucherCodeAttempt,
  resetVoucherCodeAttemptsForTests,
  voucherCodeAttemptAllowed,
  VOUCHER_CODE_USER_FAILED_LIMIT,
} from "@/lib/server/voucher-code-attempts";
import { findVoucherByCode, redeemVoucher, voucherRedeemRefusal } from "@/lib/server/voucher-redemption";
import { hashVoucherCode } from "@/lib/vouchers/code";
import { VOUCHER_REDEEM_REFUSAL_MESSAGES, voucherRedeemSchema } from "@/lib/vouchers/redeem-schema";

const SALON = "00000000-0000-4000-8000-00000000000a";
const VOUCHER = "00000000-0000-4000-8000-0000000000b1";
const APPOINTMENT = "00000000-0000-4000-8000-0000000000c1";
const CODE = "ABCDEFGHJKLMNPQR";
const STAFF = { kind: "staff", userId: "user-1" } as const;
const dialect = new PgDialect();
const sqlText = (w: unknown) => dialect.sqlToQuery(w as SQL).sql;
const sqlParams = (w: unknown) => dialect.sqlToQuery(w as SQL).params;

const row = (over: Record<string, unknown> = {}) => ({
  id: VOUCHER,
  title: "Bon 200 zł",
  kind: "amount",
  vatKind: "multi_purpose",
  serviceName: null,
  status: "active",
  initialValueGr: 20000,
  balanceGr: 20000,
  validUntil: new Date("2027-12-07T10:00:00Z"),
  recipientName: "Ola",
  validNow: true,
  ...over,
});

const ops = () => h.state.calls.map((c) => c.op);

beforeEach(() => {
  h.state.results = [];
  h.state.calls = [];
  h.state.rolledBack = false;
  h.forSalon.mockClear();
});

describe("voucherRedeemRefusal", () => {
  const base = { status: "active" as const, kind: "amount" as const, balanceGr: 5000 };
  it("bon aktywny: sprawdzenie bez kwoty i kwota do salda włącznie → null", () => {
    expect(voucherRedeemRefusal(base, null)).toBeNull();
    expect(voucherRedeemRefusal(base, 1)).toBeNull();
    expect(voucherRedeemRefusal(base, 5000)).toBeNull();
  });
  it("kwota ponad saldo → insufficient_balance; bon na usługę tylko w całości", () => {
    expect(voucherRedeemRefusal(base, 5001)).toBe("insufficient_balance");
    expect(voucherRedeemRefusal({ ...base, kind: "service" }, 4999)).toBe("service_whole_only");
    expect(voucherRedeemRefusal({ ...base, kind: "service" }, 5000)).toBeNull();
  });
  it("stany: nieopłacony, wykorzystany, przeterminowany, anulowany — także bez kwoty", () => {
    expect(voucherRedeemRefusal({ ...base, status: "pending_payment" }, null)).toBe("not_paid");
    expect(voucherRedeemRefusal({ ...base, status: "used" }, 1)).toBe("used");
    expect(voucherRedeemRefusal({ ...base, status: "expired" }, 1)).toBe("expired");
    expect(voucherRedeemRefusal({ ...base, status: "cancelled" }, null)).toBe("cancelled");
  });
  it("każda odmowa ma komunikat", () => {
    for (const r of ["not_paid", "used", "expired", "cancelled", "insufficient_balance", "service_whole_only"] as const) {
      expect(VOUCHER_REDEEM_REFUSAL_MESSAGES[r].length).toBeGreaterThan(10);
    }
  });
});

describe("findVoucherByCode", () => {
  it("szuka po skrócie kodu W salonie z sesji (forSalon + jawny filtr), bez kodu w zapytaniu", async () => {
    h.state.results = [[row()]];
    const found = await findVoucherByCode(SALON, CODE);
    expect(found).toMatchObject({ id: VOUCHER, status: "active", balanceGr: 20000, vatKind: "multi_purpose" });
    expect(found).not.toHaveProperty("validNow");
    expect(h.forSalon).toHaveBeenCalledWith(SALON);
    const where = h.state.calls[0]!.where;
    expect(sqlText(where)).toMatch(/"vouchers"\."code_hash" = \$\d+ and "vouchers"\."salon_id" = \$\d+/);
    expect(sqlParams(where)).toEqual([hashVoucherCode(CODE), SALON]);
    expect(JSON.stringify(sqlParams(where))).not.toContain(CODE);
  });
  it("aktywny po dacie ważności → expired; bon na kwotę bez nazwy usługi; brak → null", async () => {
    h.state.results = [[row({ validNow: false, serviceName: "Strzyżenie" })]];
    expect(await findVoucherByCode(SALON, CODE)).toMatchObject({ status: "expired", serviceName: null });
    h.state.results = [[]];
    expect(await findVoucherByCode(SALON, CODE)).toBeNull();
  });
  it("kod w złym formacie → wyjątek (trasa sprawdza format wcześniej)", async () => {
    await expect(findVoucherByCode(SALON, "nie-kod")).rejects.toThrow();
  });
});

describe("redeemVoucher", () => {
  const input = { code: CODE, amountGr: 5000, appointmentId: null };

  it("kolejność: blokada bonu → wykorzystanie → zdarzenie redeemed (saldo przed i po) → warunkowe UPDATE", async () => {
    h.state.results = [[row()], [{ id: "red-1" }], undefined, [{ balanceGr: 15000, status: "active" }]];
    const r = await redeemVoucher(SALON, input, STAFF);
    expect(r).toMatchObject({ ok: true, redemptionId: "red-1", amountGr: 5000, voucher: { balanceGr: 15000, status: "active" } });
    expect(ops()).toEqual(["select", "insert", "insert", "update"]);
    expect(h.state.calls[0]!.forArgs?.[0]).toBe("update");
    expect(h.state.calls[1]!.values).toEqual({ salonId: SALON, voucherId: VOUCHER, appointmentId: null, amountGr: 5000, redeemedBy: "user-1" });
    expect(h.state.calls[2]!.values).toMatchObject({
      salonId: SALON,
      voucherId: VOUCHER,
      kind: "redeemed",
      previousValue: "20000",
      newValue: "15000",
      actorKind: "staff",
      actorUserId: "user-1",
    });
    const where = sqlText(h.state.calls[3]!.where);
    expect(where).toContain('"vouchers"."status" = $');
    expect(where).toContain('"vouchers"."valid_until" > now()');
    expect(where).toContain('"vouchers"."balance_gr" >= $');
    expect(sqlParams(h.state.calls[3]!.where)).toContain(SALON);
  });

  it("całe saldo → stan used w tym samym UPDATE (CASE przy saldzie 0)", async () => {
    h.state.results = [[row({ balanceGr: 5000 })], [{ id: "red-1" }], undefined, [{ balanceGr: 0, status: "used" }]];
    const r = await redeemVoucher(SALON, input, STAFF);
    expect(r).toMatchObject({ ok: true, voucher: { balanceGr: 0, status: "used" } });
    const set = h.state.calls[3]!.set as { status: unknown; balanceGr: unknown };
    expect(sqlText(set.status)).toContain("'used'");
    expect(h.state.calls[2]!.values).toMatchObject({ previousValue: "5000", newValue: "0" });
  });

  it("warunkowe UPDATE bez wiersza → wycofanie transakcji i odmowa insufficient_balance", async () => {
    h.state.results = [[row()], [{ id: "red-1" }], undefined, []];
    const r = await redeemVoucher(SALON, input, STAFF);
    expect(r).toEqual({ ok: false, error: "insufficient_balance" });
    expect(h.state.rolledBack).toBe(true);
  });

  it("kod nieznany w salonie → not_found bez zapisu", async () => {
    h.state.results = [[]];
    expect(await redeemVoucher(SALON, input, STAFF)).toEqual({ ok: false, error: "not_found" });
    expect(ops()).toEqual(["select"]);
  });

  it("odmowy biznesowe bez zapisu: saldo za małe, stan, bon na usługę nie w całości", async () => {
    h.state.results = [[row({ balanceGr: 4000 })]];
    expect(await redeemVoucher(SALON, input, STAFF)).toMatchObject({ ok: false, error: "insufficient_balance" });
    h.state.results = [[row({ status: "used", balanceGr: 0 })]];
    expect(await redeemVoucher(SALON, input, STAFF)).toMatchObject({ ok: false, error: "used" });
    h.state.results = [[row({ validNow: false })]];
    expect(await redeemVoucher(SALON, input, STAFF)).toMatchObject({ ok: false, error: "expired" });
    h.state.results = [[row({ kind: "service", serviceName: "Strzyżenie" })]];
    expect(await redeemVoucher(SALON, input, STAFF)).toMatchObject({ ok: false, error: "service_whole_only" });
    expect(ops().every((op) => op === "select")).toBe(true);
  });

  it("wizyta: tylko z salonu wykonującego (filtr po salonie); brak → appointment_not_found bez zapisu", async () => {
    h.state.results = [[row()], []];
    const r = await redeemVoucher(SALON, { ...input, appointmentId: APPOINTMENT }, STAFF);
    expect(r).toMatchObject({ ok: false, error: "appointment_not_found" });
    expect(sqlParams(h.state.calls[1]!.where)).toEqual([APPOINTMENT, SALON]);
    expect(ops()).toEqual(["select", "select"]);

    h.state.calls = [];
    h.state.results = [[row()], [{ id: APPOINTMENT }], [{ id: "red-1" }], undefined, [{ balanceGr: 15000, status: "active" }]];
    expect(await redeemVoucher(SALON, { ...input, appointmentId: APPOINTMENT }, STAFF)).toMatchObject({ ok: true });
    expect(h.state.calls[2]!.values).toMatchObject({ appointmentId: APPOINTMENT });
  });

  it("błąd bazy przechodzi dalej (trasa → 500)", async () => {
    h.state.results = [[row()], new Error("connection refused")];
    await expect(redeemVoucher(SALON, input, STAFF)).rejects.toThrow("connection refused");
  });
});

describe("voucherRedeemSchema", () => {
  it("check i redeem: poprawne ciała", () => {
    expect(voucherRedeemSchema.safeParse({ action: "check", code: " abcd-efgh " }).success).toBe(true);
    expect(voucherRedeemSchema.safeParse({ action: "redeem", code: CODE, amountGr: 1 }).success).toBe(true);
    expect(voucherRedeemSchema.safeParse({ action: "redeem", code: CODE, amountGr: 100, appointmentId: null }).success).toBe(true);
  });
  it("odrzuca: brak kodu, kod za długi, kwota ułamkowa/zero/za duża, pola nadmiarowe, nieznane działanie", () => {
    expect(voucherRedeemSchema.safeParse({ action: "check", code: "  " }).success).toBe(false);
    expect(voucherRedeemSchema.safeParse({ action: "check", code: "A".repeat(41) }).success).toBe(false);
    expect(voucherRedeemSchema.safeParse({ action: "redeem", code: CODE, amountGr: 1.5 }).success).toBe(false);
    expect(voucherRedeemSchema.safeParse({ action: "redeem", code: CODE, amountGr: 0 }).success).toBe(false);
    expect(voucherRedeemSchema.safeParse({ action: "redeem", code: CODE, amountGr: 20_000_001 }).success).toBe(false);
    expect(voucherRedeemSchema.safeParse({ action: "check", code: CODE, salonId: SALON }).success).toBe(false);
    expect(voucherRedeemSchema.safeParse({ action: "cancel", code: CODE }).success).toBe(false);
  });
});

describe("limit prób kodu", () => {
  beforeEach(() => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    resetVoucherCodeAttemptsForTests();
  });
  it("podgląd nie liczy; po limicie nieudanych prób konto zablokowane, inne konto i inny salon nie", async () => {
    for (let i = 0; i < 50; i++) expect((await voucherCodeAttemptAllowed(SALON, "u1")).allowed).toBe(true);
    for (let i = 0; i < VOUCHER_CODE_USER_FAILED_LIMIT; i++) await recordFailedVoucherCodeAttempt(SALON, "u1");
    const blocked = await voucherCodeAttemptAllowed(SALON, "u1");
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) expect(blocked.retryAfterMs).toBeGreaterThan(0);
    expect((await voucherCodeAttemptAllowed(SALON, "u2")).allowed).toBe(true);
    expect((await voucherCodeAttemptAllowed("other-salon", "u1")).allowed).toBe(true);
  });
});
