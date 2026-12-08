/**
 * Rejestr bonów (PR bony 2b) na PRAWDZIWYM Postgresie: tylko odczyt.
 * 1. stany rejestru z bazy: oczekujący, aktywny, częściowo wykorzystany, wykorzystany, anulowany;
 *    filtr po stanie liczony w zapytaniu (ta sama reguła co `voucherRegistryState`);
 * 2. saldo z `vouchers` i suma z `voucher_redemptions` (kwota, liczba, ostatnie wykorzystanie);
 * 3. izolacja salonów: rejestr salonu A nie zawiera bonu salonu B; szczegóły bonu B w salonie A → null;
 * 4. szczegóły: historia zdarzeń (bez kont personelu) i wykorzystań z wizytą;
 * 5. detektor rozjazdu (Ethan, #744, warunek do 2b nr 3): samotny wiersz wykorzystania (rola migracji)
 *    → `balanceMismatch` w rejestrze i szczegółach, ostrzeżenie w logu bez kodu; następna realizacja
 *    tego bonu kończy się MHV11 bez zapisu (dług „samotny wiersz”: skutek zamknięty);
 * 6. źródło sprzedaży (Ryan #770, W2 i W4): sprzedaż w salonie → `in_salon`, osoba sprzedająca
 *    z karty pracownika (konto główne bez karty → nazwa null), e-mail salonu rozpoznany; zamówienie
 *    online → `online`; historia sprzedaży w salonie zawsze `issued` przed `payment_marked`
 *    (ten sam `created_at`; Ethan #770, uwaga 1).
 *
 * Mocki: logger, dostęp salonu. Baza, RLS, wyzwalacze i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-bony2b-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/vouchers-registry.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appointments, employees, salons, user, voucherDefinitions, voucherRedemptions, vouchers } from "@/lib/schema";
import { redeemVoucher } from "@/lib/server/voucher-redemption";
import { getVoucherDetails, listVoucherRegistry } from "@/lib/server/voucher-registry";
import { cancelVoucher, issueVoucher, markVoucherPayment, sellVoucherInSalon } from "@/lib/server/vouchers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const log = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({ logger: log }));
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
  readSalonWriteAccess: vi.fn(async () => ({ mode: "full" })),
}));

const RUN = randomUUID().slice(0, 8);
const OWNERS = ["a", "b"].map((s) => `it-bony2b-${RUN}-${s}`);
const [OWNER_A, OWNER_B] = OWNERS as [string, string];
const STAFF_A = { kind: "staff", userId: OWNER_A } as const;
const STAFF_B = { kind: "staff", userId: OWNER_B } as const;
const ids = { salonA: "", salonB: "", defA: "", defB: "", apptA: "" };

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

/** Zamówienie bonu 200 zł (stan oczekujący). */
async function ordered(salonId = ids.salonA, definitionId = ids.defA, actor: typeof STAFF_A | typeof STAFF_B = STAFF_A) {
  const r = await issueVoucher(salonId, {
    definitionId,
    buyerName: "Anna",
    buyerEmail: `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`,
    recipientName: "Ola",
    dedication: null,
    actor,
  });
  if (!r.ok) throw new Error(`issueVoucher: ${r.error}`);
  return r.voucherId;
}

/** Opłacony bon 200 zł i jego kod. */
async function paid(salonId = ids.salonA, definitionId = ids.defA, actor: typeof STAFF_A | typeof STAFF_B = STAFF_A) {
  const voucherId = await ordered(salonId, definitionId, actor);
  const m = await markVoucherPayment(salonId, voucherId, actor);
  if (!m.ok) throw new Error(`markVoucherPayment: ${m.error}`);
  return { voucherId, code: m.code };
}

const suite = h ? describe : describe.skip;

suite("bony 2b — rejestr i szczegóły bonu (tylko odczyt)", () => {
  const v = { pending: "", active: "", partial: "", used: "", cancelled: "", other: "" };

  beforeAll(async () => {
    const db = h!.db;
    for (const id of OWNERS) await db.insert(user).values({ id, name: "IT bony 2b", email: `${id}@example.invalid` });
    const salon = async (name: string, ownerId: string) =>
      (await db.insert(salons).values({ name: `IT bony2b ${name} ${RUN}`, ownerId, ...SALE_READY }).returning())[0]!.id;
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
    const [emp] = await db.insert(employees).values({ salonId: ids.salonA, firstName: "Ewa", lastName: "Test" }).returning();
    const start = new Date();
    const [a] = await db
      .insert(appointments)
      .values({ salonId: ids.salonA, employeeId: emp!.id, startTime: start, endTime: new Date(start.getTime() + 3_600_000) })
      .returning();
    ids.apptA = a!.id;

    v.pending = await ordered();
    v.active = (await paid()).voucherId;
    const partial = await paid();
    v.partial = partial.voucherId;
    const p1 = await redeemVoucher(ids.salonA, { code: partial.code, amountGr: 5000, appointmentId: ids.apptA }, STAFF_A);
    if (!p1.ok) throw new Error(`redeem: ${p1.error}`);
    const used = await paid();
    v.used = used.voucherId;
    const u1 = await redeemVoucher(ids.salonA, { code: used.code, amountGr: 20000, appointmentId: null }, STAFF_A);
    if (!u1.ok) throw new Error(`redeem: ${u1.error}`);
    v.cancelled = await ordered();
    const c = await cancelVoucher(ids.salonA, v.cancelled, STAFF_A, "pending_payment");
    if (!c.ok) throw new Error(`cancel: ${c.error}`);
    v.other = (await paid(ids.salonB, ids.defB, STAFF_B)).voucherId;
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, OWNERS));
    await h.end();
  });

  it("1–2. stany rejestru, salda i sumy wykorzystań z bazy; bez rozjazdu", async () => {
    log.warn.mockClear();
    const { items, truncated } = await listVoucherRegistry(ids.salonA, "all");
    expect(truncated).toBe(false);
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(v.pending)).toMatchObject({ state: "pending_payment", balanceGr: 20000, redeemedGr: 0, redemptionCount: 0, lastRedeemedAt: null });
    expect(byId.get(v.active)).toMatchObject({ state: "active", balanceGr: 20000, redeemedGr: 0 });
    expect(byId.get(v.partial)).toMatchObject({ state: "partially_used", balanceGr: 15000, redeemedGr: 5000, redemptionCount: 1 });
    expect(byId.get(v.partial)!.lastRedeemedAt).toBeInstanceOf(Date);
    expect(byId.get(v.used)).toMatchObject({ state: "used", balanceGr: 0, redeemedGr: 20000, redemptionCount: 1 });
    expect(byId.get(v.cancelled)).toMatchObject({ state: "cancelled" });
    for (const item of items) {
      expect(item.balanceMismatch).toBe(false);
      expect(item.reference).toMatch(/^MH-[0-9A-F]{6}$/);
      expect(item).not.toHaveProperty("codeHash");
      expect(item).not.toHaveProperty("dedication");
    }
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["pending_payment", "pending"],
    ["active", "active"],
    ["partially_used", "partial"],
    ["used", "used"],
    ["cancelled", "cancelled"],
  ] as const)("1. filtr %s w zapytaniu: tylko bony w tym stanie", async (state, key) => {
    const { items } = await listVoucherRegistry(ids.salonA, state);
    expect(items.map((i) => i.id)).toContain(v[key]);
    expect(items.every((i) => i.state === state)).toBe(true);
  });

  it("1. filtr expired: żaden z bonów testu nie jest przeterminowany", async () => {
    const { items } = await listVoucherRegistry(ids.salonA, "expired");
    expect(items).toEqual([]);
  });

  it("3. izolacja: rejestr A bez bonu B (i odwrotnie); szczegóły bonu B w salonie A → null", async () => {
    const a = await listVoucherRegistry(ids.salonA, "all");
    expect(a.items.map((i) => i.id)).not.toContain(v.other);
    const b = await listVoucherRegistry(ids.salonB, "all");
    expect(b.items.map((i) => i.id)).toEqual([v.other]);
    expect(await getVoucherDetails(ids.salonA, v.other)).toBeNull();
    expect(await getVoucherDetails(ids.salonB, v.partial)).toBeNull();
    expect(await getVoucherDetails(ids.salonA, randomUUID())).toBeNull();
  });

  it("4. szczegóły: zdarzenia po kolei bez kont, wykorzystanie z wizytą", async () => {
    const d = await getVoucherDetails(ids.salonA, v.partial);
    expect(d!.voucher).toMatchObject({ id: v.partial, state: "partially_used", balanceGr: 15000, redeemedGr: 5000 });
    expect(d!.events.map((e) => e.kind)).toEqual(["issued", "payment_marked", "redeemed"]);
    expect(d!.events[0]).toMatchObject({ kind: "issued", actorKind: "staff" });
    expect(d!.events.at(-1)).toMatchObject({ kind: "redeemed", previousValue: "20000", newValue: "15000", actorKind: "staff" });
    for (const e of d!.events) expect(e).not.toHaveProperty("actorUserId");
    expect(d!.redemptions).toHaveLength(1);
    expect(d!.redemptions[0]).toMatchObject({ amountGr: 5000, appointment: { id: ids.apptA, status: "scheduled" } });
  });

  it("5. samotny wiersz wykorzystania: rozjazd w rejestrze i szczegółach, ostrzeżenie bez kodu; realizacja → MHV11 bez zapisu", async () => {
    const { voucherId, code } = await paid();
    // Rola migracji: wiersz wykorzystania bez zdarzenia i bez zmiany salda (luka z rejestru długu, #744).
    await h!.db.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId, amountGr: 1000, redeemedBy: OWNER_A });
    log.warn.mockClear();

    const { items } = await listVoucherRegistry(ids.salonA, "all");
    expect(items.find((i) => i.id === voucherId)).toMatchObject({ balanceGr: 20000, redeemedGr: 1000, balanceMismatch: true });
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [message, ctx] = log.warn.mock.calls[0]!;
    expect(message).toContain("Balance mismatch");
    expect(ctx).toMatchObject({ salonId: ids.salonA, count: 1, voucherIds: [voucherId] });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(code);

    const d = await getVoucherDetails(ids.salonA, voucherId);
    expect(d!.voucher.balanceMismatch).toBe(true);

    expect(await sqlState(redeemVoucher(ids.salonA, { code, amountGr: 2000, appointmentId: null }, STAFF_A))).toBe("MHV11");
    const [after] = await h!.db.select({ balanceGr: vouchers.balanceGr }).from(vouchers).where(eq(vouchers.id, voucherId));
    expect(after!.balanceGr).toBe(20000);
    const rows = await h!.db.select({ id: voucherRedemptions.id }).from(voucherRedemptions).where(eq(voucherRedemptions.voucherId, voucherId));
    expect(rows).toHaveLength(1);
  });

  it("6. źródło sprzedaży i osoba sprzedająca; historia sprzedaży w salonie po kolei", async () => {
    const soldIds: string[] = [];
    for (let i = 0; i < 8; i++) {
      const s = await sellVoucherInSalon(ids.salonA, STAFF_A, { definitionId: ids.defA });
      if (!s.ok) throw new Error(`sellVoucherInSalon: ${s.error}`);
      soldIds.push(s.voucherId);
    }
    const online = await issueVoucher(ids.salonA, {
      definitionId: ids.defA,
      buyerName: "Anna",
      buyerEmail: SALE_READY.email,
      recipientName: null,
      dedication: null,
      actor: { kind: "buyer" },
    });
    if (!online.ok) throw new Error(`issueVoucher: ${online.error}`);

    const before = new Map((await listVoucherRegistry(ids.salonA, "all")).items.map((i) => [i.id, i]));
    expect(before.get(soldIds[0]!)).toMatchObject({
      saleChannel: "in_salon",
      seller: { userId: OWNER_A, name: null, isOwner: true },
      buyerName: "Sprzedaż w salonie",
      buyerEmailIsSalon: true,
    });
    // Zamówienie online z adresem równym e-mailowi salonu: to adres osoby kupującej, nie salonu.
    expect(before.get(online.voucherId)).toMatchObject({ saleChannel: "online", seller: null, buyerEmailIsSalon: false });

    for (const id of soldIds) {
      const d = await getVoucherDetails(ids.salonA, id);
      expect(d!.events.map((e) => e.kind)).toEqual(["issued", "payment_marked"]);
      expect(d!.events[0]!.createdAt.getTime()).toBe(d!.events[1]!.createdAt.getTime());
    }

    // Karta pracownika przypięta do konta → nazwa osoby sprzedającej; karta w salonie B nie wpływa.
    await h!.db.insert(employees).values({ salonId: ids.salonB, userId: OWNER_A, firstName: "Obca", lastName: "Karta" });
    await h!.db.insert(employees).values({ salonId: ids.salonA, userId: OWNER_A, firstName: "Iza", lastName: "Lada" });
    const after = (await listVoucherRegistry(ids.salonA, "all")).items.find((i) => i.id === soldIds[0]);
    expect(after!.seller).toEqual({ userId: OWNER_A, name: "Iza Lada", isOwner: true });
  });
});
