/**
 * Bony 1b-ii (migracja 0032) na PRAWDZIWYM Postgresie: wymuszenia bazy przed zamówieniem publicznym
 * i funkcje serwera `src/lib/server/vouchers.ts` dla zamówienia i panelu.
 * 1. anulowanie tylko ze zdarzeniem tej samej transakcji (MHV08), także pod rolą aplikacji;
 *    `cancelVoucher` (personel i system) zapisuje zdarzenie ze starym stanem;
 * 2. zmiana ustawionej daty ważności tylko ze zdarzeniem 'validity_extended' z tą samą starą i nową
 *    datą (MHV09), także pod rolą aplikacji;
 * 3. skrót kodu zmienia się tylko razem z oznaczeniem wpłaty (MHV10); `markVoucherPayment` losuje
 *    nowy kod, a kod z zamówienia przestaje pasować;
 * 4. zamówienie kupującej (`issueVoucher` z kupującą): salon demo, moduł wyłączony, brak danych
 *    sprzedawcy (z klauzulą informacyjną https), brak numeru BLIK bonów albo daty potwierdzenia → odmowa bez zapisu; komplet →
 *    bon z danymi sprzedaży; personel salonu warunków sprzedaży online nie potrzebuje;
 * 5. limity zamówień: 3 na adres e-mail (bez względu na wielkość liter), 20 na salon w 24 h;
 *    anulowanie zamówienia nie zwalnia limitu (liczą się bony z okna bez względu na stan);
 * 6. oferta publiczna (`voucherSaleOffer`) i lista panelu (`listVouchers`) z izolacją salonów;
 * 7. (0033) nowy kod po wpłacie tylko ze zdarzeniem 'code_reissued' tej samej transakcji (MHV10);
 *    `reissueVoucherCode` unieważnia stary kod; `pdfSent` na liście po wysyłce i po nowym kodzie;
 *    kształt zdarzeń 'code_reissued' / 'code_sent'; dane do PDF tylko dla aktywnego bonu salonu;
 * 8. anulowanie z oczekiwanym stanem: wyścig z oznaczeniem wpłaty nie anuluje opłaconego bonu.
 *
 * Mocki: logger. Baza, RLS, wyzwalacze i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-bony1b2-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/vouchers-order.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { salons, services, user, voucherDefinitions, voucherEvents, vouchers } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  cancelVoucher,
  issueVoucher,
  listVouchers,
  markVoucherPayment,
  readVoucherForDelivery,
  recordVoucherCodeSent,
  reissueVoucherCode,
  voucherSaleOffer,
  VOUCHER_ORDER_SALON_DAILY_LIMIT,
} from "@/lib/server/vouchers";
import { hashVoucherCode, newVoucherCode } from "@/lib/vouchers/code";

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
vi.mock("@/lib/vouchers/sale-texts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vouchers/sale-texts")>()),
  // Blokada sprzedaży online do części B otwarta: test sprawdza warunki i limity za nią.
  VOUCHER_ONLINE_SALE_OPEN: true,
}));

const RUN = randomUUID().slice(0, 8);
const OWNERS = ["a", "b", "d", "e"].map((s) => `it-bony1b2-${RUN}-${s}`);
const [OWNER_A, OWNER_B, OWNER_D, OWNER_E] = OWNERS as [string, string, string, string];
const STAFF_A = { kind: "staff", userId: OWNER_A } as const;
const BUYER = { kind: "buyer" } as const;
const ids = { salonA: "", salonB: "", salonD: "", salonE: "", defA: "", defB: "", defD: "", defE: "" };

const NOTICE = "https://example.invalid/rodo";
const BLIK = { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2026-12-07" };
/** Komplet warunków sprzedaży online (NIP z poprawną sumą kontrolną, dane fikcyjne). */
const SALE_READY = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  email: "salon@example.invalid",
  settingsJson: { modules: { giftVouchers: true }, nip: "1234563218", privacyNoticeUrl: NOTICE, vouchers: BLIK },
};

const ORDER = { buyerName: "Anna", buyerEmail: "kupujaca@example.invalid", recipientName: "Ola", dedication: "Wszystkiego dobrego" };

type NewDefinition = typeof voucherDefinitions.$inferInsert;
const definition = (salonId: string, createdBy: string, over: Partial<NewDefinition> = {}): NewDefinition => ({
  salonId,
  kind: "amount",
  name: "Bon 200 zł",
  netAmountGr: 16260,
  vatRate: "23",
  validityMonths: 12,
  createdBy,
  ...over,
});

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

/**
 * Zamówienie kupującej. Domyślnie z nowym adresem e-mail: limit adresu liczy każdy bon z 24 h, także
 * opłacony i anulowany, więc wspólny adres wyczerpałby go w kolejnych przypadkach testu.
 */
async function issued(salonId = ids.salonA, definitionId = ids.defA, buyerEmail = `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`) {
  const r = await issueVoucher(salonId, { definitionId, ...ORDER, buyerEmail, actor: BUYER });
  if (!r.ok) throw new Error(`issueVoucher: ${r.error}`);
  return r;
}

async function paidA(): Promise<string> {
  const { voucherId } = await issued();
  const m = await markVoucherPayment(ids.salonA, voucherId, STAFF_A);
  if (!m.ok) throw new Error(`markVoucherPayment: ${m.error}`);
  return voucherId;
}

async function eventsOf(voucherId: string) {
  return h!.db
    .select({ kind: voucherEvents.kind, previousValue: voucherEvents.previousValue, newValue: voucherEvents.newValue, actorKind: voucherEvents.actorKind })
    .from(voucherEvents)
    .where(eq(voucherEvents.voucherId, voucherId))
    .orderBy(voucherEvents.createdAt);
}

async function setSettings(salonId: string, settingsJson: unknown, over: { address?: string | null; email?: string | null } = {}) {
  await h!.db.update(salons).set({ settingsJson, ...over }).where(eq(salons.id, salonId));
}

const suite = h ? describe : describe.skip;

suite("bony 1b-ii — zamówienie, anulowanie, przedłużenie i kod po wpłacie (migracje 0032, 0033)", () => {
  beforeAll(async () => {
    const db = h!.db;
    for (const id of OWNERS) await db.insert(user).values({ id, name: "IT bony 1b-ii", email: `${id}@example.invalid` });
    const salon = async (name: string, ownerId: string, ready: boolean) =>
      (await db.insert(salons).values({ name: `IT bony1b2 ${name} ${RUN}`, ownerId, ...(ready ? SALE_READY : {}) }).returning())[0]!.id;
    ids.salonA = await salon("A", OWNER_A, true);
    ids.salonB = await salon("B", OWNER_B, true);
    ids.salonD = await salon("D", OWNER_D, false);
    ids.salonE = await salon("E", OWNER_E, true);
    const def = async (salonId: string, createdBy: string) =>
      (await db.insert(voucherDefinitions).values(definition(salonId, createdBy)).returning())[0]!.id;
    ids.defA = await def(ids.salonA, OWNER_A);
    ids.defB = await def(ids.salonB, OWNER_B);
    ids.defD = await def(ids.salonD, OWNER_D);
    ids.defE = await def(ids.salonE, OWNER_E);
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB, ids.salonD, ids.salonE].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, OWNERS));
    await h.end();
  });

  it("1. anulowanie tylko ze zdarzeniem (MHV08); cancelVoucher zapisuje zdarzenie ze starym stanem", async () => {
    const db = h!.db;
    const { voucherId: pending } = await issued();
    // Bez zdarzenia: rola migracji i rola aplikacji.
    expect(await sqlState(db.update(vouchers).set({ status: "cancelled" }).where(eq(vouchers.id, pending)))).toBe("MHV08");
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ status: "cancelled" }).where(eq(vouchers.id, pending))))
    ).toBe("MHV08");
    // Zdarzenie z innym starym stanem nie otwiera anulowania.
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId: pending, kind: "cancelled", previousValue: "active", newValue: "cancelled", actorKind: "system" });
          await tx.update(vouchers).set({ status: "cancelled" }).where(eq(vouchers.id, pending));
        })
      )
    ).toBe("MHV08");

    expect(await cancelVoucher(ids.salonA, pending, STAFF_A, "pending_payment")).toEqual({ ok: true, previousStatus: "pending_payment" });
    expect((await eventsOf(pending)).at(-1)).toEqual({ kind: "cancelled", previousValue: "pending_payment", newValue: "cancelled", actorKind: "staff" });
    expect(await cancelVoucher(ids.salonA, pending, STAFF_A, "pending_payment")).toEqual({ ok: false, error: "invalid_state" });

    // Opłacony bon (odstąpienie) i aktor systemowy (wygaśnięcie zamówienia).
    const active = await paidA();
    expect(await cancelVoucher(ids.salonA, active, { kind: "system" }, "active")).toEqual({ ok: true, previousStatus: "active" });
    expect((await eventsOf(active)).at(-1)).toEqual({ kind: "cancelled", previousValue: "active", newValue: "cancelled", actorKind: "system" });

    // Wykorzystany: koniec. Nieznany i cudzy: nie ma.
    const used = await paidA();
    await db.update(vouchers).set({ status: "used", balanceGr: 0 }).where(eq(vouchers.id, used));
    expect(await cancelVoucher(ids.salonA, used, STAFF_A, "active")).toEqual({ ok: false, error: "invalid_state" });
    expect(await cancelVoucher(ids.salonA, randomUUID(), STAFF_A, "pending_payment")).toEqual({ ok: false, error: "not_found" });
    const { voucherId: other } = await issued();
    expect(await cancelVoucher(ids.salonB, other, { kind: "staff", userId: OWNER_B }, "pending_payment")).toEqual({ ok: false, error: "not_found" });
    const [still] = await db.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, other));
    expect(still).toEqual({ status: "pending_payment" });
  });

  it("2. przedłużenie ważności tylko ze zdarzeniem tej transakcji z tą samą starą i nową datą (MHV09)", async () => {
    const id = await paidA();
    const later = sql`valid_until + interval '30 days'`;
    expect(await sqlState(h!.db.update(vouchers).set({ validUntil: later }).where(eq(vouchers.id, id)))).toBe("MHV09");
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ validUntil: later }).where(eq(vouchers.id, id))))).toBe("MHV09");

    // Zdarzenie z niepasującą starą datą (milisekundy z JS zamiast daty z bazy) nie otwiera zmiany.
    const [row] = await h!.db.select({ validUntil: vouchers.validUntil }).from(vouchers).where(eq(vouchers.id, id));
    const target = new Date(row!.validUntil!.getTime() + 30 * 24 * 3600 * 1000);
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.insert(voucherEvents).values({
            salonId: ids.salonA,
            voucherId: id,
            kind: "validity_extended",
            previousValue: "2020-01-01T00:00:00.000Z",
            newValue: target.toISOString(),
            actorKind: "staff",
            actorUserId: OWNER_A,
          });
          await tx.update(vouchers).set({ validUntil: target }).where(eq(vouchers.id, id));
        })
      )
    ).toBe("MHV09");
    // Zdarzenie z inną nową datą też nie.
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.execute(sql`
            INSERT INTO voucher_events (salon_id, voucher_id, kind, previous_value, new_value, actor_kind, actor_user_id)
            SELECT salon_id, id, 'validity_extended',
                   to_char(valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                   ${new Date(target.getTime() + 1000).toISOString()}, 'staff', ${OWNER_A}
            FROM vouchers WHERE id = ${id}`);
          await tx.update(vouchers).set({ validUntil: target }).where(eq(vouchers.id, id));
        })
      )
    ).toBe("MHV09");
    // Ze zgodnym zdarzeniem przechodzi (ta sama droga co extendVoucherValidity).
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.execute(sql`
            INSERT INTO voucher_events (salon_id, voucher_id, kind, previous_value, new_value, actor_kind, actor_user_id)
            SELECT salon_id, id, 'validity_extended',
                   to_char(valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                   ${target.toISOString()}, 'staff', ${OWNER_A}
            FROM vouchers WHERE id = ${id}`);
          await tx.update(vouchers).set({ validUntil: target }).where(eq(vouchers.id, id));
        })
      )
    ).toBeNull();
  });

  it("3. nowy kod tylko z oznaczeniem wpłaty (MHV10); kod z zamówienia przestaje pasować", async () => {
    const order = await issued();
    const [before] = await h!.db.select({ codeHash: vouchers.codeHash }).from(vouchers).where(eq(vouchers.id, order.voucherId));
    expect(before!.codeHash).toBe(hashVoucherCode(order.code));
    // Zmiana skrótu bez oznaczenia wpłaty: rola migracji i rola aplikacji.
    expect(await sqlState(h!.db.update(vouchers).set({ codeHash: newVoucherCode().codeHash }).where(eq(vouchers.id, order.voucherId)))).toBe("MHV10");
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ codeHash: newVoucherCode().codeHash }).where(eq(vouchers.id, order.voucherId))))
    ).toBe("MHV10");

    const m = await markVoucherPayment(ids.salonA, order.voucherId, STAFF_A);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.code).not.toBe(order.code);
    const [after] = await h!.db.select({ codeHash: vouchers.codeHash, status: vouchers.status }).from(vouchers).where(eq(vouchers.id, order.voucherId));
    expect(after).toEqual({ codeHash: hashVoucherCode(m.code), status: "active" });
    // Kod jawnie nie trafia do zdarzeń.
    expect(JSON.stringify(await eventsOf(order.voucherId))).not.toContain(m.code);
    // Po oznaczeniu skrót jest niezmienny.
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ codeHash: newVoucherCode().codeHash }).where(eq(vouchers.id, order.voucherId))))
    ).toBe("MHV10");
  });

  it("4. zamówienie kupującej: warunki sprzedaży w transakcji; odmowa bez zapisu", async () => {
    const count = async (salonId: string) =>
      (await h!.db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.salonId, salonId))).length;
    const order = (salonId: string, definitionId: string) => issueVoucher(salonId, { definitionId, ...ORDER, actor: BUYER });

    // Salon demo: odmowa bez odczytu (definicji nie ma, a i tak nie dochodzi do bazy).
    expect(await order(DEMO_SALON_ID, randomUUID())).toEqual({ ok: false, error: "demo_salon" });

    // Salon D: moduł wyłączony → brak danych → brak numeru BLIK → numer bez daty → komplet.
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "module_disabled" });
    await setSettings(ids.salonD, { modules: { giftVouchers: true } }, { address: SALE_READY.address, email: SALE_READY.email });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    // NIP jest, klauzuli informacyjnej salonu brak (albo nie https) → dalej brak danych sprzedawcy.
    await setSettings(ids.salonD, { modules: { giftVouchers: true }, nip: "1234563218" });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    await setSettings(ids.salonD, { modules: { giftVouchers: true }, nip: "1234563218", privacyNoticeUrl: "http://example.invalid/rodo" });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    const base = { modules: { giftVouchers: true }, nip: "1234563218", privacyNoticeUrl: NOTICE };
    await setSettings(ids.salonD, base);
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "payment_not_configured" });
    await setSettings(ids.salonD, { ...base, vouchers: { blikPhone: BLIK.blikPhone } });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "payment_not_configured" });
    // Numer zadatków nie otwiera sprzedaży bonów (osobne potwierdzenie).
    await setSettings(ids.salonD, { ...base, deposits: BLIK });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "payment_not_configured" });
    expect(await count(ids.salonD)).toBe(0);
    // Personel salonu wydaje bon bez warunków sprzedaży online.
    expect(await issueVoucher(ids.salonD, { definitionId: ids.defD, ...ORDER, actor: { kind: "staff", userId: OWNER_D } })).toMatchObject({ ok: true, sale: null });

    await setSettings(ids.salonD, SALE_READY.settingsJson);
    const ok = await order(ids.salonD, ids.defD);
    expect(ok).toMatchObject({
      ok: true,
      title: "Bon 200 zł",
      initialValueGr: 20000,
      validityMonths: 12,
      sale: {
        blikPhone: BLIK.blikPhone,
        seller: { address: SALE_READY.address, nip: "1234563218", email: SALE_READY.email, privacyNoticeUrl: NOTICE },
      },
    });

    // Wycofanie danych po włączeniu: każde zamówienie sprawdza je od nowa.
    await setSettings(ids.salonD, { ...SALE_READY.settingsJson, nip: undefined });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    expect(await count(ids.salonD)).toBe(2);
  });

  it("5. limity zamówień: 3 na adres e-mail, 20 na salon w 24 h; anulowanie nie zwalnia limitu", async () => {
    const countE = async () => (await h!.db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.salonId, ids.salonE))).length;
    const email = "Limit@Example.invalid";
    const byEmail: string[] = [];
    for (let i = 0; i < 3; i++) byEmail.push((await issued(ids.salonE, ids.defE, i === 1 ? email.toLowerCase() : email)).voucherId);
    expect(await issueVoucher(ids.salonE, { definitionId: ids.defE, ...ORDER, buyerEmail: email.toUpperCase(), actor: BUYER })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    // Anulowanie zamówienia nie zwalnia miejsca w limicie adresu; odmowa bez zapisu.
    expect(await cancelVoucher(ids.salonE, byEmail[0]!, { kind: "staff", userId: OWNER_E }, "pending_payment")).toMatchObject({ ok: true });
    const beforeRetry = await countE();
    expect(await issueVoucher(ids.salonE, { definitionId: ids.defE, ...ORDER, buyerEmail: email, actor: BUYER })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    expect(await countE()).toBe(beforeRetry);
    // Personel salonu limitów nie ma.
    expect(await issueVoucher(ids.salonE, { definitionId: ids.defE, ...ORDER, buyerEmail: email, actor: { kind: "staff", userId: OWNER_E } })).toMatchObject({ ok: true });
    // Dobijamy salon do limitu innymi adresami (liczy się każdy bon z okna: anulowany i wydany
    // przez personel także).
    const inWindow = await countE();
    let last = "";
    for (let i = inWindow; i < VOUCHER_ORDER_SALON_DAILY_LIMIT; i++) last = (await issued(ids.salonE, ids.defE, `inna-${i}@example.invalid`)).voucherId;
    expect(await issueVoucher(ids.salonE, { definitionId: ids.defE, ...ORDER, buyerEmail: "nowa@example.invalid", actor: BUYER })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    // Zamówienie, anulowanie, ponowne zamówienie: limit salonu nadal wyczerpany, bez zapisu.
    expect(await cancelVoucher(ids.salonE, last, { kind: "staff", userId: OWNER_E }, "pending_payment")).toMatchObject({ ok: true });
    expect(await issueVoucher(ids.salonE, { definitionId: ids.defE, ...ORDER, buyerEmail: "kolejna@example.invalid", actor: BUYER })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    expect(await countE()).toBe(VOUCHER_ORDER_SALON_DAILY_LIMIT);
    // Inny salon bez zmian.
    expect((await issued(ids.salonB, ids.defB, "nowa@example.invalid")).ok).toBe(true);
  });

  it("6. oferta publiczna i lista panelu: tylko własne bony, bez skrótu kodu", async () => {
    const db = h!.db;
    const [svc] = await db.insert(services).values({ salonId: ids.salonB, name: `IT usługa ${RUN}`, basePrice: "100.00", baseDuration: 60, isActive: false }).returning({ id: services.id });
    await db.insert(voucherDefinitions).values([
      definition(ids.salonB, OWNER_B, { name: "Wyłączony", isActive: false }),
      definition(ids.salonB, OWNER_B, { name: "Na nieaktywną usługę", kind: "service", serviceId: svc!.id }),
    ]);
    const offer = await voucherSaleOffer(ids.salonB);
    expect(offer.ok).toBe(true);
    if (!offer.ok) return;
    expect(offer.definitions).toEqual([
      { id: ids.defB, name: "Bon 200 zł", kind: "amount", serviceName: null, grossGr: 20000, vatKind: "multi_purpose", validityMonths: 12 },
    ]);
    expect(JSON.stringify(offer)).not.toContain(BLIK.blikPhone);
    expect(await voucherSaleOffer(DEMO_SALON_ID)).toEqual({ ok: false, reason: "demo_salon" });
    expect(await voucherSaleOffer(randomUUID())).toEqual({ ok: false, reason: "salon_not_found" });

    const listA = await listVouchers(ids.salonA);
    expect(listA.length).toBeGreaterThan(0);
    expect(listA.every((v) => !("codeHash" in v) && !("dedication" in v))).toBe(true);
    const listB = await listVouchers(ids.salonB);
    const aIds = new Set(listA.map((v) => v.id));
    expect(listB.some((v) => aIds.has(v.id))).toBe(false);
  });

  it("7. nowy kod po wpłacie tylko ze zdarzeniem 'code_reissued' (MHV10, 0033); pdfSent i dane do PDF", async () => {
    const db = h!.db;
    const id = await paidA();
    const hashOf = async () => (await db.select({ codeHash: vouchers.codeHash }).from(vouchers).where(eq(vouchers.id, id)))[0]!.codeHash;
    const before = await hashOf();
    const fresh = newVoucherCode().codeHash;
    // Bez zdarzenia: rola migracji i rola aplikacji.
    expect(await sqlState(db.update(vouchers).set({ codeHash: fresh }).where(eq(vouchers.id, id)))).toBe("MHV10");
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ codeHash: fresh }).where(eq(vouchers.id, id))))).toBe("MHV10");
    // Zdarzenie w osobnej, wcześniejszej transakcji nie otwiera zmiany.
    await forSalon(ids.salonA).raw((tx) =>
      tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId: id, kind: "code_reissued", actorKind: "staff", actorUserId: OWNER_A })
    );
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ codeHash: fresh }).where(eq(vouchers.id, id))))).toBe("MHV10");
    expect(await hashOf()).toBe(before);
    // Kształt zdarzeń: code_reissued tylko personel i bez wartości; code_sent bez wartości.
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId: id, kind: "code_reissued", actorKind: "system" })))
    ).toBe("23514");
    expect(
      await sqlState(
        forSalon(ids.salonA).raw((tx) =>
          tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId: id, kind: "code_sent", actorKind: "system", newValue: "ABCD" })
        )
      )
    ).toBe("23514");

    // Lista: po wpłacie bez wysyłki → false; po wysyłce → true; po nowym kodzie → false.
    const pdfSent = async () => (await listVouchers(ids.salonA)).find((v) => v.id === id)!.pdfSent;
    const { voucherId: pending } = await issued();
    expect((await listVouchers(ids.salonA)).find((v) => v.id === pending)!.pdfSent).toBeNull();
    expect(await pdfSent()).toBe(false);
    await recordVoucherCodeSent(ids.salonA, id, STAFF_A);
    expect(await pdfSent()).toBe(true);

    const r = await reissueVoucherCode(ids.salonA, id, STAFF_A);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const after = await hashOf();
    expect(after).toBe(hashVoucherCode(r.code));
    expect(after).not.toBe(before);
    expect((await eventsOf(id)).filter((e) => e.kind === "code_reissued")).toHaveLength(2);
    expect(JSON.stringify(await eventsOf(id))).not.toContain(r.code);
    expect(await pdfSent()).toBe(false);
    await recordVoucherCodeSent(ids.salonA, id, { kind: "system" });
    expect(await pdfSent()).toBe(true);

    // Nowy kod tylko dla aktywnego bonu własnego salonu.
    expect(await reissueVoucherCode(ids.salonA, pending, STAFF_A)).toEqual({ ok: false, error: "invalid_state" });
    expect(await reissueVoucherCode(ids.salonB, id, { kind: "staff", userId: OWNER_B })).toEqual({ ok: false, error: "not_found" });
    expect(await hashOf()).toBe(after);

    // Dane do PDF: sprzedawca z salonu, tylko aktywny bon tego salonu.
    const read = await readVoucherForDelivery(ids.salonA, id);
    expect(read).toMatchObject({
      ok: true,
      data: { initialValueGr: 20000, vatKind: "multi_purpose", recipientName: ORDER.recipientName, seller: { nip: "1234563218", email: SALE_READY.email } },
    });
    expect(await readVoucherForDelivery(ids.salonA, pending)).toEqual({ ok: false, error: "invalid_state" });
    expect(await readVoucherForDelivery(ids.salonB, id)).toEqual({ ok: false, error: "not_found" });
  });

  it("8. anulowanie z oczekiwanym stanem: nie anuluje bonu opłaconego w międzyczasie (wyścig z wpłatą)", async () => {
    const db = h!.db;
    // Kolejno: wpłata przed anulowaniem oczekującego → invalid_state, bon aktywny, bez zdarzenia.
    const { voucherId: paidFirst } = await issued();
    expect((await markVoucherPayment(ids.salonA, paidFirst, STAFF_A)).ok).toBe(true);
    expect(await cancelVoucher(ids.salonA, paidFirst, { kind: "system" }, "pending_payment")).toEqual({ ok: false, error: "invalid_state" });
    expect((await eventsOf(paidFirst)).some((e) => e.kind === "cancelled")).toBe(false);
    // Aktywny anulowany z oczekiwaniem "active" działa (odstąpienie).
    expect(await cancelVoucher(ids.salonA, paidFirst, STAFF_A, "active")).toEqual({ ok: true, previousStatus: "active" });

    // Równolegle: dokładnie jedno wygrywa, stan końcowy zgodny ze zwycięzcą.
    for (let i = 0; i < 5; i++) {
      const { voucherId } = await issued();
      const [paid, cancelled] = await Promise.all([
        markVoucherPayment(ids.salonA, voucherId, STAFF_A),
        cancelVoucher(ids.salonA, voucherId, { kind: "system" }, "pending_payment"),
      ]);
      expect([paid.ok, cancelled.ok].filter(Boolean)).toHaveLength(1);
      const [row] = await db.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, voucherId));
      expect(row!.status).toBe(paid.ok ? "active" : "cancelled");
    }
  });
});
