/**
 * Bony, część 2 (migracja 0034) na PRAWDZIWYM Postgresie: realizacja bonu i saldo.
 * 1. `redeemVoucher` częściowo i do zera: wiersz wykorzystania, zdarzenie 'redeemed' (saldo przed
 *    i po, aktor personel), stan 'used' dokładnie przy saldzie 0, kolejne wykorzystanie odmówione;
 * 2. niezmiennik: saldo = wartość początkowa − suma wykorzystań po każdym kroku;
 * 3. wyścig (warunek Ethana, #736): dwa równoczesne wykorzystania całego salda → najwyżej jedno
 *    udane; trzy równoczesne częściowe ponad saldo → udane tylko te, które się mieszczą;
 * 4. wyzwalacz MHV11: zmiana salda bez zdarzenia, bez wiersza wykorzystania, w górę, na bonie
 *    nieopłaconym — odmowa (rola migracji i rola aplikacji);
 * 5. wyzwalacz MHV12: stan 'used' przy saldzie > 0 — odmowa;
 * 6. izolacja: kod bonu salonu B w salonie A → nie znaleziono; wizyta salonu B → odmowa bez zapisu;
 *    wizyta własnego salonu zapisana przy wykorzystaniu;
 * 7. kształt zdarzenia 'redeemed' (CHECK): nowe saldo nie mniejsze niż stare → odmowa.
 *
 * Mocki: logger, dostęp salonu. Baza, RLS, wyzwalacze i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-bony2-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/vouchers-redemption.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appointments, employees, salons, user, voucherDefinitions, voucherEvents, voucherRedemptions, vouchers } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { findVoucherByCode, redeemVoucher } from "@/lib/server/voucher-redemption";
import { issueVoucher, markVoucherPayment } from "@/lib/server/vouchers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
  readSalonWriteAccess: vi.fn(async () => ({ mode: "full" })),
}));

const RUN = randomUUID().slice(0, 8);
const OWNERS = ["a", "b"].map((s) => `it-bony2-${RUN}-${s}`);
const [OWNER_A, OWNER_B] = OWNERS as [string, string];
const STAFF_A = { kind: "staff", userId: OWNER_A } as const;
const STAFF_B = { kind: "staff", userId: OWNER_B } as const;
const ids = { salonA: "", salonB: "", defA: "", defB: "", apptA: "", apptB: "" };

const SALE_READY = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  email: "salon@example.invalid",
  settingsJson: {
    modules: { giftVouchers: true },
    nip: "1234563218",
    sellerLegalName: "Anna Testowa Salon Testowy",
    privacyNoticeUrl: "https://example.invalid/rodo",
    vouchers: { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2026-12-07" },
  },
};

async function sqlState(p: PromiseLike<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { code?: unknown; cause?: { code?: unknown } };
    const code = typeof err.code === "string" ? err.code : err.cause?.code;
    return typeof code === "string" ? code : "brak-kodu";
  }
}

/** Opłacony bon salonu (200 zł) i jego kod; sprzedaż przez personel. */
async function paid(salonId = ids.salonA, definitionId = ids.defA, actor: typeof STAFF_A | typeof STAFF_B = STAFF_A) {
  const r = await issueVoucher(salonId, {
    definitionId,
    buyerName: "Anna",
    buyerEmail: `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`,
    recipientName: "Ola",
    dedication: null,
    actor,
  });
  if (!r.ok) throw new Error(`issueVoucher: ${r.error}`);
  const m = await markVoucherPayment(salonId, r.voucherId, actor);
  if (!m.ok) throw new Error(`markVoucherPayment: ${m.error}`);
  return { voucherId: r.voucherId, code: m.code };
}

async function state(voucherId: string) {
  const [v] = await h!.db
    .select({ status: vouchers.status, balanceGr: vouchers.balanceGr, initialValueGr: vouchers.initialValueGr })
    .from(vouchers)
    .where(eq(vouchers.id, voucherId));
  const [s] = await h!.db
    .select({ sum: sql<number>`coalesce(sum(${voucherRedemptions.amountGr}), 0)::int`, count: sql<number>`count(*)::int` })
    .from(voucherRedemptions)
    .where(eq(voucherRedemptions.voucherId, voucherId));
  return { ...v!, redeemedSum: s!.sum, redemptions: s!.count };
}

async function expectInvariant(voucherId: string) {
  const s = await state(voucherId);
  expect(s.balanceGr).toBe(s.initialValueGr - s.redeemedSum);
  expect(s.balanceGr).toBeGreaterThanOrEqual(0);
  return s;
}

const suite = h ? describe : describe.skip;

suite("bony, część 2 — realizacja i saldo (migracja 0034)", () => {
  beforeAll(async () => {
    const db = h!.db;
    for (const id of OWNERS) await db.insert(user).values({ id, name: "IT bony 2", email: `${id}@example.invalid` });
    const salon = async (name: string, ownerId: string) =>
      (await db.insert(salons).values({ name: `IT bony2 ${name} ${RUN}`, ownerId, ...SALE_READY }).returning())[0]!.id;
    ids.salonA = await salon("A", OWNER_A);
    ids.salonB = await salon("B", OWNER_B);
    const def = async (salonId: string, createdBy: string) =>
      (
        await db
          .insert(voucherDefinitions)
          .values({ salonId, kind: "amount", name: "Bon 200 zł", grossAmountGr: 20000, vatRate: "23", validityMonths: 12, createdBy })
          .returning()
      )[0]!.id;
    ids.defA = await def(ids.salonA, OWNER_A);
    ids.defB = await def(ids.salonB, OWNER_B);
    const appt = async (salonId: string) => {
      const [emp] = await db.insert(employees).values({ salonId, firstName: "Ewa", lastName: "Test" }).returning();
      const start = new Date();
      const [a] = await db
        .insert(appointments)
        .values({ salonId, employeeId: emp!.id, startTime: start, endTime: new Date(start.getTime() + 3_600_000) })
        .returning();
      return a!.id;
    };
    ids.apptA = await appt(ids.salonA);
    ids.apptB = await appt(ids.salonB);
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, OWNERS));
    await h.end();
  });

  it("1–2. częściowo, potem do zera: wiersze, zdarzenia, stan used przy 0, niezmiennik po każdym kroku", async () => {
    const { voucherId, code } = await paid();
    const initial = (await state(voucherId)).initialValueGr;
    expect(initial).toBe(20000);

    const first = await redeemVoucher(ids.salonA, { code, amountGr: 5000, appointmentId: null }, STAFF_A);
    expect(first).toMatchObject({ ok: true, amountGr: 5000, voucher: { balanceGr: 15000, status: "active" } });
    expect(await expectInvariant(voucherId)).toMatchObject({ balanceGr: 15000, redemptions: 1 });

    const rest = await redeemVoucher(ids.salonA, { code, amountGr: 15000, appointmentId: null }, STAFF_A);
    expect(rest).toMatchObject({ ok: true, voucher: { balanceGr: 0, status: "used" } });
    expect(await expectInvariant(voucherId)).toMatchObject({ balanceGr: 0, status: "used", redemptions: 2 });

    expect(await redeemVoucher(ids.salonA, { code, amountGr: 1, appointmentId: null }, STAFF_A)).toMatchObject({ ok: false, error: "used" });
    expect((await state(voucherId)).redemptions).toBe(2);

    const events = await h!.db
      .select({ kind: voucherEvents.kind, previousValue: voucherEvents.previousValue, newValue: voucherEvents.newValue, actorKind: voucherEvents.actorKind, actorUserId: voucherEvents.actorUserId })
      .from(voucherEvents)
      .where(sql`${voucherEvents.voucherId} = ${voucherId} and ${voucherEvents.kind} = 'redeemed'`)
      .orderBy(voucherEvents.createdAt);
    expect(events).toEqual([
      { kind: "redeemed", previousValue: "20000", newValue: "15000", actorKind: "staff", actorUserId: OWNER_A },
      { kind: "redeemed", previousValue: "15000", newValue: "0", actorKind: "staff", actorUserId: OWNER_A },
    ]);
  });

  it("ponad saldo: odmowa bez zapisu", async () => {
    const { voucherId, code } = await paid();
    expect(await redeemVoucher(ids.salonA, { code, amountGr: 20001, appointmentId: null }, STAFF_A)).toMatchObject({ ok: false, error: "insufficient_balance" });
    expect(await expectInvariant(voucherId)).toMatchObject({ balanceGr: 20000, redemptions: 0 });
  });

  it("3. wyścig: dwa równoczesne wykorzystania całego salda → najwyżej jedno udane", async () => {
    for (let round = 0; round < 3; round++) {
      const { voucherId, code } = await paid();
      const results = await Promise.all([
        redeemVoucher(ids.salonA, { code, amountGr: 20000, appointmentId: null }, STAFF_A),
        redeemVoucher(ids.salonA, { code, amountGr: 20000, appointmentId: null }, STAFF_A),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(await expectInvariant(voucherId)).toMatchObject({ balanceGr: 0, status: "used", redemptions: 1 });
    }
  });

  it("3. wyścig: trzy równoczesne częściowe po 80 zł z 200 zł → dwa udane, saldo 40 zł", async () => {
    const { voucherId, code } = await paid();
    const results = await Promise.all(
      [0, 1, 2].map(() => redeemVoucher(ids.salonA, { code, amountGr: 8000, appointmentId: null }, STAFF_A))
    );
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: "insufficient_balance" });
    expect(await expectInvariant(voucherId)).toMatchObject({ balanceGr: 4000, status: "active", redemptions: 2 });
  });

  it("4. MHV11: saldo bez zdarzenia, bez wykorzystania, w górę, na bonie nieopłaconym", async () => {
    const db = h!.db;
    const { voucherId } = await paid();
    // Bez zdarzenia — rola migracji i rola aplikacji.
    expect(await sqlState(db.update(vouchers).set({ balanceGr: 15000 }).where(eq(vouchers.id, voucherId)))).toBe("MHV11");
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ balanceGr: 15000 }).where(eq(vouchers.id, voucherId))))
    ).toBe("MHV11");
    // Zdarzenie bez wiersza wykorzystania: saldo nie zgadza się z sumą wykorzystań.
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId, kind: "redeemed", previousValue: "20000", newValue: "15000", actorKind: "staff", actorUserId: OWNER_A });
          await tx.update(vouchers).set({ balanceGr: 15000 }).where(eq(vouchers.id, voucherId));
        })
      )
    ).toBe("MHV11");
    // Wykorzystanie i zdarzenie z inną kwotą niż zmiana salda.
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId, amountGr: 1000, redeemedBy: OWNER_A });
          await tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId, kind: "redeemed", previousValue: "20000", newValue: "15000", actorKind: "staff", actorUserId: OWNER_A });
          await tx.update(vouchers).set({ balanceGr: 15000 }).where(eq(vouchers.id, voucherId));
        })
      )
    ).toBe("MHV11");
    // W górę (rola migracji, bez żadnych wierszy).
    expect(await sqlState(db.update(vouchers).set({ balanceGr: 20001 }).where(eq(vouchers.id, voucherId)))).toBe("MHV11");
    expect(await expectInvariant(voucherId)).toMatchObject({ balanceGr: 20000, redemptions: 0 });

    // Bon nieopłacony: saldo nie zmienia się nawet z kompletem wierszy.
    const pending = await issueVoucher(ids.salonA, {
      definitionId: ids.defA,
      buyerName: "Anna",
      buyerEmail: `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`,
      recipientName: "Ola",
      dedication: null,
      actor: STAFF_A,
    });
    if (!pending.ok) throw new Error(pending.error);
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId: pending.voucherId, amountGr: 5000, redeemedBy: OWNER_A });
          await tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId: pending.voucherId, kind: "redeemed", previousValue: "20000", newValue: "15000", actorKind: "staff", actorUserId: OWNER_A });
          await tx.update(vouchers).set({ balanceGr: 15000 }).where(eq(vouchers.id, pending.voucherId));
        })
      )
    ).toBe("MHV11");
  });

  it("5. MHV12: stan used przy saldzie > 0 — odmowa", async () => {
    const { voucherId } = await paid();
    expect(await sqlState(h!.db.update(vouchers).set({ status: "used" }).where(eq(vouchers.id, voucherId)))).toBe("MHV12");
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ status: "used" }).where(eq(vouchers.id, voucherId))))
    ).toBe("MHV12");
    expect((await state(voucherId)).status).toBe("active");
  });

  it("6. izolacja: kod salonu B w salonie A nie istnieje; wizyta salonu B odmówiona; własna zapisana", async () => {
    const b = await paid(ids.salonB, ids.defB, STAFF_B);
    expect(await findVoucherByCode(ids.salonA, b.code)).toBeNull();
    expect(await redeemVoucher(ids.salonA, { code: b.code, amountGr: 100, appointmentId: null }, STAFF_A)).toEqual({ ok: false, error: "not_found" });
    expect(await findVoucherByCode(ids.salonB, b.code)).toMatchObject({ id: b.voucherId, balanceGr: 20000 });
    expect(await expectInvariant(b.voucherId)).toMatchObject({ balanceGr: 20000, redemptions: 0 });

    const a = await paid();
    expect(await redeemVoucher(ids.salonA, { code: a.code, amountGr: 100, appointmentId: ids.apptB }, STAFF_A)).toMatchObject({ ok: false, error: "appointment_not_found" });
    expect((await state(a.voucherId)).redemptions).toBe(0);
    expect(await redeemVoucher(ids.salonA, { code: a.code, amountGr: 100, appointmentId: ids.apptA }, STAFF_A)).toMatchObject({ ok: true });
    const [row] = await h!.db.select({ appointmentId: voucherRedemptions.appointmentId, redeemedBy: voucherRedemptions.redeemedBy }).from(voucherRedemptions).where(eq(voucherRedemptions.voucherId, a.voucherId));
    expect(row).toEqual({ appointmentId: ids.apptA, redeemedBy: OWNER_A });
  });

  it("7. CHECK kształtu 'redeemed': nowe saldo musi być mniejsze, liczby całkowite", async () => {
    const { voucherId } = await paid();
    for (const [previousValue, newValue] of [["100", "100"], ["100", "200"], ["abc", "0"], ["100", null]] as const) {
      expect(
        await sqlState(
          h!.db.insert(voucherEvents).values({ salonId: ids.salonA, voucherId, kind: "redeemed", previousValue, newValue, actorKind: "staff", actorUserId: OWNER_A })
        )
      ).toBe("23514");
    }
    expect(
      await sqlState(
        h!.db.insert(voucherEvents).values({ salonId: ids.salonA, voucherId, kind: "redeemed", previousValue: "100", newValue: "50", actorKind: "system" })
      )
    ).toBe("23514");
  });
});
