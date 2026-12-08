/**
 * Bony podarunkowe (migracja 0030: `voucher_definitions`, `vouchers`, `voucher_redemptions`) na
 * PRAWDZIWYM Postgresie:
 * 1. definicje: poprawna przechodzi; CHECK-i (23514) odrzucają rodzaj, usługę przy bonie na kwotę,
 *    nazwę, kwotę ≤ 0 i ponad limit, stawkę spoza listy, ważność < 12 i > 60 miesięcy, puste konto;
 * 2. bony: saldo 0 ≤ saldo ≤ wartość początkowa, format skrótu kodu (43 znaki base64url, skrót
 *    z `newVoucherCode` przechodzi), UNIQUE skrótu (23505), stany opłacone wymagają oznaczenia
 *    wpłaty i daty ważności, para oznaczenia wpłaty, ważność po wpłacie;
 * 3. realizacje: klucz (voucher_id, salon_id) — realizacja bonu salonu A w salonie B → 23503;
 *    kwota > 0;
 * 4. rola aplikacji (forSalon): salon B nie widzi i nie zmienia definicji ani bonu A; wstawienie
 *    wiersza innego salonu → 42501; DELETE definicji i bonu → 42501; UPDATE treści bonu (tytuł,
 *    skrót) → 42501, UPDATE salda i statusu → wolno; realizacje tylko do dopisywania;
 * 5. usunięcie salonu zabiera definicje, bony i realizacje kaskadą.
 *
 * Od 0031 bon powstaje wyłącznie jako oczekujący na wpłatę (wyzwalacz `vouchers_guard`, MHV01),
 * więc opłacony bon fixture buduje INSERT + UPDATE oznaczenia wpłaty z czasem transakcji
 * (`insertPaid`). Gwarancje 0031 sprawdza `vouchers-guarantees.pg.test.ts`.
 *
 * Mocki: logger. Baza, RLS i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-bony-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/vouchers.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { salons, user, voucherDefinitions, voucherEvents, voucherRedemptions, vouchers } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { newVoucherCode } from "@/lib/vouchers/code";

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

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-bony-${RUN}-a`;
const OWNER_B = `it-bony-${RUN}-b`;
const OWNER_C = `it-bony-${RUN}-c`;
const ids = { salonA: "", salonB: "", salonC: "" };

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

const PAID_AT = new Date("2026-12-06T10:00:00Z");
const VALID_UNTIL = new Date("2027-12-06T10:00:00Z");

/** Bon oczekujący na wpłatę (bez oznaczenia); `paid` = aktywny po oznaczeniu wpłaty. */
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
/** Opłacone stany w jednym INSERT (do przypadków, które baza ma odrzucić). */
const paid = (salonId: string, over: Partial<NewVoucher> = {}): NewVoucher =>
  voucher(salonId, { status: "active", paymentMarkedAt: PAID_AT, paymentMarkedBy: OWNER_A, validUntil: VALID_UNTIL, ...over });

type Writer = Pick<DbTx, "insert" | "update">;

/** Opłacony bon: INSERT oczekującego + UPDATE oznaczenia wpłaty (jedyna droga od 0031); zwraca id. */
async function insertPaid(q: Writer, salonId: string, over: Partial<NewVoucher> = {}, markedBy = OWNER_A): Promise<string> {
  const [v] = await q.insert(vouchers).values(voucher(salonId, over)).returning({ id: vouchers.id });
  await q
    .update(vouchers)
    .set({ status: "active", paymentMarkedAt: sql`now()`, paymentMarkedBy: markedBy, validUntil: sql`now() + interval '12 months'` })
    .where(eq(vouchers.id, v!.id));
  return v!.id;
}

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

const suite = h ? describe : describe.skip;

suite("bony podarunkowe — prawdziwy Postgres (migracja 0030)", () => {
  beforeAll(async () => {
    const db = h!.db;
    for (const id of [OWNER_A, OWNER_B, OWNER_C]) {
      await db.insert(user).values({ id, name: "IT bony", email: `${id}@example.invalid` });
    }
    ids.salonA = (await db.insert(salons).values({ name: `IT bony A ${RUN}`, ownerId: OWNER_A }).returning())[0]!.id;
    ids.salonB = (await db.insert(salons).values({ name: `IT bony B ${RUN}`, ownerId: OWNER_B }).returning())[0]!.id;
    ids.salonC = (await db.insert(salons).values({ name: `IT bony C ${RUN}`, ownerId: OWNER_C }).returning())[0]!.id;
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB, ids.salonC].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B, OWNER_C]));
    await h.end();
  });

  it("1. definicje: poprawne przechodzą, CHECK-i odrzucają niepoprawne pola (23514)", async () => {
    const db = h!.db;
    expect(await sqlState(db.insert(voucherDefinitions).values(definition(ids.salonA)))).toBeNull();
    // Brzegi: 1 grosz, 100 000 zł brutto, 12 i 60 miesięcy, każda stawka.
    for (const over of [
      { grossAmountGr: 1 },
      { grossAmountGr: 10_000_000 },
      { validityMonths: 60 },
      { vatRate: "8" },
      { vatRate: "5" },
      { vatRate: "0" },
      { vatRate: "zw" },
    ]) {
      expect(await sqlState(db.insert(voucherDefinitions).values(definition(ids.salonA, over))), JSON.stringify(over)).toBeNull();
    }

    const bad: Array<[string, Partial<NewDefinition>]> = [
      ["rodzaj spoza listy", { kind: "gift" }],
      ["usługa przy bonie na kwotę", { serviceId: randomUUID() }],
      ["pusta nazwa", { name: "" }],
      ["nazwa 81 znaków", { name: "x".repeat(81) }],
      ["kwota 0", { grossAmountGr: 0 }],
      ["kwota ujemna", { grossAmountGr: -100 }],
      ["cena ponad 100 000 zł brutto", { grossAmountGr: 10_000_001 }],
      ["stawka 7", { vatRate: "7" }],
      ["ważność 11 miesięcy", { validityMonths: 11 }],
      ["ważność 61 miesięcy", { validityMonths: 61 }],
      ["puste konto", { createdBy: "" }],
    ];
    for (const [name, over] of bad) {
      expect(await sqlState(db.insert(voucherDefinitions).values(definition(ids.salonA, over))), name).toBe("23514");
    }
  });

  it("1b. migracja 0035: definicja trzyma cenę brutto (gross_amount_gr z CHECK 1..10 000 000), bez kolumny netto", async () => {
    const db = h!.db;
    const cols = await db.execute(sql`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'voucher_definitions' AND column_name IN ('net_amount_gr', 'gross_amount_gr')`);
    expect((cols as unknown as Array<{ column_name: string }>).map((r) => r.column_name)).toEqual(["gross_amount_gr"]);
    const checks = await db.execute(sql`
      SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.voucher_definitions'::regclass AND conname LIKE 'voucher_definitions_%amount_range'`);
    expect([...(checks as unknown as Array<{ conname: string; def: string }>)]).toEqual([
      { conname: "voucher_definitions_gross_amount_range", def: "CHECK (((gross_amount_gr >= 1) AND (gross_amount_gr <= 10000000)))" },
    ]);
    const [comment] = (await db.execute(sql`SELECT obj_description('public.voucher_definitions'::regclass, 'pg_class') AS c`)) as unknown as Array<{ c: string }>;
    expect(comment!.c).toContain("cena brutto");
  });

  it("2. bony: saldo w zakresie, skrót kodu, UNIQUE skrótu, stany opłacone (23514 / 23505 / MHV01)", async () => {
    const db = h!.db;
    expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonA)))).toBeNull();
    expect(await sqlState(insertPaid(db, ids.salonA))).toBeNull();
    // Brzegi ważności z definicji: 12 i 60 miesięcy.
    expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonA, { validityMonths: 60 })))).toBeNull();

    const bad: Array<[string, Partial<NewVoucher>]> = [
      ["wartość początkowa poniżej netto", { initialValueGr: 16000, balanceGr: 16000 }],
      ["skrót za krótki", { codeHash: "a".repeat(42) }],
      ["skrót ze znakiem spoza base64url", { codeHash: `${"a".repeat(42)}+` }],
      ["kod jawny zamiast skrótu", { codeHash: "ABCD-EFGH-JKLM-NPQR" }],
      ["rodzaj VAT spoza listy", { vatKind: "mixed" }],
      ["stawka spoza listy", { vatRate: "7" }],
      ["pusta kupująca", { buyerName: "" }],
      ["imię obdarowanej 61 znaków", { recipientName: "x".repeat(61) }],
      ["dedykacja 301 znaków", { dedication: "x".repeat(301) }],
      ["ważność 11 miesięcy", { validityMonths: 11 }],
      ["ważność 61 miesięcy", { validityMonths: 61 }],
    ];
    for (const [name, over] of bad) {
      expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonA, over))), name).toBe("23514");
    }

    // Od 0031 nowy bon tylko oczekujący, bez oznaczenia wpłaty i z pełnym saldem (wyzwalacz, MHV01)
    // dla roli aplikacji. Od 0042 właściciel tabeli (odtwarzanie kopii) wstawia bon w stanie ze
    // źródła; pełny przebieg w restore-owner-guards.pg.
    const notPending: Array<[string, NewVoucher]> = [
      ["opłacony w jednym INSERT", paid(ids.salonA)],
      ["saldo ujemne", voucher(ids.salonA, { balanceGr: -1 })],
      ["saldo niższe niż wartość początkowa", voucher(ids.salonA, { balanceGr: 100 })],
      ["status spoza listy", voucher(ids.salonA, { status: "paid" })],
      ["aktywny bez oznaczenia wpłaty", voucher(ids.salonA, { status: "active", validUntil: VALID_UNTIL })],
      ["sam czas oznaczenia wpłaty", voucher(ids.salonA, { paymentMarkedAt: PAID_AT })],
      ["sama data ważności", voucher(ids.salonA, { validUntil: VALID_UNTIL })],
    ];
    for (const [name, row] of notPending) {
      expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.insert(vouchers).values(row))), name).toBe("MHV01");
    }

    // Od 0034 saldo zmienia tylko wykorzystanie (wyzwalacz MHV11 przed CHECK salda), także rolą
    // migracji; pełny przebieg sprawdza vouchers-redemption.pg.
    const paidId = await insertPaid(db, ids.salonA);
    expect(await sqlState(db.update(vouchers).set({ balanceGr: -1 }).where(eq(vouchers.id, paidId)))).toBe("MHV11");
    expect(await sqlState(db.update(vouchers).set({ balanceGr: 20001 }).where(eq(vouchers.id, paidId)))).toBe("MHV11");
    expect(await sqlState(db.update(vouchers).set({ balanceGr: 0, status: "used" }).where(eq(vouchers.id, paidId)))).toBe("MHV11");

    const { codeHash } = newVoucherCode();
    expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonA, { codeHash })))).toBeNull();
    // Skrót kodu unikalny globalnie — także między salonami.
    expect(await sqlState(db.insert(vouchers).values(voucher(ids.salonB, { codeHash })))).toBe("23505");
  });

  it("3. realizacje: bon salonu A nie do zrealizowania w salonie B (23503); kwota > 0", async () => {
    const db = h!.db;
    const v = { id: await insertPaid(db, ids.salonA) };
    expect(
      await sqlState(db.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId: v!.id, amountGr: 5000, redeemedBy: OWNER_A }))
    ).toBeNull();
    expect(
      await sqlState(db.insert(voucherRedemptions).values({ salonId: ids.salonB, voucherId: v!.id, amountGr: 5000, redeemedBy: OWNER_B }))
    ).toBe("23503");
    expect(
      await sqlState(db.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId: v!.id, amountGr: 0, redeemedBy: OWNER_A }))
    ).toBe("23514");
    expect(
      await sqlState(db.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId: v!.id, amountGr: 100, redeemedBy: "" }))
    ).toBe("23514");
  });

  it("4. rola aplikacji: salon B nie widzi i nie zmienia definicji ani bonu A; uprawnienia kolumnowe", async () => {
    const [def] = await forSalon(ids.salonA).raw((tx) =>
      tx.insert(voucherDefinitions).values(definition(ids.salonA)).returning({ id: voucherDefinitions.id })
    );
    const defId = def!.id;
    // Rola aplikacji: INSERT oczekującego + UPDATE oznaczenia wpłaty (kolumny z uprawnieniem).
    const voucherId = await forSalon(ids.salonA).raw((tx) => insertPaid(tx, ids.salonA, { definitionId: defId }));

    // Wiersz innego salonu wstawiany w kontekście A → polityka RLS (42501).
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.insert(voucherDefinitions).values(definition(ids.salonB))))).toBe("42501");
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.insert(vouchers).values(voucher(ids.salonB))))).toBe("42501");

    // Salon B: nie widzi, nie zmienia.
    expect(
      await forSalon(ids.salonB).raw((tx) => tx.select({ id: voucherDefinitions.id }).from(voucherDefinitions).where(eq(voucherDefinitions.id, defId)))
    ).toEqual([]);
    expect(
      await forSalon(ids.salonB).raw((tx) =>
        tx.update(voucherDefinitions).set({ isActive: false, grossAmountGr: 1 }).where(eq(voucherDefinitions.id, defId)).returning({ id: voucherDefinitions.id })
      )
    ).toEqual([]);
    expect(await forSalon(ids.salonB).raw((tx) => tx.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.id, voucherId)))).toEqual([]);
    expect(
      await forSalon(ids.salonB).raw((tx) =>
        tx.update(vouchers).set({ balanceGr: 0 }).where(eq(vouchers.id, voucherId)).returning({ id: vouchers.id })
      )
    ).toEqual([]);
    // Salon B nie dopisze realizacji do bonu A (RLS na bonie A + klucz (voucher_id, salon_id)).
    expect(
      await sqlState(
        forSalon(ids.salonB).raw((tx) =>
          tx.insert(voucherRedemptions).values({ salonId: ids.salonB, voucherId, amountGr: 100, redeemedBy: OWNER_B })
        )
      )
    ).not.toBeNull();

    // Salon A: edycja definicji, saldo i status bonu — wolno.
    expect(
      await forSalon(ids.salonA).raw((tx) =>
        tx.update(voucherDefinitions).set({ isActive: false }).where(eq(voucherDefinitions.id, defId)).returning({ isActive: voucherDefinitions.isActive })
      )
    ).toEqual([{ isActive: false }]);
    // Saldo od 0034 tylko razem z wykorzystaniem i zdarzeniem redeemed tej samej transakcji.
    expect(
      await forSalon(ids.salonA).raw(async (tx) => {
        await tx.insert(voucherRedemptions).values({ salonId: ids.salonA, voucherId, amountGr: 5000, redeemedBy: OWNER_A });
        await tx.insert(voucherEvents).values({ salonId: ids.salonA, voucherId, kind: "redeemed", previousValue: "20000", newValue: "15000", actorKind: "staff", actorUserId: OWNER_A });
        return tx.update(vouchers).set({ balanceGr: 15000 }).where(eq(vouchers.id, voucherId)).returning({ balanceGr: vouchers.balanceGr });
      })
    ).toEqual([{ balanceGr: 15000 }]);

    // Treść bonu (tytuł, wartość) bez UPDATE dla roli aplikacji; skrót kodu ma wąski grant od 0032,
    // ale zmienia się tylko razem z oznaczeniem wpłaty (MHV10).
    for (const set of [{ title: "Podmieniony" }, { initialValueGr: 99999 }]) {
      expect(
        await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set(set).where(eq(vouchers.id, voucherId)))),
        JSON.stringify(Object.keys(set))
      ).toBe("42501");
    }
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(vouchers).set({ codeHash: newVoucherCode().codeHash }).where(eq(vouchers.id, voucherId))))
    ).toBe("MHV10");
    // Bez DELETE: definicja i bon zostają, realizacje tylko do dopisywania.
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.delete(voucherDefinitions).where(eq(voucherDefinitions.id, defId))))).toBe("42501");
    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.delete(vouchers).where(eq(vouchers.id, voucherId))))).toBe("42501");
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.update(voucherRedemptions).set({ amountGr: 1 }).where(eq(voucherRedemptions.voucherId, voucherId))))
    ).toBe("42501");
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.delete(voucherRedemptions).where(eq(voucherRedemptions.voucherId, voucherId))))
    ).toBe("42501");

    const [still] = await h!.db.select({ title: vouchers.title, balanceGr: vouchers.balanceGr }).from(vouchers).where(eq(vouchers.id, voucherId));
    expect(still).toEqual({ title: "Bon 200 zł", balanceGr: 15000 });
  });

  it("5. usunięcie salonu zabiera definicje, bony i realizacje kaskadą", async () => {
    const db = h!.db;
    const [def] = await db.insert(voucherDefinitions).values(definition(ids.salonC, { createdBy: OWNER_C })).returning({ id: voucherDefinitions.id });
    const v = { id: await insertPaid(db, ids.salonC, { definitionId: def!.id }, OWNER_C) };
    await db.insert(voucherRedemptions).values({ salonId: ids.salonC, voucherId: v!.id, amountGr: 100, redeemedBy: OWNER_C });

    await db.delete(salons).where(eq(salons.id, ids.salonC));
    expect(await db.select({ id: voucherDefinitions.id }).from(voucherDefinitions).where(eq(voucherDefinitions.salonId, ids.salonC))).toEqual([]);
    expect(await db.select({ id: vouchers.id }).from(vouchers).where(eq(vouchers.salonId, ids.salonC))).toEqual([]);
    expect(await db.select({ id: voucherRedemptions.id }).from(voucherRedemptions).where(eq(voucherRedemptions.salonId, ids.salonC))).toEqual([]);
    ids.salonC = "";
  });

  it("6. usunięcie definicji (rola migracji) zostawia sprzedany bon z definition_id = null", async () => {
    const db = h!.db;
    const [def] = await db.insert(voucherDefinitions).values(definition(ids.salonA)).returning({ id: voucherDefinitions.id });
    const v = { id: await insertPaid(db, ids.salonA, { definitionId: def!.id }) };
    await db.delete(voucherDefinitions).where(eq(voucherDefinitions.id, def!.id));
    const [after] = await db.select({ definitionId: vouchers.definitionId, title: vouchers.title }).from(vouchers).where(eq(vouchers.id, v!.id));
    expect(after).toEqual({ definitionId: null, title: "Bon 200 zł" });
  });
});
