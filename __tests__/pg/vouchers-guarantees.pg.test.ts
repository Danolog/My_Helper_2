/**
 * Bony 1b-i (migracja 0031) na PRAWDZIWYM Postgresie: gwarancje bazy przed pierwszym bonem
 * i funkcje serwera `src/lib/server/vouchers.ts`.
 * 1. złożone klucze: bon z definicją innego salonu i wykorzystanie z wizytą innego salonu → 23503;
 *    usunięcie definicji zeruje tylko definition_id, usunięcie wizyty tylko appointment_id;
 * 2. wydanie bonu (`issueVoucher`): stan oczekujący, skrót kodu = skrót wydanego kodu, zdarzenie
 *    'issued'; bon na kwotę różnego przeznaczenia (usługi bez stawki); usługa salonu B, usługa
 *    nieaktywna, definicja salonu B i definicja wyłączona odrzucone; kolizja skrótu rozpoznana;
 * 3. oznaczenie wpłaty (`markVoucherPayment`): ważność = oznaczenie + miesiące z chwili sprzedaży,
 *    zdarzenie; drugie oznaczenie odrzucone przez funkcję i przez bazę (MHV02); nowy bon tylko
 *    oczekujący (MHV01);
 * 4. ważność (`extendVoucherValidity`): przedłużenie ze zdarzeniem (poprzednia data z bazy,
 *    z mikrosekundami; 0032); skrócenie odrzucone przez funkcję i przez bazę (MHV03); przeterminowany
 *    bon wraca do 'active';
 * 5. przejścia stanów: niedozwolone odrzucone (MHV04), dozwolone przechodzą (anulowanie od 0032
 *    tylko ze zdarzeniem, `cancelVoucher`; bez zdarzenia MHV08 — szczegóły w vouchers-order.pg);
 * 6. korekta rodzaju pod VAT: przez funkcję ze zdarzeniem; bez zdarzenia odrzucona (MHV05), także
 *    pod rolą aplikacji;
 * 7. zdarzenia: rola aplikacji bez UPDATE i DELETE (42501); rola migracji też nie zmieni ani nie
 *    usunie (MHV07); antydatowane zdarzenie odrzucone (MHV06); kaskada z salonu je zabiera;
 * 8. rola aplikacji może poprawić dane kupującej i obdarowanej (wąski grant), skrótu kodu nie zmieni
 *    poza oznaczeniem wpłaty (MHV10, 0032), salon B nie widzi bonu ani zdarzeń salonu A.
 *
 * Salony A i C mają komplet warunków sprzedaży online (moduł, dane sprzedawcy, numer BLIK bonów):
 * od 0032 `issueVoucher` z kupującą sprawdza je w transakcji (vouchers-order.pg).
 *
 * Mocki: logger. Baza, RLS, wyzwalacze i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-bony1b-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/vouchers-guarantees.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  appointments,
  employees,
  salons,
  services,
  user,
  voucherDefinitions,
  voucherEvents,
  voucherRedemptions,
  vouchers,
} from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import {
  cancelVoucher,
  correctVoucherVatKind,
  extendVoucherValidity,
  isVoucherCodeHashConflict,
  issueVoucher,
  markVoucherPayment,
} from "@/lib/server/vouchers";
import { hashVoucherCode, newVoucherCode, normalizeVoucherCode } from "@/lib/vouchers/code";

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
const OWNER_A = `it-bony1b-${RUN}-a`;
const OWNER_B = `it-bony1b-${RUN}-b`;
const OWNER_C = `it-bony1b-${RUN}-c`;
const STAFF_A = { kind: "staff", userId: OWNER_A } as const;
const BUYER = { kind: "buyer" } as const;
const ids = { salonA: "", salonB: "", salonC: "", serviceA: "", serviceB: "", inactiveServiceA: "", amountDefA: "", amountDefB: "" };

type NewDefinition = typeof voucherDefinitions.$inferInsert;
type NewVoucher = typeof vouchers.$inferInsert;

const definition = (salonId: string, over: Partial<NewDefinition> = {}): NewDefinition => ({
  salonId,
  kind: "amount",
  name: "Bon 200 zł",
  grossAmountGr: 20000,
  vatRate: "23",
  validityMonths: 12,
  createdBy: OWNER_A,
  ...over,
});

const voucher = (salonId: string, over: Partial<NewVoucher> = {}): NewVoucher => ({
  salonId,
  kind: "amount",
  title: "Bon 200 zł",
  codeHash: newVoucherCode().codeHash,
  vatKind: "multi_purpose",
  vatRate: "23",
  netValueGr: 16260,
  initialValueGr: 20000,
  balanceGr: 20000,
  buyerName: "Anna",
  buyerEmail: "kupujaca@example.invalid",
  validityMonths: 12,
  ...over,
});

/** Komplet warunków sprzedaży online (NIP z poprawną sumą kontrolną, numer fikcyjny). */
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

const ORDER = { buyerName: "Anna", buyerEmail: "kupujaca@example.invalid", recipientName: "Ola", dedication: "Wszystkiego dobrego" };

/** Kod SQLSTATE błędu (Drizzle opakowuje błąd sterownika w `cause`); null = bez błędu. */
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
 * Zamówienie kupującej z własnym adresem e-mail: limit 3 zamówień na adres (0032) nie zatrzymuje
 * kolejnych przypadków testu.
 */
const buyerOrder = () => ({ ...ORDER, buyerEmail: `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`, actor: BUYER });

/**
 * Wydany bon salonu A z definicji na kwotę (przez personel: bez limitów zamówień online, które
 * sprawdza vouchers-order.pg); zwraca id.
 */
async function issuedA(): Promise<string> {
  const r = await issueVoucher(ids.salonA, { definitionId: ids.amountDefA, ...ORDER, actor: STAFF_A });
  if (!r.ok) throw new Error(`issueVoucher: ${r.error}`);
  return r.voucherId;
}

/** Opłacony bon salonu A (wydanie + oznaczenie wpłaty funkcjami); zwraca id. */
async function paidA(): Promise<string> {
  const id = await issuedA();
  const m = await markVoucherPayment(ids.salonA, id, STAFF_A);
  if (!m.ok) throw new Error(`markVoucherPayment: ${m.error}`);
  return id;
}

async function eventsOf(voucherId: string) {
  return h!.db
    .select({
      kind: voucherEvents.kind,
      previousValue: voucherEvents.previousValue,
      newValue: voucherEvents.newValue,
      actorKind: voucherEvents.actorKind,
      actorUserId: voucherEvents.actorUserId,
    })
    .from(voucherEvents)
    .where(eq(voucherEvents.voucherId, voucherId))
    .orderBy(voucherEvents.createdAt);
}

/** Przestawia bon w stan przeterminowany z datą w przeszłości (z pominięciem wyzwalacza, rolą migracji). */
async function forceExpired(voucherId: string): Promise<void> {
  await h!.db.transaction(async (tx) => {
    await tx.execute(sql`ALTER TABLE vouchers DISABLE TRIGGER vouchers_guard`);
    await tx
      .update(vouchers)
      .set({ status: "expired", paymentMarkedAt: sql`now() - interval '13 months'`, validUntil: sql`now() - interval '1 month'` })
      .where(eq(vouchers.id, voucherId));
    await tx.execute(sql`ALTER TABLE vouchers ENABLE TRIGGER vouchers_guard`);
  });
}

const suite = h ? describe : describe.skip;

suite("bony 1b-i — gwarancje bazy i funkcje serwera (migracja 0031)", () => {
  beforeAll(async () => {
    const db = h!.db;
    for (const id of [OWNER_A, OWNER_B, OWNER_C]) {
      await db.insert(user).values({ id, name: "IT bony 1b", email: `${id}@example.invalid` });
    }
    ids.salonA = (await db.insert(salons).values({ name: `IT bony1b A ${RUN}`, ownerId: OWNER_A, ...SALE_READY }).returning())[0]!.id;
    ids.salonB = (await db.insert(salons).values({ name: `IT bony1b B ${RUN}`, ownerId: OWNER_B }).returning())[0]!.id;
    ids.salonC = (await db.insert(salons).values({ name: `IT bony1b C ${RUN}`, ownerId: OWNER_C, ...SALE_READY }).returning())[0]!.id;
    const svc = (salonId: string, isActive = true) =>
      db.insert(services).values({ salonId, name: `IT usługa ${RUN}`, basePrice: "100.00", baseDuration: 60, isActive }).returning({ id: services.id });
    ids.serviceA = (await svc(ids.salonA))[0]!.id;
    ids.inactiveServiceA = (await svc(ids.salonA, false))[0]!.id;
    ids.serviceB = (await svc(ids.salonB))[0]!.id;
    ids.amountDefA = (await db.insert(voucherDefinitions).values(definition(ids.salonA)).returning())[0]!.id;
    ids.amountDefB = (await db.insert(voucherDefinitions).values(definition(ids.salonB, { createdBy: OWNER_B })).returning())[0]!.id;
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB, ids.salonC].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B, OWNER_C]));
    await h.end();
  });

  it("1. złożone klucze: cudza definicja i cudza wizyta → 23503; usunięcie zeruje tylko wskazanie", async () => {
    const db = h!.db;
    // Bon salonu A z definicją salonu B.
    expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonA, { definitionId: ids.amountDefB })))).toBe("23503");
    expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonA, { definitionId: ids.amountDefA })))).toBeNull();

    // Wykorzystanie bonu salonu A z wizytą salonu B; z własną wizytą przechodzi.
    const visit = async (salonId: string) => {
      const [emp] = await db.insert(employees).values({ salonId, firstName: "IT", lastName: RUN }).returning({ id: employees.id });
      const [a] = await db
        .insert(appointments)
        .values({ salonId, employeeId: emp!.id, startTime: new Date("2030-01-07T10:00:00Z"), endTime: new Date("2030-01-07T11:00:00Z") })
        .returning({ id: appointments.id });
      return a!.id;
    };
    const visitA = await visit(ids.salonA);
    const visitB = await visit(ids.salonB);
    const voucherId = await paidA();
    const redemption = (appointmentId: string) =>
      db.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId, appointmentId, amountGr: 1000, redeemedBy: OWNER_A }).returning({ id: voucherRedemptions.id });
    expect(await sqlState(redemption(visitB))).toBe("23503");
    const [r] = await redemption(visitA);

    // Usunięcie wizyty: wykorzystanie zostaje bez wizyty, w salonie bonu.
    await db.delete(appointments).where(eq(appointments.id, visitA));
    const [afterVisit] = await db
      .select({ appointmentId: voucherRedemptions.appointmentId, salonId: voucherRedemptions.salonId })
      .from(voucherRedemptions)
      .where(eq(voucherRedemptions.id, r!.id));
    expect(afterVisit).toEqual({ appointmentId: null, salonId: ids.salonA });

    // Usunięcie definicji: bon zostaje z definition_id = null i tym samym salonem.
    const [def] = await db.insert(voucherDefinitions).values(definition(ids.salonA)).returning({ id: voucherDefinitions.id });
    const r2 = await issueVoucher(ids.salonA, { definitionId: def!.id, ...buyerOrder() });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    await db.delete(voucherDefinitions).where(eq(voucherDefinitions.id, def!.id));
    const [afterDef] = await db
      .select({ definitionId: vouchers.definitionId, salonId: vouchers.salonId, validityMonths: vouchers.validityMonths })
      .from(vouchers)
      .where(eq(vouchers.id, r2.voucherId));
    expect(afterDef).toEqual({ definitionId: null, salonId: ids.salonA, validityMonths: 12 });
  });

  it("2. wydanie bonu: stan, skrót kodu, zdarzenie; usługa salonu B, nieaktywna i cudza definicja odrzucone", async () => {
    const r = await issueVoucher(ids.salonA, { definitionId: ids.amountDefA, ...buyerOrder() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(normalizeVoucherCode(r.code)).not.toBeNull();
    expect(r).toMatchObject({ vatKind: "multi_purpose", initialValueGr: 20000 });
    const [row] = await h!.db.select().from(vouchers).where(eq(vouchers.id, r.voucherId));
    expect(row).toMatchObject({
      salonId: ids.salonA,
      definitionId: ids.amountDefA,
      status: "pending_payment",
      codeHash: hashVoucherCode(r.code),
      vatKind: "multi_purpose",
      vatRate: "23",
      netValueGr: 16260,
      initialValueGr: 20000,
      balanceGr: 20000,
      validityMonths: 12,
      paymentMarkedAt: null,
      validUntil: null,
      recipientName: "Ola",
    });
    // Kod jawnie nie trafia do bazy.
    expect(JSON.stringify(row)).not.toContain(r.code);
    expect(await eventsOf(r.voucherId)).toEqual([
      { kind: "issued", previousValue: null, newValue: "pending_payment", actorKind: "buyer", actorUserId: null },
    ]);

    // Bon na usługę: własna aktywna usługa → jednego przeznaczenia; usługa salonu B i nieaktywna → odmowa.
    const serviceDef = async (serviceId: string) =>
      (await h!.db.insert(voucherDefinitions).values(definition(ids.salonA, { kind: "service", serviceId })).returning())[0]!.id;
    const own = await issueVoucher(ids.salonA, { definitionId: await serviceDef(ids.serviceA), ...ORDER, actor: STAFF_A });
    expect(own).toMatchObject({ ok: true, vatKind: "single_purpose" });
    for (const serviceId of [ids.serviceB, ids.inactiveServiceA]) {
      const definitionId = await serviceDef(serviceId);
      expect(await issueVoucher(ids.salonA, { definitionId, ...buyerOrder() })).toEqual({ ok: false, error: "service_not_available" });
      expect(await h!.db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.definitionId, definitionId))).toEqual([]);
    }

    // Definicja salonu B z kontekstu A i definicja wyłączona.
    expect(await issueVoucher(ids.salonA, { definitionId: ids.amountDefB, ...buyerOrder() })).toEqual({ ok: false, error: "definition_not_found" });
    const [off] = await h!.db.insert(voucherDefinitions).values(definition(ids.salonA, { isActive: false })).returning({ id: voucherDefinitions.id });
    expect(await issueVoucher(ids.salonA, { definitionId: off!.id, ...buyerOrder() })).toEqual({ ok: false, error: "definition_inactive" });

    // Kolizja skrótu z bazy jest rozpoznawana (podstawa ponowienia z nowym kodem).
    const err = await h!.db
      .insert(vouchers)
      .values(voucher(ids.salonB, { codeHash: hashVoucherCode(r.code) }))
      .then(() => null, (e: unknown) => e);
    expect(isVoucherCodeHashConflict(err)).toBe(true);
  });

  it("3. oznaczenie wpłaty: raz, z ważnością od oznaczenia; drugie odrzucone (funkcja i baza MHV02)", async () => {
    const id = await issuedA();
    const m = await markVoucherPayment(ids.salonA, id, STAFF_A);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const [check] = (await h!.observer.unsafe(
      `SELECT status, payment_marked_by AS by, valid_until = payment_marked_at + make_interval(months => validity_months) AS full_validity
       FROM vouchers WHERE id = $1`,
      [id]
    )) as Array<{ status: string; by: string; full_validity: boolean }>;
    expect(check).toEqual({ status: "active", by: OWNER_A, full_validity: true });
    const events = await eventsOf(id);
    expect(events.map((e) => e.kind)).toEqual(["issued", "payment_marked"]);
    expect(events[1]).toEqual({ kind: "payment_marked", previousValue: "pending_payment", newValue: m.validUntil.toISOString(), actorKind: "staff", actorUserId: OWNER_A });

    expect(await markVoucherPayment(ids.salonA, id, STAFF_A)).toEqual({ ok: false, error: "invalid_state" });
    expect(await markVoucherPayment(ids.salonA, randomUUID(), STAFF_A)).toEqual({ ok: false, error: "not_found" });
    // Salon B nie oznaczy wpłaty bonu salonu A (RLS + filtr): dla niego bonu nie ma.
    expect(await markVoucherPayment(ids.salonB, id, { kind: "staff", userId: OWNER_B })).toEqual({ ok: false, error: "not_found" });
    expect((await eventsOf(id)).length).toBe(2);

    // Baza, z pominięciem funkcji: nadpisanie oznaczenia, oznaczenie wstecz, za krótka ważność.
    const db = h!.db;
    expect(await sqlState(db.update(vouchers).set({ paymentMarkedAt: sql`now()`, paymentMarkedBy: OWNER_B }).where(eq(vouchers.id, id)))).toBe("MHV02");
    const pending = await issuedA();
    const mark = (at: ReturnType<typeof sql>, until: ReturnType<typeof sql>) =>
      db.update(vouchers).set({ status: "active", paymentMarkedAt: at, paymentMarkedBy: OWNER_A, validUntil: until }).where(eq(vouchers.id, pending));
    expect(await sqlState(mark(sql`now() - interval '1 day'`, sql`now() + interval '13 months'`))).toBe("MHV02");
    expect(await sqlState(mark(sql`now()`, sql`now() + interval '11 months'`))).toBe("MHV02");
    // Oznaczenie bez przejścia na active i aktywacja bez oznaczenia.
    expect(
      await sqlState(db.update(vouchers).set({ paymentMarkedAt: sql`now()`, paymentMarkedBy: OWNER_A, validUntil: sql`now() + interval '12 months'` }).where(eq(vouchers.id, pending)))
    ).toBe("MHV02");
    expect(await sqlState(db.update(vouchers).set({ status: "active" }).where(eq(vouchers.id, pending)))).toBe("MHV04");
    // Nowy bon tylko jako oczekujący (rola aplikacji; właściciel tabeli przy odtwarzaniu kopii: 0042).
    expect(
      await sqlState(
        forSalon(ids.salonA).raw((tx) => tx.insert(vouchers).values(voucher(ids.salonA, { status: "active", paymentMarkedAt: new Date(), paymentMarkedBy: OWNER_A, validUntil: new Date("2040-01-01") })))
      )
    ).toBe("MHV01");
  });

  it("4. ważność: przedłużenie ze zdarzeniem; skrócenie odrzucone (funkcja i baza MHV03); przeterminowany wraca do active", async () => {
    const id = await paidA();
    const [paidRow] = await h!.db.select({ validUntil: vouchers.validUntil }).from(vouchers).where(eq(vouchers.id, id));
    const before = paidRow!.validUntil;
    const earlier = new Date(before!.getTime() - 24 * 3600 * 1000);
    const later = new Date(before!.getTime() + 30 * 24 * 3600 * 1000);

    expect(await extendVoucherValidity(ids.salonA, id, earlier, STAFF_A)).toEqual({ ok: false, error: "not_later" });
    expect(await extendVoucherValidity(ids.salonA, id, before!, STAFF_A)).toEqual({ ok: false, error: "not_later" });
    expect(await extendVoucherValidity(ids.salonA, id, new Date("nie-data"), STAFF_A)).toEqual({ ok: false, error: "invalid_date" });
    expect(await extendVoucherValidity(ids.salonA, randomUUID(), later, STAFF_A)).toEqual({ ok: false, error: "not_found" });
    expect(await sqlState(h!.db.update(vouchers).set({ validUntil: earlier }).where(eq(vouchers.id, id)))).toBe("MHV03");
    expect(await sqlState(h!.db.update(vouchers).set({ validUntil: null }).where(eq(vouchers.id, id)))).toBe("MHV03");

    const ok = await extendVoucherValidity(ids.salonA, id, later, STAFF_A);
    expect(ok).toEqual({ ok: true, previousValidUntil: before, validUntil: later, status: "active" });
    const extended = (await eventsOf(id)).at(-1)!;
    expect(extended).toMatchObject({ kind: "validity_extended", newValue: later.toISOString(), actorKind: "staff", actorUserId: OWNER_A });
    // Poprzednia data z bazy: ISO w UTC z mikrosekundami, ta sama chwila co przed przedłużeniem.
    expect(extended.previousValue).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(new Date(extended.previousValue!).getTime()).toBe(before!.getTime());

    // Bon oczekujący: ważności jeszcze nie ma (ustala ją oznaczenie wpłaty).
    const pending = await issuedA();
    expect(await extendVoucherValidity(ids.salonA, pending, later, STAFF_A)).toEqual({ ok: false, error: "invalid_state" });
    expect(await sqlState(h!.db.update(vouchers).set({ validUntil: later }).where(eq(vouchers.id, pending)))).toBe("MHV03");

    // Przeterminowany: przedłużenie w przeszłość odrzucone, w przyszłość przywraca active.
    const expired = await paidA();
    await forceExpired(expired);
    expect(await extendVoucherValidity(ids.salonA, expired, new Date(Date.now() - 24 * 3600 * 1000), STAFF_A)).toEqual({
      ok: false,
      error: "not_in_future",
    });
    const revived = await extendVoucherValidity(ids.salonA, expired, later, STAFF_A);
    expect(revived).toMatchObject({ ok: true, status: "active", validUntil: later });
  });

  it("5. przejścia stanów: niedozwolone odrzucone (MHV04), dozwolone przechodzą", async () => {
    const db = h!.db;
    const setStatus = (id: string, status: string) => db.update(vouchers).set({ status }).where(eq(vouchers.id, id));

    const pending = await issuedA();
    for (const to of ["used", "expired"]) expect(await sqlState(setStatus(pending, to)), `pending_payment → ${to}`).toBe("MHV04");
    // Anulowanie od 0032 tylko ze zdarzeniem tej samej transakcji (MHV08); funkcja je zapisuje.
    expect(await sqlState(setStatus(pending, "cancelled"))).toBe("MHV08");
    expect(await cancelVoucher(ids.salonA, pending, STAFF_A, "pending_payment")).toEqual({ ok: true, previousStatus: "pending_payment" });
    for (const to of ["pending_payment", "active", "used", "expired"]) {
      expect(await sqlState(setStatus(pending, to)), `cancelled → ${to}`).toBe("MHV04");
    }

    const active = await paidA();
    expect(await sqlState(setStatus(active, "pending_payment"))).toBe("MHV04");
    // Przed datą ważności bon nie przechodzi w przeterminowany.
    expect(await sqlState(setStatus(active, "expired"))).toBe("MHV04");
    // Od 0034 active → used tylko przy saldzie 0, razem z wykorzystaniem całego salda (MHV12).
    expect(await sqlState(setStatus(active, "used"))).toBe("MHV12");
    await db.transaction(async (tx) => {
      const [v] = await tx.select({ balanceGr: vouchers.balanceGr }).from(vouchers).where(eq(vouchers.id, active));
      await tx.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId: active, amountGr: v!.balanceGr, redeemedBy: OWNER_A });
      await tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId: active, kind: "redeemed", previousValue: String(v!.balanceGr), newValue: "0", actorKind: "staff", actorUserId: OWNER_A });
      await tx.update(vouchers).set({ balanceGr: 0, status: "used" }).where(eq(vouchers.id, active));
    });
    for (const to of ["active", "pending_payment", "cancelled", "expired"]) {
      expect(await sqlState(setStatus(active, to)), `used → ${to}`).toBe("MHV04");
    }

    const toCancel = await paidA();
    expect(await sqlState(setStatus(toCancel, "cancelled"))).toBe("MHV08");
    expect(await cancelVoucher(ids.salonA, toCancel, STAFF_A, "active")).toEqual({ ok: true, previousStatus: "active" });

    // Przeterminowany: powrót do active tylko z przedłużeniem ważności.
    const expired = await paidA();
    await forceExpired(expired);
    expect(await sqlState(setStatus(expired, "active"))).toBe("MHV04");
    expect(await sqlState(setStatus(expired, "used"))).toBe("MHV04");
  });

  it("6. korekta rodzaju pod VAT: funkcja ze zdarzeniem; bez zdarzenia odrzucona (MHV05), także pod rolą aplikacji", async () => {
    const id = await paidA();
    expect(await correctVoucherVatKind(ids.salonA, id, "multi_purpose", STAFF_A)).toEqual({ ok: false, error: "unchanged" });
    expect(await correctVoucherVatKind(ids.salonA, randomUUID(), "single_purpose", STAFF_A)).toEqual({ ok: false, error: "not_found" });
    expect(await correctVoucherVatKind(ids.salonA, id, "single_purpose", STAFF_A)).toEqual({
      ok: true,
      previousVatKind: "multi_purpose",
      vatKind: "single_purpose",
    });
    const [row] = await h!.db.select({ vatKind: vouchers.vatKind }).from(vouchers).where(eq(vouchers.id, id));
    expect(row).toEqual({ vatKind: "single_purpose" });
    expect((await eventsOf(id)).at(-1)).toEqual({
      kind: "vat_kind_corrected",
      previousValue: "multi_purpose",
      newValue: "single_purpose",
      actorKind: "staff",
      actorUserId: OWNER_A,
    });

    expect(await sqlState(h!.db.update(vouchers).set({ vatKind: "multi_purpose" }).where(eq(vouchers.id, id)))).toBe("MHV05");
    expect(
      await sqlState(
        forSalon(ids.salonA).raw((tx) =>
          tx.update(vouchers).set({ vatKind: "multi_purpose" }).where(and(eq(vouchers.id, id), eq(vouchers.salonId, ids.salonA)))
        )
      )
    ).toBe("MHV05");
    // Zdarzenie z inną parą wartości nie otwiera korekty.
    expect(
      await sqlState(
        forSalon(ids.salonA).raw(async (tx) => {
          await tx.insert(voucherEvents).values({
            salonId: ids.salonA,
            voucherId: id,
            kind: "vat_kind_corrected",
            previousValue: "multi_purpose",
            newValue: "single_purpose",
            actorKind: "staff",
            actorUserId: OWNER_A,
          });
          await tx.update(vouchers).set({ vatKind: "multi_purpose" }).where(eq(vouchers.id, id));
        })
      )
    ).toBe("MHV05");
  });

  it("7. zdarzenia: bez UPDATE i DELETE (42501 pod rolą aplikacji, MHV07 rolą migracji), bez antydatowania (MHV06), kaskada z salonu", async () => {
    const id = await paidA();
    const app = forSalon(ids.salonA);
    expect(await sqlState(app.raw((tx) => tx.update(voucherEvents).set({ newValue: "x" }).where(eq(voucherEvents.voucherId, id))))).toBe("42501");
    expect(await sqlState(app.raw((tx) => tx.delete(voucherEvents).where(eq(voucherEvents.voucherId, id))))).toBe("42501");
    expect(await sqlState(h!.db.update(voucherEvents).set({ actorUserId: OWNER_B }).where(eq(voucherEvents.voucherId, id)))).toBe("MHV07");
    expect(await sqlState(h!.db.delete(voucherEvents).where(eq(voucherEvents.voucherId, id)))).toBe("MHV07");
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["issued", "payment_marked"]);

    const backdated = {
      salonId: ids.salonA,
      voucherId: id,
      kind: "validity_extended",
      previousValue: "a",
      newValue: "b",
      actorKind: "staff",
      actorUserId: OWNER_A,
      createdAt: new Date("2020-01-01T00:00:00Z"),
    };
    expect(await sqlState(app.raw((tx) => tx.insert(voucherEvents).values(backdated)))).toBe("MHV06");
    // Kształt zdarzenia: personel bez konta i korekta na ten sam rodzaj odrzucone przez CHECK.
    const bad = { salonId: ids.salonA, voucherId: id, kind: "issued", previousValue: null, newValue: "pending_payment" };
    expect(await sqlState(app.raw((tx) => tx.insert(voucherEvents).values({ ...bad, actorKind: "staff" })))).toBe("23514");
    expect(
      await sqlState(
        app.raw((tx) =>
          tx.insert(voucherEvents).values({ ...bad, kind: "vat_kind_corrected", previousValue: "single_purpose", newValue: "single_purpose", actorKind: "staff", actorUserId: OWNER_A })
        )
      )
    ).toBe("23514");

    // Kaskada z salonu zabiera bony i zdarzenia.
    const [def] = await h!.db.insert(voucherDefinitions).values(definition(ids.salonC, { createdBy: OWNER_C })).returning({ id: voucherDefinitions.id });
    const r = await issueVoucher(ids.salonC, { definitionId: def!.id, ...buyerOrder() });
    expect(r.ok).toBe(true);
    await h!.db.delete(salons).where(eq(salons.id, ids.salonC));
    expect(await h!.db.select({ id: voucherEvents.id }).from(voucherEvents).where(eq(voucherEvents.salonId, ids.salonC))).toEqual([]);
    ids.salonC = "";
  });

  it("8. rola aplikacji: poprawka danych kupującej (wąski grant); salon B nie widzi bonu ani zdarzeń A", async () => {
    const id = await issuedA();
    expect(
      await forSalon(ids.salonA).raw((tx) =>
        tx
          .update(vouchers)
          .set({ buyerName: "Anna K.", buyerEmail: "poprawiony@example.invalid", recipientName: null, dedication: null })
          .where(and(eq(vouchers.id, id), eq(vouchers.salonId, ids.salonA)))
          .returning({ buyerEmail: vouchers.buyerEmail })
      )
    ).toEqual([{ buyerEmail: "poprawiony@example.invalid" }]);
    // Kwoty i ważność w miesiącach dalej bez UPDATE; skrót kodu tylko z oznaczeniem wpłaty (MHV10, 0032).
    for (const set of [{ initialValueGr: 1 }, { validityMonths: 60 }]) {
      expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set(set).where(eq(vouchers.id, id)))), JSON.stringify(set)).toBe("42501");
    }
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ codeHash: newVoucherCode().codeHash }).where(eq(vouchers.id, id))))
    ).toBe("MHV10");
    expect(await forSalon(ids.salonB).raw((tx) => tx.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.id, id)))).toEqual([]);
    expect(
      await forSalon(ids.salonB).raw((tx) => tx.select({ id: voucherEvents.id }).from(voucherEvents).where(eq(voucherEvents.voucherId, id)))
    ).toEqual([]);
    // Salon B nie dopisze zdarzenia do bonu A (polityka RLS / klucz (voucher_id, salon_id)).
    expect(
      await sqlState(
        forSalon(ids.salonB).raw((tx) =>
          tx.insert(voucherEvents).values({ salonId: ids.salonB, voucherId: id, kind: "cancelled", previousValue: "pending_payment", newValue: "cancelled", actorKind: "system" })
        )
      )
    ).not.toBeNull();
  });
});
