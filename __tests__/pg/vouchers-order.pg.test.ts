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
 * 8. anulowanie z oczekiwanym stanem: wyścig z oznaczeniem wpłaty nie anuluje opłaconego bonu;
 * 9. (B2) `code_sent` tylko dla kodu, który jest nadal kodem bonu, i tylko dla bonu aktywnego
 *    (warunek Ethana, PR #742): wysyłka starszego kodu po nowszym i wysyłka po anulowaniu nie
 *    zapisują zdarzenia, a panel pokazuje bon jako niewysłany;
 * 10. (B2) wygasanie zamówień po 72 h: lista wyjścia systemowego, wiek i stan sprawdzane po
 *    blokadzie wiersza (wpłata przed wygaśnięciem → `invalid_state`, bon aktywny; wyścig 5 razy),
 *    zdarzenie 'cancelled' od systemu, salon tylko do odczytu pominięty;
 * 11. (B2, recenzja #743) kolejka z przewagą salonu tylko do odczytu: jego zamówienia (więcej niż limit
 *    przebiegu, starsze) nie zajmują limitu i zamówienie salonu z pełnym dostępem wygasa w jednym przebiegu;
 * 12. sprzedaż w salonie (`sellVoucherInSalon`): jedna transakcja przechodzi przez wyzwalacze, bon aktywny,
 *    dwa zdarzenia personelu, ważność = oznaczenie + miesiące; bez numeru BLIK i klauzuli; odmowy bez zapisu;
 *    limit 20 zamówień online na dobę nie liczy bonów sprzedanych w salonie.
 *
 * Mocki: logger, e-mail i limit wysyłek na adres (bez dostawcy i Redis), dostęp salonu (tryb
 * tylko do odczytu sterowany w testach 10 i 11). Przebiegi wygasania czytają listy tylko salonów
 * tego pliku (inne pliki pg mogą mieć w tej samej bazie przeterminowane zamówienia). Baza, RLS, wyzwalacze i rola aplikacji — prawdziwe.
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
import { findExpiredVoucherOrders, findSalonsWithExpiredVoucherOrders } from "@/lib/server/system";
import { runVoucherOrdersExpiry, type VoucherExpirySource } from "@/lib/server/voucher-expiry";
import { redeemVoucher } from "@/lib/server/voucher-redemption";
import {
  cancelVoucher,
  expireVoucherOrder,
  issueVoucher,
  listVouchers,
  markVoucherPayment,
  readVoucherForDelivery,
  recordVoucherCodeSent,
  reissueVoucherCode,
  sellVoucherInSalon,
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
const access = vi.hoisted(() => ({ readOnlySalons: new Set<string>(), sendEmail: vi.fn(async () => ({ success: true })) }));
// Ta atrapa wygrywa z setup-salon-write-access.ts: test 10 steruje trybem tylko do odczytu.
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
  readSalonWriteAccess: vi.fn(async (salonId: string) => ({ mode: access.readOnlySalons.has(salonId) ? "read_only" : "full" })),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: access.sendEmail,
}));
vi.mock("@/lib/email-recipient-limit", () => ({ allowEmailToRecipient: vi.fn(async () => true) }));
vi.mock("@/lib/vouchers/sale-texts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vouchers/sale-texts")>()),
  // Blokada sprzedaży online do części B otwarta: test sprawdza warunki i limity za nią.
  VOUCHER_ONLINE_SALE_OPEN: true,
}));

const RUN = randomUUID().slice(0, 8);
const OWNERS = ["a", "b", "d", "e", "f", "g", "h"].map((s) => `it-bony1b2-${RUN}-${s}`);
const [OWNER_A, OWNER_B, OWNER_D, OWNER_E, OWNER_F, OWNER_G, OWNER_H] = OWNERS as [string, string, string, string, string, string, string];
const STAFF_A = { kind: "staff", userId: OWNER_A } as const;
const BUYER = { kind: "buyer" } as const;
/**
 * Salon F: tylko testy 10 i 11 (wygasanie), żeby limit 20 zamówień salonu na dobę nie zależał od
 * testów 1–9. Salon G: tylko test 11 (salon tylko do odczytu z kolejką zamówień).
 */
const ids = { salonA: "", salonB: "", salonD: "", salonE: "", salonF: "", salonG: "", salonH: "", defA: "", defB: "", defD: "", defE: "", defF: "", defG: "", defH: "" };

const NOTICE = "https://example.invalid/rodo";
/** Pełna nazwa firmy salonu (`settingsJson.sellerLegalName`), fikcyjna. */
const LEGAL_NAME = "Anna Testowa Salon Testowy";
const BLIK = { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2026-12-07" };
/** Komplet warunków sprzedaży online (NIP z poprawną sumą kontrolną, dane fikcyjne). */
const SALE_READY = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  email: "salon@example.invalid",
  settingsJson: { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: LEGAL_NAME, privacyNoticeUrl: NOTICE, vouchers: BLIK },
};

/** Do sprzedaży w salonie wystarczy moduł i dane sprzedawcy: bez numeru BLIK i klauzuli RODO. */
const COUNTER_ONLY = { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: LEGAL_NAME };

const ORDER = { buyerName: "Anna", buyerEmail: "kupujaca@example.invalid", recipientName: "Ola", dedication: "Wszystkiego dobrego" };

type NewDefinition = typeof voucherDefinitions.$inferInsert;
const definition = (salonId: string, createdBy: string, over: Partial<NewDefinition> = {}): NewDefinition => ({
  salonId,
  kind: "amount",
  name: "Bon 200 zł",
  grossAmountGr: 20000,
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

async function paidWithCodeA(): Promise<{ voucherId: string; code: string }> {
  const { voucherId } = await issued();
  const m = await markVoucherPayment(ids.salonA, voucherId, STAFF_A);
  if (!m.ok) throw new Error(`markVoucherPayment: ${m.error}`);
  return { voucherId, code: m.code };
}

async function paidA(): Promise<string> {
  return (await paidWithCodeA()).voucherId;
}

/** Zamówienie starsze niż 72 h (rola migracji; ordered_at nie jest pilnowany wyzwalaczem). */
async function ageOrder(voucherId: string, hours = 73) {
  await h!.db.update(vouchers).set({ orderedAt: sql`now() - make_interval(hours => ${hours}::int)` }).where(eq(vouchers.id, voucherId));
}

async function eventsOf(voucherId: string) {
  return h!.db
    .select({ kind: voucherEvents.kind, previousValue: voucherEvents.previousValue, newValue: voucherEvents.newValue, actorKind: voucherEvents.actorKind })
    .from(voucherEvents)
    .where(eq(voucherEvents.voucherId, voucherId))
    .orderBy(voucherEvents.createdAt);
}

/**
 * Źródło przebiegu jak w trasie crona (prawdziwe wyjścia systemowe), zawężone do podanych salonów
 * tego pliku; `limit` zamówień przebiegu mniejszy niż produkcyjny w teście 11.
 */
function expirySource(salonIds: readonly string[], limit?: number): VoucherExpirySource {
  const ours = new Set(salonIds);
  return {
    listSalons: async () => (await findSalonsWithExpiredVoucherOrders()).filter((s) => ours.has(s.salonId)),
    listOrders: (writable) => findExpiredVoucherOrders(writable.filter((id) => ours.has(id)), limit),
  };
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
    ids.salonF = await salon("F", OWNER_F, true);
    ids.salonG = await salon("G", OWNER_G, true);
    // Salon H: tylko test 12 (sprzedaż w salonie i limit online); na start bez numeru BLIK i klauzuli.
    ids.salonH = await salon("H", OWNER_H, true);
    await db.update(salons).set({ settingsJson: COUNTER_ONLY }).where(eq(salons.id, ids.salonH));
    const def = async (salonId: string, createdBy: string) =>
      (await db.insert(voucherDefinitions).values(definition(salonId, createdBy)).returning())[0]!.id;
    ids.defA = await def(ids.salonA, OWNER_A);
    ids.defB = await def(ids.salonB, OWNER_B);
    ids.defD = await def(ids.salonD, OWNER_D);
    ids.defE = await def(ids.salonE, OWNER_E);
    ids.defF = await def(ids.salonF, OWNER_F);
    ids.defG = await def(ids.salonG, OWNER_G);
    ids.defH = await def(ids.salonH, OWNER_H);
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB, ids.salonD, ids.salonE, ids.salonF, ids.salonG, ids.salonH].filter(Boolean);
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
    const { voucherId: used, code: usedCode } = await paidWithCodeA();
    // Od 0034 bon staje się wykorzystany tylko przez wykorzystanie całego salda.
    expect(await redeemVoucher(ids.salonA, { code: usedCode, amountGr: 20000, appointmentId: null }, STAFF_A)).toMatchObject({ ok: true, voucher: { status: "used" } });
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
    await setSettings(ids.salonD, { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: LEGAL_NAME });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    await setSettings(ids.salonD, { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: LEGAL_NAME, privacyNoticeUrl: "http://example.invalid/rodo" });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    const base = { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: LEGAL_NAME, privacyNoticeUrl: NOTICE };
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
        seller: { legalName: LEGAL_NAME, address: SALE_READY.address, nip: "1234563218", email: SALE_READY.email, privacyNoticeUrl: NOTICE },
      },
    });

    // Wycofanie danych po włączeniu: każde zamówienie sprawdza je od nowa.
    await setSettings(ids.salonD, { ...SALE_READY.settingsJson, nip: undefined });
    expect(await order(ids.salonD, ids.defD)).toEqual({ ok: false, error: "seller_data_missing" });
    // Salon, który już sprzedawał, bez pełnej nazwy firmy: nowe zamówienie stoi (decyzja CRCO, bez okresu przejściowego).
    await setSettings(ids.salonD, { ...SALE_READY.settingsJson, sellerLegalName: undefined });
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
    // Dobijamy salon do limitu innymi adresami. Liczy się każde zamówienie kupującej z okna, także
    // anulowane; bon wydany przez personel miejsca nie zajmuje: przy 19 zamówieniach i bonie
    // personelu dwudzieste zamówienie przechodzi (`issued` rzuca przy odmowie).
    expect(await countE()).toBe(4);
    const buyerOrders = 3;
    let last = "";
    for (let i = buyerOrders; i < VOUCHER_ORDER_SALON_DAILY_LIMIT; i++) last = (await issued(ids.salonE, ids.defE, `inna-${i}@example.invalid`)).voucherId;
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
    expect(await countE()).toBe(VOUCHER_ORDER_SALON_DAILY_LIMIT + 1);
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
    const { voucherId: id, code: paidCode } = await paidWithCodeA();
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
    expect(await recordVoucherCodeSent(ids.salonA, id, STAFF_A, paidCode)).toEqual({ recorded: true });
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
    expect(await recordVoucherCodeSent(ids.salonA, id, { kind: "system" }, r.code)).toEqual({ recorded: true });
    expect(await pdfSent()).toBe(true);

    // Nowy kod tylko dla aktywnego bonu własnego salonu.
    expect(await reissueVoucherCode(ids.salonA, pending, STAFF_A)).toEqual({ ok: false, error: "invalid_state" });
    expect(await reissueVoucherCode(ids.salonB, id, { kind: "staff", userId: OWNER_B })).toEqual({ ok: false, error: "not_found" });
    expect(await hashOf()).toBe(after);

    // Dane do PDF: sprzedawca z salonu, tylko aktywny bon tego salonu.
    const read = await readVoucherForDelivery(ids.salonA, id);
    expect(read).toMatchObject({
      ok: true,
      data: { initialValueGr: 20000, vatKind: "multi_purpose", recipientName: ORDER.recipientName, seller: { legalName: LEGAL_NAME, nip: "1234563218", email: SALE_READY.email } },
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

  it("9. code_sent tylko dla bieżącego kodu aktywnego bonu (warunek Ethana, PR #742)", async () => {
    const codeSentCount = async (id: string) => (await eventsOf(id)).filter((e) => e.kind === "code_sent").length;
    const pdfSent = async (id: string) => (await listVouchers(ids.salonA)).find((v) => v.id === id)!.pdfSent;

    // Dwie nakładające się wysyłki: kod A z wpłaty, w międzyczasie nowy kod B. Wysyłka A kończy się
    // później: bez zdarzenia, panel nadal „niewysłany”; wysyłka B zapisuje zdarzenie.
    const { voucherId, code: codeA } = await paidWithCodeA();
    const b = await reissueVoucherCode(ids.salonA, voucherId, STAFF_A);
    if (!b.ok) throw new Error(`reissueVoucherCode: ${b.error}`);
    expect(await recordVoucherCodeSent(ids.salonA, voucherId, STAFF_A, codeA)).toEqual({ recorded: false, reason: "code_superseded" });
    expect(await codeSentCount(voucherId)).toBe(0);
    expect(await pdfSent(voucherId)).toBe(false);
    expect(await recordVoucherCodeSent(ids.salonA, voucherId, STAFF_A, b.code)).toEqual({ recorded: true });
    expect(await pdfSent(voucherId)).toBe(true);

    // Bon anulowany między wydaniem kodu a wysyłką: bez zdarzenia.
    const cancelled = await paidWithCodeA();
    expect((await cancelVoucher(ids.salonA, cancelled.voucherId, STAFF_A, "active")).ok).toBe(true);
    expect(await recordVoucherCodeSent(ids.salonA, cancelled.voucherId, STAFF_A, cancelled.code)).toEqual({ recorded: false, reason: "invalid_state" });
    expect(await codeSentCount(cancelled.voucherId)).toBe(0);

    // Cudzy salon: nie ma bonu.
    expect(await recordVoucherCodeSent(ids.salonB, voucherId, { kind: "staff", userId: OWNER_B }, b.code)).toEqual({ recorded: false, reason: "not_found" });
  });

  it("10. wygasanie po 72 h: wiek i stan po blokadzie wiersza, zdarzenie systemu, salon tylko do odczytu pominięty", async () => {
    const db = h!.db;
    const STAFF_F = { kind: "staff", userId: OWNER_F } as const;
    const statusOf = async (id: string) => (await db.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, id)))[0]!.status;

    // Młodsze niż 72 h: bez zmiany i poza listą.
    const { voucherId: young } = await issued(ids.salonF, ids.defF);
    await ageOrder(young, 71);
    expect(await expireVoucherOrder(ids.salonF, young)).toEqual({ ok: false, error: "invalid_state" });
    expect(await statusOf(young)).toBe("pending_payment");

    // Wpłata przed wygaśnięciem (kolejno): invalid_state, bon aktywny, bez zdarzenia 'cancelled'.
    const { voucherId: paidFirst } = await issued(ids.salonF, ids.defF);
    await ageOrder(paidFirst);
    expect((await markVoucherPayment(ids.salonF, paidFirst, STAFF_F)).ok).toBe(true);
    expect(await expireVoucherOrder(ids.salonF, paidFirst)).toEqual({ ok: false, error: "invalid_state" });
    expect(await statusOf(paidFirst)).toBe("active");
    expect((await eventsOf(paidFirst)).some((e) => e.kind === "cancelled")).toBe(false);

    // Lista wyjścia systemowego: tylko oczekujące starsze niż 72 h (wszystkie salony), bez danych kupującej.
    const { voucherId: dueA } = await issued(ids.salonF, ids.defF);
    const { voucherId: dueB } = await issued(ids.salonB, ids.defB);
    await ageOrder(dueA);
    await ageOrder(dueB);
    const due = await findExpiredVoucherOrders([ids.salonF, ids.salonB]);
    const dueIds = new Set(due.map((r) => r.voucherId));
    expect(dueIds.has(dueA) && dueIds.has(dueB)).toBe(true);
    expect(dueIds.has(young) || dueIds.has(paidFirst)).toBe(false);
    expect(due.find((r) => r.voucherId === dueA)).toEqual({ salonId: ids.salonF, voucherId: dueA });
    // Tylko wskazane salony; pusta lista salonów → pusto.
    expect((await findExpiredVoucherOrders([ids.salonB])).some((r) => r.salonId !== ids.salonB)).toBe(false);
    expect(await findExpiredVoucherOrders([])).toEqual([]);
    // Lista salonów z liczbą przeterminowanych zamówień (bez danych kupującej).
    const dueSalons = (await findSalonsWithExpiredVoucherOrders()).filter((s) => s.salonId === ids.salonF || s.salonId === ids.salonB);
    expect(dueSalons.sort((a, b) => a.salonId.localeCompare(b.salonId))).toEqual(
      [{ salonId: ids.salonF, count: 1 }, { salonId: ids.salonB, count: 1 }].sort((a, b) => a.salonId.localeCompare(b.salonId))
    );

    // Przebieg: salon B tylko do odczytu → pominięty; salon A → wygasa ze zdarzeniem systemu i e-mailem.
    access.readOnlySalons.add(ids.salonB);
    access.sendEmail.mockClear();
    try {
      const run = await runVoucherOrdersExpiry(expirySource([ids.salonF, ids.salonB]));
      // found: tylko zamówienia salonów z pełnym dostępem; salon B liczy się w skippedReadOnly.
      expect(run).toMatchObject({ found: 1, expired: 1, skippedReadOnly: 1, failed: 0, emailsSent: 1 });
    } finally {
      access.readOnlySalons.clear();
    }
    expect(await statusOf(dueA)).toBe("cancelled");
    expect((await eventsOf(dueA)).at(-1)).toEqual({ kind: "cancelled", previousValue: "pending_payment", newValue: "cancelled", actorKind: "system" });
    expect(await statusOf(dueB)).toBe("pending_payment");
    expect(access.sendEmail).toHaveBeenCalledTimes(1);
    const [mail] = access.sendEmail.mock.calls[0] as unknown as [{ to: string; salonId: string; text: string }];
    expect(mail.salonId).toBe(ids.salonF);
    expect(mail.text).not.toContain(ORDER.recipientName);
    expect(mail.text).not.toContain(ORDER.dedication);
    // Ponownie: już anulowany → invalid_state. Po odzyskaniu pełnego dostępu salon B wygasa.
    expect(await expireVoucherOrder(ids.salonF, dueA)).toEqual({ ok: false, error: "invalid_state" });
    expect((await expireVoucherOrder(ids.salonB, dueB)).ok).toBe(true);
    // Cudzy salon: nie ma bonu.
    expect(await expireVoucherOrder(ids.salonB, young)).toEqual({ ok: false, error: "not_found" });

    // Równolegle z oznaczeniem wpłaty: dokładnie jedno wygrywa, stan zgodny ze zwycięzcą.
    for (let i = 0; i < 5; i++) {
      const { voucherId } = await issued(ids.salonF, ids.defF);
      await ageOrder(voucherId);
      const [paid, expired] = await Promise.all([
        markVoucherPayment(ids.salonF, voucherId, STAFF_F),
        expireVoucherOrder(ids.salonF, voucherId),
      ]);
      expect([paid.ok, expired.ok].filter(Boolean)).toHaveLength(1);
      expect(await statusOf(voucherId)).toBe(paid.ok ? "active" : "cancelled");
    }
  });
  it("11. kolejka z przewagą salonu tylko do odczytu: nie zajmuje limitu przebiegu, salon z pełnym dostępem wygasa (recenzja #743)", async () => {
    const db = h!.db;
    const LIMIT = 3;
    const statusOf = async (id: string) => (await db.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, id)))[0]!.status;

    // Salon G (tylko do odczytu): więcej przeterminowanych zamówień niż limit, wszystkie starsze.
    const readOnlyIds: string[] = [];
    for (let i = 0; i < LIMIT + 1; i++) {
      const { voucherId } = await issued(ids.salonG, ids.defG);
      await ageOrder(voucherId, 100 + i);
      readOnlyIds.push(voucherId);
    }
    // Salon F (pełny dostęp): jedno zamówienie, młodsze od wszystkich z G.
    const { voucherId: writable } = await issued(ids.salonF, ids.defF);
    await ageOrder(writable, 73);

    // Bez filtra po dostępie limit wypełniłyby same zamówienia G (stan sprzed poprawki).
    const unfiltered = await findExpiredVoucherOrders([ids.salonG, ids.salonF], LIMIT);
    expect(unfiltered.every((r) => r.salonId === ids.salonG)).toBe(true);

    access.readOnlySalons.add(ids.salonG);
    access.sendEmail.mockClear();
    try {
      const run = await runVoucherOrdersExpiry(expirySource([ids.salonG, ids.salonF], LIMIT));
      expect(run).toMatchObject({ found: 1, expired: 1, skippedReadOnly: LIMIT + 1, failed: 0, emailsSent: 1 });
      // Kolejny przebieg: G nadal pominięty, nic do wygaszenia w F.
      expect(await runVoucherOrdersExpiry(expirySource([ids.salonG, ids.salonF], LIMIT))).toMatchObject({ found: 0, expired: 0, skippedReadOnly: LIMIT + 1 });
    } finally {
      access.readOnlySalons.clear();
    }
    expect(await statusOf(writable)).toBe("cancelled");
    for (const id of readOnlyIds) expect(await statusOf(id)).toBe("pending_payment");
    expect(access.sendEmail).toHaveBeenCalledTimes(1);

    // Po odzyskaniu pełnego dostępu G wygasa w kolejnych przebiegach (po LIMIT na przebieg).
    const first = await runVoucherOrdersExpiry(expirySource([ids.salonG, ids.salonF], LIMIT));
    expect(first).toMatchObject({ found: LIMIT, expired: LIMIT, skippedReadOnly: 0 });
    const second = await runVoucherOrdersExpiry(expirySource([ids.salonG, ids.salonF], LIMIT));
    expect(second).toMatchObject({ found: 1, expired: 1, skippedReadOnly: 0 });
    for (const id of readOnlyIds) expect(await statusOf(id)).toBe("cancelled");
  });
  it("12. sprzedaż w salonie: bon aktywny w jednej transakcji; limit online jej nie liczy", async () => {
    const db = h!.db;
    const STAFF_H = { kind: "staff", userId: OWNER_H } as const;

    // Odmowy bez zapisu, w kolejności sprawdzeń: tryb tylko do odczytu, moduł wyłączony, brak danych
    // sprzedawcy (salon D: moduł sprawdzany przed danymi, więc wyłączony moduł bez NIP daje
    // module_disabled), definicja innego salonu.
    access.readOnlySalons.add(ids.salonH);
    try {
      expect(await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH })).toEqual({ ok: false, error: "read_only" });
    } finally {
      access.readOnlySalons.clear();
    }
    const STAFF_D = { kind: "staff", userId: OWNER_D } as const;
    const countD = async () => (await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.salonId, ids.salonD))).length;
    const salonDBefore = await countD();
    await setSettings(ids.salonD, { modules: { giftVouchers: false } });
    expect(await sellVoucherInSalon(ids.salonD, STAFF_D, { definitionId: ids.defD })).toEqual({ ok: false, error: "module_disabled" });
    await setSettings(ids.salonD, { modules: { giftVouchers: true } });
    expect(await sellVoucherInSalon(ids.salonD, STAFF_D, { definitionId: ids.defD })).toEqual({ ok: false, error: "seller_data_missing" });
    expect(await countD()).toBe(salonDBefore);
    expect(await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defA })).toEqual({ ok: false, error: "definition_not_found" });
    expect(await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.salonId, ids.salonH))).toEqual([]);

    // Bez danych kupującego i bez numeru BLIK oraz klauzuli: bon aktywny z e-mailem salonu.
    const sold = await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH });
    expect(sold).toMatchObject({ ok: true, replayed: false, buyerEmail: SALE_READY.email, buyerEmailIsSalon: true });
    if (!sold.ok || sold.replayed) return;
    const [row] = await db
      .select({
        status: vouchers.status,
        buyerName: vouchers.buyerName,
        buyerEmail: vouchers.buyerEmail,
        balanceGr: vouchers.balanceGr,
        codeHash: vouchers.codeHash,
        paymentMarkedBy: vouchers.paymentMarkedBy,
        validityOk: sql<boolean>`${vouchers.validUntil} = ${vouchers.paymentMarkedAt} + make_interval(months => ${vouchers.validityMonths})`,
      })
      .from(vouchers)
      .where(eq(vouchers.id, sold.voucherId));
    expect(row).toEqual({
      status: "active",
      buyerName: "Sprzedaż w salonie",
      buyerEmail: SALE_READY.email,
      balanceGr: 20000,
      codeHash: hashVoucherCode(sold.code),
      paymentMarkedBy: OWNER_H,
      validityOk: true,
    });
    const events = await eventsOf(sold.voucherId);
    expect(events).toHaveLength(2);
    expect(events).toEqual(
      expect.arrayContaining([
        { kind: "issued", previousValue: null, newValue: "pending_payment", actorKind: "staff" },
        { kind: "payment_marked", previousValue: "pending_payment", newValue: sold.validUntil.toISOString(), actorKind: "staff" },
      ])
    );
    // Dane do PDF są od razu dostępne (bon aktywny, dane sprzedawcy bez klauzuli wystarczą).
    expect(await readVoucherForDelivery(ids.salonH, sold.voucherId)).toMatchObject({ ok: true });

    // Z danymi kupującego.
    const named = await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH, buyerName: "Jan Nowak", buyerEmail: "jan@example.invalid" });
    expect(named).toMatchObject({ ok: true, buyerEmail: "jan@example.invalid", buyerEmailIsSalon: false });

    // Limit online: 20 sprzedaży w salonie w ciągu doby nie blokuje zamówień kupujących.
    for (let i = 0; i < VOUCHER_ORDER_SALON_DAILY_LIMIT; i++) {
      expect((await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH })).ok).toBe(true);
    }
    await db.update(salons).set({ settingsJson: SALE_READY.settingsJson }).where(eq(salons.id, ids.salonH));
    for (let i = 0; i < VOUCHER_ORDER_SALON_DAILY_LIMIT; i++) await issued(ids.salonH, ids.defH);
    const over = await issueVoucher(ids.salonH, { definitionId: ids.defH, ...ORDER, buyerEmail: `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`, actor: BUYER });
    expect(over).toEqual({ ok: false, error: "rate_limited" });
    // Po limicie online sprzedaż w salonie nadal działa.
    expect((await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH })).ok).toBe(true);

    // Klucz idempotencji: dwa równoległe i jedno późniejsze żądanie z tym samym kluczem → jeden bon.
    const countH = async () => (await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.salonId, ids.salonH))).length;
    const before = await countH();
    const requestKey = randomUUID();
    const [first, second] = await Promise.all([
      sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH, requestKey }),
      sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH, requestKey }),
    ]);
    const again = await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: ids.defH, requestKey });
    expect(await countH()).toBe(before + 1);
    const results = [first, second, again];
    expect(results.every((r) => r.ok)).toBe(true);
    expect(new Set(results.map((r) => (r.ok ? r.voucherId : null))).size).toBe(1);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(again).toMatchObject({ ok: true, replayed: true, status: "active" });
    // Ten sam klucz z innym bonem z oferty → odmowa bez zapisu.
    const otherDef = await sellVoucherInSalon(ids.salonH, STAFF_H, { definitionId: randomUUID(), requestKey });
    expect(otherDef).toEqual({ ok: false, error: "request_key_reused" });
    expect(await countH()).toBe(before + 1);
  });
});
