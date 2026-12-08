/**
 * Funkcje serwera bonów (`src/lib/server/vouchers.ts`) bez bazy: rozpoznanie kolizji skrótu,
 * ponowienie z nowym kodem, kolumny aktora, reguła przedłużenia i przebiegi funkcji na atrapie
 * transakcji (kolejność zapytań, zdarzenie w tej samej transakcji, odmowy biznesowe).
 * Prawdziwą bazę, wyzwalacze i RLS sprawdza `__tests__/pg/vouchers-guarantees.pg.test.ts` (CI).
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Atrapa transakcji Drizzle: każde wywołanie najwyższego poziomu (select, insert, update, execute)
 * zwraca łańcuch, który po `await` oddaje kolejny wynik z kolejki. Zapisuje nazwy wywołań
 * i argumenty `values`/`set`.
 */
const h = vi.hoisted(() => {
  const state = {
    results: [] as unknown[],
    calls: [] as Array<{ op: string; values?: unknown; set?: unknown; where?: unknown }>,
    /** Blokada sprzedaży online (`VOUCHER_ONLINE_SALE_OPEN`); w testach otwarta, chyba że test ją zamknie. */
    saleOpen: true,
  };
  function chain(op: string) {
    const call: { op: string; values?: unknown; set?: unknown; where?: unknown } = { op };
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
          return (arg: unknown) => {
            if (prop === "values") call.values = arg;
            if (prop === "set") call.set = arg;
            if (prop === "where") call.where = arg;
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
    execute: () => chain("execute"),
    transaction: (fn: (sp: unknown) => Promise<unknown>) => fn(tx),
  };
  /** Każde wywołanie `forSalon` = nowa transakcja, czyli osobne połączenie z puli. */
  const forSalon = vi.fn(() => ({ raw: (fn: (tx: unknown) => Promise<unknown>) => fn(tx) }));
  return { state, tx, forSalon, isActiveSalonService: vi.fn(), readSalonWriteAccess: vi.fn() };
});

vi.mock("@/lib/server/repository", () => ({ forSalon: h.forSalon }));
vi.mock("@/lib/server/voucher-definitions", () => ({ isActiveSalonService: h.isActiveSalonService }));
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
  readSalonWriteAccess: h.readSalonWriteAccess,
}));
vi.mock("@/lib/vouchers/sale-texts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vouchers/sale-texts")>()),
  get VOUCHER_ONLINE_SALE_OPEN() {
    return h.state.saleOpen;
  },
}));
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { CURRENT_SALON_NOTICE_TEMPLATE } from "@/lib/legal/salon-notice";
import {
  correctVoucherVatKind,
  eventActorColumns,
  expireVoucherOrder,
  extendValidityRefusal,
  extendVoucherValidity,
  insertWithFreshVoucherCode,
  isVoucherCodeHashConflict,
  cancelVoucher,
  issueVoucher,
  markVoucherPayment,
  readVoucherForDelivery,
  recordVoucherCodeSent,
  reissueVoucherCode,
  sellVoucherInSalon,
  inSalonSaleEmailLimitReached,
  inSalonSaleVoucherId,
  readVoucherResendOrigin,
  VOUCHER_IN_SALON_BUYER_NAME,
  VOUCHER_IN_SALON_EMAIL_DAILY_LIMIT,
  voucherSaleOffer,
  voucherSaleReadiness,
  voucherSaleState,
  VOUCHER_CODE_MAX_ATTEMPTS,
  VOUCHER_ORDER_BUYER_DAILY_LIMIT,
  VOUCHER_ORDER_SALON_DAILY_LIMIT,
} from "@/lib/server/vouchers";
import { hashVoucherCode } from "@/lib/vouchers/code";
import type { SQL } from "drizzle-orm";

const SALON = "00000000-0000-4000-8000-00000000000a";
const VOUCHER = "00000000-0000-4000-8000-0000000000b1";
const STAFF = { kind: "staff", userId: "user-1" } as const;
const conflict = () => Object.assign(new Error("duplicate"), { code: "23505", constraint_name: "vouchers_code_hash_uq" });

const amountDef = {
  id: "def-1",
  kind: "amount",
  serviceId: null,
  name: "Bon 200 zł",
  grossAmountGr: 20000,
  vatRate: "23",
  validityMonths: 12,
  isActive: true,
};
/** Wydanie przez personel salonu: bez warunków sprzedaży online i limitów (te sprawdza blok kupującej). */
const ORDER = { buyerName: "Anna", buyerEmail: "anna@example.invalid", actor: STAFF };
const BUYER_ORDER = { ...ORDER, actor: { kind: "buyer" } as const };
/** Wiersz salonu z kompletem warunków sprzedaży (NIP z poprawną sumą kontrolną, dane fikcyjne). */
const saleReadySalon = (over: Record<string, unknown> = {}) => ({
  name: "Salon Testowy",
  address: "ul. Testowa 1, 00-001 Warszawa",
  email: "salon@example.invalid",
  phone: null,
  settingsJson: {
    modules: { giftVouchers: true },
    nip: "1234563218",
    sellerLegalName: "Anna Testowa Salon Testowy",
    privacyNoticeUrl: "https://example.invalid/rodo",
    vouchers: { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2026-12-07" },
  },
  ...over,
});

const ops = () => h.state.calls.map((c) => c.op);
const eventValues = () => h.state.calls.filter((c) => c.op === "insert").map((c) => c.values).at(-1) as Record<string, unknown>;

beforeEach(() => {
  h.state.results = [];
  h.state.calls = [];
  h.state.saleOpen = true;
  h.isActiveSalonService.mockReset();
  h.readSalonWriteAccess.mockReset();
  h.readSalonWriteAccess.mockResolvedValue({ mode: "full" });
  h.forSalon.mockClear();
});

describe("isVoucherCodeHashConflict", () => {
  it("23505 indeksu skrótu (postgres-js i node-postgres) → true", () => {
    expect(isVoucherCodeHashConflict(conflict())).toBe(true);
    expect(isVoucherCodeHashConflict({ code: "23505", constraint: "vouchers_code_hash_uq" })).toBe(true);
  });

  it("opakowany przez Drizzle w cause (do 3 poziomów) → true; głębiej → false", () => {
    expect(isVoucherCodeHashConflict(new Error("q", { cause: conflict() }))).toBe(true);
    expect(isVoucherCodeHashConflict({ cause: { cause: conflict() } })).toBe(true);
    expect(isVoucherCodeHashConflict({ cause: { cause: { cause: conflict() } } })).toBe(false);
  });

  it("inny indeks, inny kod, brak błędu → false", () => {
    expect(isVoucherCodeHashConflict({ code: "23505", constraint_name: "salons_slug_uq" })).toBe(false);
    expect(isVoucherCodeHashConflict({ code: "23514", constraint_name: "vouchers_code_hash_uq" })).toBe(false);
    expect(isVoucherCodeHashConflict(null)).toBe(false);
    expect(isVoucherCodeHashConflict("23505")).toBe(false);
  });
});

describe("insertWithFreshVoucherCode", () => {
  const codes = () => {
    let n = 0;
    return vi.fn(() => {
      n += 1;
      return { code: `KOD${n}`, codeHash: `hash${n}` };
    });
  };

  it("pierwsza próba udana → wiersz i kod tej próby", async () => {
    const insert = vi.fn(async (hash: string) => ({ hash }));
    expect(await insertWithFreshVoucherCode(insert, codes())).toEqual({ row: { hash: "hash1" }, code: "KOD1" });
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("kolizja skrótu → nowy kod; zwraca kod udanej próby", async () => {
    const insert = vi.fn(async (hash: string) => {
      if (hash !== "hash3") throw new Error("q", { cause: conflict() });
      return { hash };
    });
    expect(await insertWithFreshVoucherCode(insert, codes())).toEqual({ row: { hash: "hash3" }, code: "KOD3" });
    expect(insert.mock.calls.map((c) => c[0])).toEqual(["hash1", "hash2", "hash3"]);
  });

  it("inny błąd → bez ponowienia, ten sam błąd", async () => {
    const boom = Object.assign(new Error("fk"), { code: "23503" });
    const insert = vi.fn(async () => {
      throw boom;
    });
    await expect(insertWithFreshVoucherCode(insert, codes())).rejects.toBe(boom);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("same kolizje → błąd po limicie prób, bez żadnego kodu w komunikacie", async () => {
    const insert = vi.fn(async () => {
      throw conflict();
    });
    const err = await insertWithFreshVoucherCode(insert, codes()).catch((e: Error) => e);
    expect(insert).toHaveBeenCalledTimes(VOUCHER_CODE_MAX_ATTEMPTS);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain(String(VOUCHER_CODE_MAX_ATTEMPTS));
    expect((err as Error).message).not.toMatch(/KOD|hash/);
  });
});

describe("eventActorColumns", () => {
  it("personel z kontem; kupująca i system bez konta", () => {
    expect(eventActorColumns(STAFF)).toEqual({ actorKind: "staff", actorUserId: "user-1" });
    expect(eventActorColumns({ kind: "buyer" })).toEqual({ actorKind: "buyer", actorUserId: null });
    expect(eventActorColumns({ kind: "system" })).toEqual({ actorKind: "system", actorUserId: null });
  });
});

describe("extendValidityRefusal", () => {
  const now = new Date("2027-06-01T12:00:00Z");
  const until = new Date("2027-12-01T00:00:00Z");

  it("aktywny, data później i w przyszłości → null", () => {
    expect(extendValidityRefusal({ status: "active", validUntil: until }, new Date("2028-01-01"), now)).toBeNull();
  });

  it("przeterminowany z datą w przyszłości → null (wraca do active)", () => {
    const past = new Date("2027-01-01T00:00:00Z");
    expect(extendValidityRefusal({ status: "expired", validUntil: past }, new Date("2027-07-01"), now)).toBeNull();
  });

  it("stan bez ważności albo poza active/expired → invalid_state", () => {
    for (const status of ["pending_payment", "used", "cancelled"]) {
      expect(extendValidityRefusal({ status, validUntil: until }, new Date("2030-01-01"), now), status).toBe("invalid_state");
    }
    expect(extendValidityRefusal({ status: "active", validUntil: null }, new Date("2030-01-01"), now)).toBe("invalid_state");
  });

  it("ta sama albo wcześniejsza data → not_later", () => {
    expect(extendValidityRefusal({ status: "active", validUntil: until }, new Date(until), now)).toBe("not_later");
    expect(extendValidityRefusal({ status: "active", validUntil: until }, new Date(until.getTime() - 1), now)).toBe("not_later");
  });

  it("przeterminowany, nowa data później, ale nie w przyszłości → not_in_future (brzeg: równa now)", () => {
    const past = new Date("2027-01-01T00:00:00Z");
    expect(extendValidityRefusal({ status: "expired", validUntil: past }, new Date(now), now)).toBe("not_in_future");
    expect(extendValidityRefusal({ status: "expired", validUntil: past }, new Date("2027-03-01"), now)).toBe("not_in_future");
  });
});

describe("issueVoucher (atrapa transakcji)", () => {
  it("definicja na kwotę → bon oczekujący, rodzaj różnego przeznaczenia, zdarzenie 'issued' po bonie", async () => {
    h.state.results = [[amountDef], [{ id: "svc-1" }], [{ id: VOUCHER }], undefined];
    const r = await issueVoucher(SALON, { ...ORDER, definitionId: "def-1", recipientName: "Ola" });
    expect(r).toMatchObject({ ok: true, voucherId: VOUCHER, vatKind: "multi_purpose", initialValueGr: 20000 });
    if (!r.ok) return;
    expect(ops()).toEqual(["select", "select", "insert", "insert"]);
    const voucherRow = h.state.calls[2]!.values as Record<string, unknown>;
    expect(voucherRow).toMatchObject({
      salonId: SALON,
      definitionId: "def-1",
      kind: "amount",
      serviceId: null,
      netValueGr: 16260,
      initialValueGr: 20000,
      balanceGr: 20000,
      validityMonths: 12,
      recipientName: "Ola",
      dedication: null,
    });
    // W wierszu bonu tylko skrót; kod jawny nie trafia do zapytania.
    expect(JSON.stringify(voucherRow)).not.toContain(r.code);
    expect(eventValues()).toEqual({
      salonId: SALON,
      voucherId: VOUCHER,
      kind: "issued",
      previousValue: null,
      newValue: "pending_payment",
      actorKind: "staff",
      actorUserId: "user-1",
    });
  });

  it.each([
    ["23", 50000, 40650],
    ["8", 10000, 9259],
    ["5", 15000, 14286],
    ["0", 30000, 30000],
    ["zw", 30000, 30000],
  ] as const)("cena brutto ze stawką %s: brutto %s gr bez zmian w wartości i saldzie, netto %s gr z brutto", async (vatRate, gross, net) => {
    h.state.results = [[{ ...amountDef, grossAmountGr: gross, vatRate }], [], [{ id: VOUCHER }], undefined];
    const r = await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" });
    expect(r).toMatchObject({ ok: true, initialValueGr: gross });
    expect(h.state.calls[2]!.values).toMatchObject({ vatRate, netValueGr: net, initialValueGr: gross, balanceGr: gross });
  });

  it("salon bez aktywnych usług → także różnego przeznaczenia (brak stawek do porównania)", async () => {
    h.state.results = [[amountDef], [], [{ id: VOUCHER }], undefined];
    expect(await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).toMatchObject({ ok: true, vatKind: "multi_purpose" });
  });

  it("bon na aktywną usługę salonu → jednego przeznaczenia; sprawdzenie usługi w tej samej transakcji", async () => {
    h.isActiveSalonService.mockResolvedValue(true);
    h.state.results = [[{ ...amountDef, kind: "service", serviceId: "svc-1" }], [{ id: VOUCHER }], undefined];
    expect(await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).toMatchObject({ ok: true, vatKind: "single_purpose" });
    expect(h.isActiveSalonService).toHaveBeenCalledWith(h.tx, SALON, "svc-1");
    expect(h.state.calls[1]!.values).toMatchObject({ kind: "service", serviceId: "svc-1" });
  });

  it("usługa spoza salonu albo nieaktywna → service_not_available, bez zapisu", async () => {
    h.isActiveSalonService.mockResolvedValue(false);
    h.state.results = [[{ ...amountDef, kind: "service", serviceId: "svc-b" }]];
    expect(await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "service_not_available" });
    expect(ops()).toEqual(["select"]);
  });

  it("definicja na usługę bez usługi → service_not_available", async () => {
    h.state.results = [[{ ...amountDef, kind: "service", serviceId: null }]];
    expect(await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "service_not_available" });
    expect(h.isActiveSalonService).not.toHaveBeenCalled();
  });

  it("brak definicji / definicja wyłączona → odmowa bez zapisu", async () => {
    h.state.results = [[]];
    expect(await issueVoucher(SALON, { ...ORDER, definitionId: "x" })).toEqual({ ok: false, error: "definition_not_found" });
    h.state.results = [[{ ...amountDef, isActive: false }]];
    expect(await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "definition_inactive" });
    expect(ops().filter((o) => o === "insert")).toEqual([]);
  });

  it("kolizja skrótu przy INSERT → ponowienie z nowym skrótem, jedno zdarzenie", async () => {
    h.state.results = [[amountDef], [], new Error("q", { cause: conflict() }), [{ id: VOUCHER }], undefined];
    const r = await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" });
    expect(r.ok).toBe(true);
    const inserts = h.state.calls.filter((c) => c.op === "insert");
    expect(inserts).toHaveLength(3);
    const [first, second] = inserts.map((c) => (c.values as { codeHash: string }).codeHash);
    expect(first).not.toBe(second);
    expect((inserts[2]!.values as { kind: string }).kind).toBe("issued");
  });

  it("błąd bazy przy zdarzeniu → leci dalej (transakcja się cofa)", async () => {
    const boom = new Error("db down");
    h.state.results = [[amountDef], [], [{ id: VOUCHER }], boom];
    await expect(issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).rejects.toBe(boom);
  });
});

describe("issueVoucher z kupującą (atrapa transakcji)", () => {
  /** Kolejka do limitów: lock_timeout, blokada doradcza, zamówienia salonu, zamówienia adresu. */
  const limits = (salonRows: unknown[] = [], buyerRows: unknown[] = []) => [undefined, undefined, salonRows, buyerRows];

  it("salon demo → odmowa bez transakcji i bez odczytu", async () => {
    expect(await issueVoucher(DEMO_SALON_ID, { ...BUYER_ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "demo_salon" });
    expect(ops()).toEqual([]);
  });

  it("komplet warunków → bon z danymi sprzedawcy i numerem BLIK; zdarzenie kupującej", async () => {
    h.state.results = [[saleReadySalon()], ...limits(), [amountDef], [], [{ id: VOUCHER }], undefined];
    const r = await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "def-1" });
    expect(r).toMatchObject({
      ok: true,
      sale: {
        blikPhone: "+48500600700",
        seller: { name: "Salon Testowy", nip: "1234563218", email: "salon@example.invalid", privacyNoticeUrl: "https://example.invalid/rodo" },
      },
    });
    expect(ops()).toEqual(["select", "execute", "execute", "select", "select", "select", "select", "insert", "insert"]);
    expect(eventValues()).toMatchObject({ kind: "issued", actorKind: "buyer", actorUserId: null });
  });

  it("brak salonu / moduł wyłączony / brak danych sprzedawcy lub klauzuli / brak numeru BLIK → odmowa bez zapisu", async () => {
    const cases: Array<[unknown[], string]> = [
      [[], "salon_not_found"],
      [[saleReadySalon({ settingsJson: { ...saleReadySalon().settingsJson, modules: { giftVouchers: false } } })], "module_disabled"],
      [[saleReadySalon({ address: null })], "seller_data_missing"],
      [[saleReadySalon({ settingsJson: { ...saleReadySalon().settingsJson, nip: "1234567890" } })], "seller_data_missing"],
      [[saleReadySalon({ settingsJson: { ...saleReadySalon().settingsJson, privacyNoticeUrl: undefined } })], "seller_data_missing"],
      [[saleReadySalon({ settingsJson: { ...saleReadySalon().settingsJson, privacyNoticeUrl: "javascript:alert(1)" } })], "seller_data_missing"],
      [[saleReadySalon({ settingsJson: { ...saleReadySalon().settingsJson, vouchers: undefined } })], "payment_not_configured"],
    ];
    for (const [salonRow, error] of cases) {
      h.state.results = [salonRow];
      h.state.calls = [];
      expect(await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "def-1" }), error).toEqual({ ok: false, error });
      expect(ops(), error).toEqual(["select"]);
    }
  });

  it("limit salonu albo adresu e-mail → rate_limited bez zapisu", async () => {
    const full = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `v${i}` }));
    h.state.results = [[saleReadySalon()], ...limits(full(VOUCHER_ORDER_SALON_DAILY_LIMIT)).slice(0, 3)];
    expect(await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "rate_limited" });
    h.state.results = [[saleReadySalon()], ...limits([], full(VOUCHER_ORDER_BUYER_DAILY_LIMIT))];
    expect(await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "rate_limited" });
    expect(ops().filter((o) => o === "insert")).toEqual([]);
  });

  it("sprzedaż online zamknięta (VOUCHER_ONLINE_SALE_OPEN) → online_sale_closed bez odczytu i zapisu", async () => {
    h.state.saleOpen = false;
    expect(await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "def-1" })).toEqual({ ok: false, error: "online_sale_closed" });
    expect(ops()).toEqual([]);
    // Personel salonu blokady sprzedaży online nie dotyczy.
    h.state.results = [[amountDef], [], [{ id: VOUCHER }], undefined];
    expect((await issueVoucher(SALON, { ...ORDER, definitionId: "def-1" })).ok).toBe(true);
  });

  it("limity liczą bony z 24 h bez względu na stan (anulowanie nie zwalnia limitu)", async () => {
    h.state.results = [[saleReadySalon()], ...limits(), []];
    await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "x" });
    const dialect = new PgDialect();
    const limitQueries = h.state.calls.filter((c) => c.op === "select").slice(1, 3);
    expect(limitQueries).toHaveLength(2);
    for (const q of limitQueries) {
      const text = dialect.sqlToQuery(q.where as SQL).sql;
      expect(text).toContain('"ordered_at"');
      expect(text).toContain("interval '24 hours'");
      expect(text).not.toContain('"status"');
      // Tylko zamówienia kupujących: sprzedaż w salonie (aktor personelu) limitu nie zajmuje.
      expect(text).toContain('"voucher_events"');
      expect(text).toContain("'issued'");
      expect(text).toContain("'buyer'");
    }
  });

  it("jedno zamówienie poniżej limitu → przechodzi dalej do definicji", async () => {
    h.state.results = [[saleReadySalon()], ...limits([{ id: "a" }], [{ id: "b" }, { id: "c" }]), []];
    expect(await issueVoucher(SALON, { ...BUYER_ORDER, definitionId: "x" })).toEqual({ ok: false, error: "definition_not_found" });
  });
});

describe("sellVoucherInSalon (atrapa transakcji)", () => {
  const markedAt = new Date("2027-01-10T10:00:00Z");
  const validUntil = new Date("2028-01-10T10:00:00Z");
  /** Salon z modułem i danymi sprzedawcy, ale bez numeru BLIK i klauzuli RODO (sprzedaż w salonie ich nie wymaga). */
  const counterSalon = (over: Record<string, unknown> = {}) =>
    saleReadySalon({ settingsJson: { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: "Anna Testowa Salon Testowy" }, ...over });
  /** Kolejka udanej sprzedaży: salon, definicja, usługi (stawki), INSERT bonu, zdarzenie, UPDATE wpłaty, zdarzenie. */
  const soldQueue = (salonRow: unknown = counterSalon()) => [
    [salonRow],
    [amountDef],
    [],
    [{ id: VOUCHER, orderedAt: markedAt }],
    undefined,
    [{ paymentMarkedAt: markedAt, validUntil }],
    undefined,
  ];
  const inserts = () => h.state.calls.filter((c) => c.op === "insert").map((c) => c.values as Record<string, unknown>);

  it("bez danych kupującego → bon opłacony i aktywny, „Sprzedaż w salonie” i e-mail salonu; dwa zdarzenia personelu", async () => {
    h.state.results = soldQueue();
    const r = await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" });
    expect(r).toMatchObject({
      ok: true,
      voucherId: VOUCHER,
      validUntil,
      paymentMarkedAt: markedAt,
      title: "Bon 200 zł",
      initialValueGr: 20000,
      vatKind: "multi_purpose",
      buyerEmail: "salon@example.invalid",
      buyerEmailIsSalon: true,
    });
    if (!r.ok || r.replayed) return;
    expect(h.readSalonWriteAccess).toHaveBeenCalledWith(SALON);
    expect(ops()).toEqual(["select", "select", "select", "insert", "insert", "update", "insert"]);
    const [voucherRow, issuedEvent, paidEvent] = inserts();
    expect(voucherRow).toMatchObject({
      salonId: SALON,
      definitionId: "def-1",
      buyerName: VOUCHER_IN_SALON_BUYER_NAME,
      buyerEmail: "salon@example.invalid",
      netValueGr: 16260,
      initialValueGr: 20000,
      balanceGr: 20000,
      validityMonths: 12,
      recipientName: null,
      dedication: null,
    });
    expect(issuedEvent).toMatchObject({ kind: "issued", newValue: "pending_payment", actorKind: "staff", actorUserId: "user-1" });
    expect(paidEvent).toMatchObject({
      kind: "payment_marked",
      previousValue: "pending_payment",
      newValue: validUntil.toISOString(),
      actorKind: "staff",
      actorUserId: "user-1",
    });
    // Kod z oznaczenia wpłaty: w bazie tylko jego skrót, jawnie wyłącznie w wyniku.
    const update = h.state.calls.find((c) => c.op === "update")!;
    expect(update.set).toMatchObject({ status: "active", paymentMarkedBy: "user-1", codeHash: hashVoucherCode(r.code) });
    expect(JSON.stringify(h.state.calls.map((c) => c.values ?? null))).not.toContain(r.code);
    expect(VOUCHER_IN_SALON_BUYER_NAME).toBe("Sprzedaż w salonie");
  });

  it("z danymi kupującego → imię i e-mail kupującego (bez spacji), obdarowany i dedykacja", async () => {
    h.state.results = soldQueue();
    const r = await sellVoucherInSalon(SALON, STAFF, {
      definitionId: "def-1",
      buyerName: "  Jan Nowak ",
      buyerEmail: " jan@example.invalid ",
      recipientName: "Ola",
      dedication: "Na urodziny",
    });
    expect(r).toMatchObject({ ok: true, buyerEmail: "jan@example.invalid", buyerEmailIsSalon: false });
    expect(inserts()[0]).toMatchObject({ buyerName: "Jan Nowak", buyerEmail: "jan@example.invalid", recipientName: "Ola", dedication: "Na urodziny" });
  });

  it("puste imię i e-mail (same spacje) → jak brak danych", async () => {
    h.state.results = soldQueue();
    const r = await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1", buyerName: "  ", buyerEmail: " " });
    expect(r).toMatchObject({ ok: true, buyerEmailIsSalon: true });
    expect(inserts()[0]).toMatchObject({ buyerName: VOUCHER_IN_SALON_BUYER_NAME, buyerEmail: "salon@example.invalid" });
  });

  it("bez numeru BLIK, klauzuli RODO i przy zamkniętej sprzedaży online → sprzedaje", async () => {
    h.state.saleOpen = false;
    h.state.results = soldQueue();
    expect((await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" })).ok).toBe(true);
  });

  it("salon demo → sprzedaje (prezentacja); e-maili z demo i tak nie wysyła sendEmail", async () => {
    h.state.results = soldQueue();
    expect(await sellVoucherInSalon(DEMO_SALON_ID, STAFF, { definitionId: "def-1" })).toMatchObject({ ok: true });
  });

  it("bon na usługę → aktywna usługa salonu sprawdzana w tej samej transakcji", async () => {
    h.isActiveSalonService.mockResolvedValue(true);
    h.state.results = [
      [counterSalon()],
      [{ ...amountDef, kind: "service", serviceId: "svc-1" }],
      [{ id: VOUCHER }],
      undefined,
      [{ paymentMarkedAt: markedAt, validUntil }],
      undefined,
    ];
    expect(await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" })).toMatchObject({ ok: true, vatKind: "single_purpose" });
    expect(h.isActiveSalonService).toHaveBeenCalledWith(h.tx, SALON, "svc-1");
  });

  it("salon tylko do odczytu albo błąd odczytu dostępu → read_only bez transakcji", async () => {
    for (const mode of ["read_only", "unavailable"]) {
      h.readSalonWriteAccess.mockResolvedValue({ mode });
      h.state.calls = [];
      expect(await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" }), mode).toEqual({ ok: false, error: "read_only" });
      expect(ops(), mode).toEqual([]);
    }
  });

  it("brak salonu / moduł wyłączony / braki danych sprzedawcy → odmowa bez zapisu", async () => {
    const cases: Array<[unknown[], string]> = [
      [[], "salon_not_found"],
      [[counterSalon({ settingsJson: { modules: { giftVouchers: false }, nip: "1234563218" } })], "module_disabled"],
      [[counterSalon({ settingsJson: null })], "module_disabled"],
      [[counterSalon({ address: null })], "seller_data_missing"],
      [[counterSalon({ name: " " })], "seller_data_missing"],
      [[counterSalon({ email: null })], "seller_data_missing"],
      [[counterSalon({ settingsJson: { modules: { giftVouchers: true }, nip: "1234567890", sellerLegalName: "Anna Testowa Salon Testowy" } })], "seller_data_missing"],
      // Bez pełnej nazwy firmy (decyzja CRCO): sprzedaż w salonie też stoi.
      [[counterSalon({ settingsJson: { modules: { giftVouchers: true }, nip: "1234563218" } })], "seller_data_missing"],
      [[counterSalon({ settingsJson: { modules: { giftVouchers: true }, nip: "1234563218", sellerLegalName: "12" } })], "seller_data_missing"],
    ];
    for (const [salonRow, error] of cases) {
      h.state.results = [salonRow];
      h.state.calls = [];
      expect(await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" }), error).toEqual({ ok: false, error });
      expect(ops(), error).toEqual(["select"]);
    }
  });

  it("brak definicji / definicja wyłączona / usługa niedostępna → odmowa bez zapisu", async () => {
    h.isActiveSalonService.mockResolvedValue(false);
    const cases: Array<[unknown[], string]> = [
      [[], "definition_not_found"],
      [[{ ...amountDef, isActive: false }], "definition_inactive"],
      [[{ ...amountDef, kind: "service", serviceId: "svc-b" }], "service_not_available"],
      [[{ ...amountDef, kind: "service", serviceId: null }], "service_not_available"],
    ];
    for (const [defRows, error] of cases) {
      h.state.results = [[counterSalon()], defRows];
      h.state.calls = [];
      expect(await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" }), error).toEqual({ ok: false, error });
      expect(ops().filter((o) => o !== "select"), error).toEqual([]);
    }
  });

  it("sprzedaż w salonie nie sprawdza limitów zamówień online (bez blokady doradczej i liczenia)", async () => {
    h.state.results = soldQueue();
    await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" });
    expect(ops()).not.toContain("execute");
  });

  it("oznaczenie wpłaty nowego bonu nie przechodzi → błąd (transakcja cofa też INSERT)", async () => {
    h.state.results = [[counterSalon()], [amountDef], [], [{ id: VOUCHER }], undefined, [], [{ status: "active" }]];
    await expect(sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" })).rejects.toThrow("Sprzedaż w salonie");
  });

  it("błąd bazy przy zapisie → leci dalej", async () => {
    const boom = new Error("db down");
    h.state.results = [[counterSalon()], [amountDef], [], boom];
    await expect(sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" })).rejects.toBe(boom);
  });

  it("e-mail salonu dłuższy niż kolumna (bez e-maila kupującego) → seller_data_missing bez zapisu", async () => {
    const longEmail = `${"a".repeat(250)}@example.invalid`;
    h.state.results = [[counterSalon({ email: longEmail })]];
    expect(await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1" })).toEqual({ ok: false, error: "seller_data_missing" });
    expect(ops().filter((o) => o !== "select")).toEqual([]);
  });

  describe("klucz idempotencji", () => {
    const KEY = "11111111-1111-4111-8111-111111111111";

    it("id bonu z (salon, konto, klucz): stałe, poprawny UUID, inne dla innego salonu, konta i klucza", () => {
      const id = inSalonSaleVoucherId(SALON, "user-1", KEY);
      expect(id).toBe(inSalonSaleVoucherId(SALON, "user-1", KEY));
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(inSalonSaleVoucherId(VOUCHER, "user-1", KEY)).not.toBe(id);
      expect(inSalonSaleVoucherId(SALON, "user-2", KEY)).not.toBe(id);
      expect(inSalonSaleVoucherId(SALON, "user-1", "22222222-2222-4222-8222-222222222222")).not.toBe(id);
    });

    it("pierwsze żądanie: blokada klucza, brak bonu → sprzedaż z id z klucza", async () => {
      const id = inSalonSaleVoucherId(SALON, "user-1", KEY);
      h.state.results = [undefined, undefined, [], ...soldQueue()];
      const r = await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1", requestKey: KEY });
      expect(r).toMatchObject({ ok: true, replayed: false });
      expect(ops().slice(0, 3)).toEqual(["execute", "execute", "select"]);
      expect(inserts()[0]).toMatchObject({ id });
    });

    it("powtórzone żądanie → ten sam bon (replayed), bez zapisu i bez kodu", async () => {
      const id = inSalonSaleVoucherId(SALON, "user-1", KEY);
      h.state.results = [undefined, undefined, [{ definitionId: "def-1", status: "active", validUntil, paymentMarkedAt: markedAt }]];
      const r = await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1", requestKey: KEY });
      expect(r).toEqual({ ok: true, replayed: true, voucherId: id, status: "active", validUntil, paymentMarkedAt: markedAt });
      expect(ops()).toEqual(["execute", "execute", "select"]);
    });

    it("ten sam klucz z innym bonem z oferty → request_key_reused bez zapisu", async () => {
      h.state.results = [undefined, undefined, [{ definitionId: "def-2", status: "active", validUntil, paymentMarkedAt: markedAt }]];
      expect(await sellVoucherInSalon(SALON, STAFF, { definitionId: "def-1", requestKey: KEY })).toEqual({ ok: false, error: "request_key_reused" });
      expect(ops().filter((o) => o === "insert" || o === "update")).toEqual([]);
    });
  });
});

describe("inSalonSaleEmailLimitReached (atrapa transakcji)", () => {
  it("limit wyczerpany przy 50 wysyłkach w 24 h; 49 → wolno", async () => {
    expect(VOUCHER_IN_SALON_EMAIL_DAILY_LIMIT).toBe(50);
    h.state.results = [Array.from({ length: 50 }, (_, i) => ({ id: `e${i}` }))];
    expect(await inSalonSaleEmailLimitReached(SALON)).toBe(true);
    h.state.results = [Array.from({ length: 49 }, (_, i) => ({ id: `e${i}` }))];
    expect(await inSalonSaleEmailLimitReached(SALON)).toBe(false);
  });

  it("liczy tylko code_sent bonów wydanych przez personel w salonie z sesji", async () => {
    h.state.results = [[]];
    await inSalonSaleEmailLimitReached(SALON);
    const where = new PgDialect().sqlToQuery(h.state.calls[0]!.where as SQL);
    expect(where.sql).toContain("issued_ev.actor_kind = 'staff'");
    expect(where.sql).toContain("interval '24 hours'");
    expect(where.params).toEqual(expect.arrayContaining([SALON, "code_sent"]));
  });
});

describe("readVoucherResendOrigin (atrapa transakcji)", () => {
  it("bon nieznany albo innego salonu → found false, bez odczytu salonu", async () => {
    h.state.results = [[]];
    expect(await readVoucherResendOrigin(SALON, VOUCHER)).toEqual({ found: false });
    expect(h.state.calls).toHaveLength(1);
    const where = new PgDialect().sqlToQuery(h.state.calls[0]!.where as SQL);
    expect(where.params).toEqual(expect.arrayContaining([VOUCHER, SALON]));
  });

  it("zamówienie online (bez zdarzenia issued personelu) → limit salonu nie dotyczy, bez odczytu salonu", async () => {
    h.state.results = [[{ buyerEmail: "salon@example.invalid", issuedByStaff: false }]];
    expect(await readVoucherResendOrigin(SALON, VOUCHER)).toEqual({ found: true, issuedByStaff: false, buyerEmailIsSalon: false });
    expect(h.state.calls).toHaveLength(1);
  });

  it("sprzedaż w salonie z adresem kupującego → buyerEmailIsSalon false", async () => {
    h.state.results = [[{ buyerEmail: "anna@example.invalid", issuedByStaff: true }], [{ email: "salon@example.invalid" }]];
    expect(await readVoucherResendOrigin(SALON, VOUCHER)).toEqual({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
  });

  it("sprzedaż w salonie z e-mailem salonu w bonie (wielkość liter, spacje) → buyerEmailIsSalon true", async () => {
    h.state.results = [[{ buyerEmail: "Salon@Example.invalid", issuedByStaff: true }], [{ email: " salon@example.invalid " }]];
    expect(await readVoucherResendOrigin(SALON, VOUCHER)).toEqual({ found: true, issuedByStaff: true, buyerEmailIsSalon: true });
  });

  it("salon bez e-maila → buyerEmailIsSalon false", async () => {
    h.state.results = [[{ buyerEmail: "anna@example.invalid", issuedByStaff: true }], [{ email: null }]];
    expect(await readVoucherResendOrigin(SALON, VOUCHER)).toEqual({ found: true, issuedByStaff: true, buyerEmailIsSalon: false });
  });
});

describe("markVoucherPayment (atrapa transakcji)", () => {
  const markedAt = new Date("2027-01-10T10:00:00Z");
  const validUntil = new Date("2028-01-10T10:00:00Z");

  it("oczekujący → oznaczenie, zdarzenie z nową ważnością i kontem personelu", async () => {
    h.state.results = [[{ paymentMarkedAt: markedAt, validUntil }], undefined];
    const r = await markVoucherPayment(SALON, VOUCHER, STAFF);
    expect(r).toMatchObject({ ok: true, paymentMarkedAt: markedAt, validUntil });
    if (!r.ok) return;
    // Nowy kod w tym samym UPDATE: w bazie tylko skrót, kod jawny wyłącznie w wyniku (do PDF).
    expect(r.code).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);
    expect(h.state.calls[0]!.set).toMatchObject({ status: "active", paymentMarkedBy: "user-1", codeHash: hashVoucherCode(r.code) });
    expect(JSON.stringify(h.state.calls.map((c) => c.values ?? null))).not.toContain(r.code);
    expect(eventValues()).toMatchObject({
      kind: "payment_marked",
      previousValue: "pending_payment",
      newValue: validUntil.toISOString(),
      actorKind: "staff",
      actorUserId: "user-1",
    });
  });

  it("kolizja nowego skrótu → kolejny kod; zwraca kod zapisanego skrótu", async () => {
    h.state.results = [new Error("q", { cause: conflict() }), [{ paymentMarkedAt: markedAt, validUntil }], undefined];
    const r = await markVoucherPayment(SALON, VOUCHER, STAFF);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const updates = h.state.calls.filter((c) => c.op === "update").map((c) => (c.set as { codeHash: string }).codeHash);
    expect(updates).toHaveLength(2);
    expect(updates[0]).not.toBe(updates[1]);
    expect(updates[1]).toBe(hashVoucherCode(r.code));
  });

  it("bez zmienionego wiersza: bon istnieje → invalid_state, nie istnieje → not_found; bez zdarzenia", async () => {
    h.state.results = [[], [{ status: "active", validUntil, vatKind: "multi_purpose" }]];
    expect(await markVoucherPayment(SALON, VOUCHER, STAFF)).toEqual({ ok: false, error: "invalid_state" });
    h.state.results = [[], []];
    expect(await markVoucherPayment(SALON, VOUCHER, STAFF)).toEqual({ ok: false, error: "not_found" });
    expect(ops().filter((o) => o === "insert")).toEqual([]);
  });
});

describe("extendVoucherValidity (atrapa transakcji)", () => {
  const until = new Date("2027-12-01T00:00:00Z");
  const later = new Date("2028-06-01T00:00:00Z");
  const nowRow = [{ nowMs: String(new Date("2027-06-01T00:00:00Z").getTime()) }];

  it("niepoprawna data → invalid_date bez transakcji", async () => {
    expect(await extendVoucherValidity(SALON, VOUCHER, new Date("x"), STAFF)).toEqual({ ok: false, error: "invalid_date" });
    expect(ops()).toEqual([]);
  });

  it("aktywny → przedłużenie i zdarzenie z poprzednią i nową datą", async () => {
    const untilText = "2027-12-01T00:00:00.000000Z";
    h.state.results = [
      [{ status: "active", validUntil: until, validUntilText: untilText, vatKind: "multi_purpose" }],
      nowRow,
      undefined,
      [{ validUntil: later, status: "active" }],
    ];
    expect(await extendVoucherValidity(SALON, VOUCHER, later, STAFF)).toEqual({ ok: true, previousValidUntil: until, validUntil: later, status: "active" });
    // Zdarzenie PRZED zmianą (MHV09), poprzednia data w postaci z bazy (mikrosekundy).
    expect(ops()).toEqual(["select", "execute", "insert", "update"]);
    expect(eventValues()).toMatchObject({ kind: "validity_extended", previousValue: untilText, newValue: later.toISOString() });
  });

  it("brak bonu → not_found; skrócenie → not_later; bez zmiany i zdarzenia", async () => {
    h.state.results = [[]];
    expect(await extendVoucherValidity(SALON, VOUCHER, later, STAFF)).toEqual({ ok: false, error: "not_found" });
    h.state.results = [[{ status: "active", validUntil: until, vatKind: "multi_purpose" }], nowRow];
    expect(await extendVoucherValidity(SALON, VOUCHER, new Date("2027-11-01"), STAFF)).toEqual({ ok: false, error: "not_later" });
    expect(ops().filter((o) => o === "update" || o === "insert")).toEqual([]);
  });
});

describe("correctVoucherVatKind (atrapa transakcji)", () => {
  it("zmiana rodzaju → zdarzenie PRZED zmianą bonu", async () => {
    h.state.results = [[{ status: "active", validUntil: null, vatKind: "multi_purpose" }], undefined, undefined];
    expect(await correctVoucherVatKind(SALON, VOUCHER, "single_purpose", STAFF)).toEqual({
      ok: true,
      previousVatKind: "multi_purpose",
      vatKind: "single_purpose",
    });
    expect(ops()).toEqual(["select", "insert", "update"]);
    expect(h.state.calls[1]!.values).toMatchObject({ kind: "vat_kind_corrected", previousValue: "multi_purpose", newValue: "single_purpose" });
    expect(h.state.calls[2]!.set).toEqual({ vatKind: "single_purpose" });
  });

  it("ten sam rodzaj → unchanged; brak bonu → not_found; bez zapisu", async () => {
    h.state.results = [[{ status: "active", validUntil: null, vatKind: "single_purpose" }]];
    expect(await correctVoucherVatKind(SALON, VOUCHER, "single_purpose", STAFF)).toEqual({ ok: false, error: "unchanged" });
    h.state.results = [[]];
    expect(await correctVoucherVatKind(SALON, VOUCHER, "multi_purpose", STAFF)).toEqual({ ok: false, error: "not_found" });
    expect(ops()).toEqual(["select", "select"]);
  });
});

describe("cancelVoucher (atrapa transakcji)", () => {
  it("oczekujący albo aktywny → zdarzenie ze starym stanem PRZED zmianą (MHV08)", async () => {
    for (const status of ["pending_payment", "active"] as const) {
      h.state.calls = [];
      h.state.results = [[{ status, validUntil: null, validUntilText: null, vatKind: "multi_purpose" }], undefined, undefined];
      expect(await cancelVoucher(SALON, VOUCHER, STAFF, status)).toEqual({ ok: true, previousStatus: status });
      expect(ops()).toEqual(["select", "insert", "update"]);
      expect(h.state.calls[1]!.values).toMatchObject({ kind: "cancelled", previousValue: status, newValue: "cancelled", actorKind: "staff" });
      expect(h.state.calls[2]!.set).toEqual({ status: "cancelled" });
    }
  });

  it("aktor systemowy (wygaśnięcie zamówienia) → zdarzenie bez konta", async () => {
    h.state.results = [[{ status: "pending_payment", validUntil: null, validUntilText: null, vatKind: "multi_purpose" }], undefined, undefined];
    expect(await cancelVoucher(SALON, VOUCHER, { kind: "system" }, "pending_payment")).toEqual({ ok: true, previousStatus: "pending_payment" });
    expect(h.state.calls[1]!.values).toMatchObject({ actorKind: "system", actorUserId: null });
  });

  it("wykorzystany / przeterminowany / anulowany → invalid_state; brak → not_found; bez zapisu", async () => {
    for (const status of ["used", "expired", "cancelled"]) {
      for (const expected of ["pending_payment", "active"] as const) {
        h.state.results = [[{ status, validUntil: null, validUntilText: null, vatKind: "multi_purpose" }]];
        expect(await cancelVoucher(SALON, VOUCHER, STAFF, expected), status).toEqual({ ok: false, error: "invalid_state" });
      }
    }
    h.state.results = [[]];
    expect(await cancelVoucher(SALON, VOUCHER, STAFF, "pending_payment")).toEqual({ ok: false, error: "not_found" });
    expect(ops().filter((o) => o !== "select")).toEqual([]);
  });

  it("błąd bazy przy zmianie (np. MHV08) → leci dalej", async () => {
    const boom = Object.assign(new Error("guard"), { code: "MHV08" });
    h.state.results = [[{ status: "active", validUntil: null, validUntilText: null, vatKind: "multi_purpose" }], undefined, boom];
    await expect(cancelVoucher(SALON, VOUCHER, STAFF, "active")).rejects.toBe(boom);
  });

  it("stan inny niż oczekiwany (wpłata oznaczona w międzyczasie) → invalid_state bez zdarzenia i zmiany", async () => {
    h.state.results = [[{ status: "active", validUntil: null, validUntilText: null, vatKind: "multi_purpose" }]];
    expect(await cancelVoucher(SALON, VOUCHER, { kind: "system" }, "pending_payment")).toEqual({ ok: false, error: "invalid_state" });
    h.state.results = [[{ status: "pending_payment", validUntil: null, validUntilText: null, vatKind: "multi_purpose" }]];
    expect(await cancelVoucher(SALON, VOUCHER, STAFF, "active")).toEqual({ ok: false, error: "invalid_state" });
    expect(ops()).toEqual(["select", "select"]);
  });
});

describe("reissueVoucherCode (atrapa transakcji)", () => {
  it("aktywny → zdarzenie code_reissued bez wartości PRZED nowym skrótem (MHV10, 0033); kod tylko w wyniku", async () => {
    h.state.results = [[{ status: "active", validUntil: new Date(), validUntilText: null, vatKind: "multi_purpose" }], undefined, [{ id: VOUCHER }]];
    const r = await reissueVoucherCode(SALON, VOUCHER, STAFF);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(ops()).toEqual(["select", "insert", "update"]);
    expect(h.state.calls[1]!.values).toMatchObject({ kind: "code_reissued", previousValue: null, newValue: null, actorKind: "staff" });
    expect(h.state.calls[2]!.set).toEqual({ codeHash: hashVoucherCode(r.code) });
    expect(JSON.stringify(h.state.calls[1]!.values)).not.toContain(r.code);
  });

  it("kolizja nowego skrótu → kolejny kod, jedno zdarzenie", async () => {
    const conflict = Object.assign(new Error("dup"), { code: "23505", constraint_name: "vouchers_code_hash_uq" });
    h.state.results = [[{ status: "active", validUntil: new Date(), validUntilText: null, vatKind: "multi_purpose" }], undefined, conflict, [{ id: VOUCHER }]];
    const r = await reissueVoucherCode(SALON, VOUCHER, STAFF);
    expect(r.ok).toBe(true);
    expect(ops()).toEqual(["select", "insert", "update", "update"]);
  });

  it("oczekujący / wykorzystany / przeterminowany / anulowany → invalid_state; brak → not_found; bez zapisu", async () => {
    for (const status of ["pending_payment", "used", "expired", "cancelled"]) {
      h.state.results = [[{ status, validUntil: null, validUntilText: null, vatKind: "multi_purpose" }]];
      expect(await reissueVoucherCode(SALON, VOUCHER, STAFF), status).toEqual({ ok: false, error: "invalid_state" });
    }
    h.state.results = [[]];
    expect(await reissueVoucherCode(SALON, VOUCHER, STAFF)).toEqual({ ok: false, error: "not_found" });
    expect(ops().filter((o) => o !== "select")).toEqual([]);
  });
});

describe("recordVoucherCodeSent i readVoucherForDelivery (atrapa transakcji)", () => {
  const SENT = "ABCD-EFGH-JKLM-NPQR";

  it("ślad wysyłki: bon aktywny z wysłanym kodem → zdarzenie code_sent bez wartości (bez kodu i skrótu)", async () => {
    h.state.results = [[{ status: "active", codeHash: hashVoucherCode(SENT) }], undefined];
    expect(await recordVoucherCodeSent(SALON, VOUCHER, STAFF, SENT)).toEqual({ recorded: true });
    expect(ops()).toEqual(["select", "insert"]);
    expect(eventValues()).toMatchObject({ kind: "code_sent", previousValue: null, newValue: null, salonId: SALON, voucherId: VOUCHER });
    expect(JSON.stringify(eventValues())).not.toContain(SENT);
    expect(JSON.stringify(eventValues())).not.toContain(hashVoucherCode(SENT));
  });

  it("ślad wysyłki: nowszy kod → code_superseded; bon nieaktywny → invalid_state; brak → not_found; bez zapisu", async () => {
    h.state.results = [[{ status: "active", codeHash: hashVoucherCode("ZZZZ-ZZZZ-ZZZZ-ZZZZ") }]];
    expect(await recordVoucherCodeSent(SALON, VOUCHER, STAFF, SENT)).toEqual({ recorded: false, reason: "code_superseded" });
    for (const status of ["cancelled", "used", "expired", "pending_payment"]) {
      h.state.results = [[{ status, codeHash: hashVoucherCode(SENT) }]];
      expect(await recordVoucherCodeSent(SALON, VOUCHER, STAFF, SENT), status).toEqual({ recorded: false, reason: "invalid_state" });
    }
    h.state.results = [[]];
    expect(await recordVoucherCodeSent(SALON, VOUCHER, STAFF, SENT)).toEqual({ recorded: false, reason: "not_found" });
    expect(ops().filter((o) => o !== "select")).toEqual([]);
  });

  const voucherRow = {
    title: "Bon 200 zł",
    kind: "amount",
    serviceName: null,
    initialValueGr: 20000,
    vatKind: "multi_purpose",
    status: "active",
    validUntil: new Date("2027-12-07T10:00:00Z"),
    buyerEmail: "kupujaca@example.invalid",
    recipientName: "Ola",
    dedication: "Wszystkiego dobrego",
  };
  const salonRow = {
    name: " Salon Test ",
    address: "ul. Testowa 1, 00-001 Warszawa",
    email: "salon@example.invalid",
    phone: null,
    settingsJson: { nip: "1234563218", sellerLegalName: "Anna Testowa Salon Test" },
  };

  it("bon aktywny i komplet danych sprzedawcy → dane do PDF", async () => {
    h.state.results = [[voucherRow], [salonRow]];
    expect(await readVoucherForDelivery(SALON, VOUCHER)).toEqual({
      ok: true,
      data: {
        title: "Bon 200 zł",
        kind: "amount",
        serviceName: null,
        initialValueGr: 20000,
        vatKind: "multi_purpose",
        validUntil: voucherRow.validUntil,
        buyerEmail: "kupujaca@example.invalid",
        recipientName: "Ola",
        dedication: "Wszystkiego dobrego",
        seller: {
          name: "Salon Test",
          legalName: "Anna Testowa Salon Test",
          address: salonRow.address,
          nip: "1234563218",
          email: salonRow.email,
          phone: null,
        },
      },
    });
  });

  it("brak bonu → not_found; bon nieaktywny → invalid_state; brak NIP → seller_data_missing", async () => {
    h.state.results = [[]];
    expect(await readVoucherForDelivery(SALON, VOUCHER)).toEqual({ ok: false, error: "not_found" });
    h.state.results = [[{ ...voucherRow, status: "pending_payment", validUntil: null }]];
    expect(await readVoucherForDelivery(SALON, VOUCHER)).toEqual({ ok: false, error: "invalid_state" });
    h.state.results = [[voucherRow], [{ ...salonRow, settingsJson: {} }]];
    expect(await readVoucherForDelivery(SALON, VOUCHER)).toEqual({ ok: false, error: "seller_data_missing" });
  });

  it("bez pełnej nazwy firmy → seller_data_missing (PDF bez firmy sprzedawcy nie wychodzi)", async () => {
    h.state.results = [[voucherRow], [{ ...salonRow, settingsJson: { nip: "1234563218" } }]];
    expect(await readVoucherForDelivery(SALON, VOUCHER)).toEqual({ ok: false, error: "seller_data_missing" });
  });
});

describe("expireVoucherOrder (atrapa transakcji)", () => {
  const orderedAt = new Date("2026-12-01T10:00:00Z");
  const pending = {
    status: "pending_payment",
    due: true,
    title: "Bon 200 zł",
    initialValueGr: 20000,
    vatKind: "multi_purpose",
    orderedAt,
    buyerEmail: "kupujaca@example.invalid",
  };

  it("zamówienie oczekujące starsze niż 72 h: zdarzenie cancelled od systemu przed zmianą stanu, dane do e-maila", async () => {
    h.state.results = [[pending], undefined, undefined, [{ name: " Salon Ala ", email: " salon@example.invalid ", phone: "", settingsJson: { sellerLegalName: " Anna Testowa Salon Ala " } }]];
    expect(await expireVoucherOrder(SALON, VOUCHER)).toEqual({
      ok: true,
      notice: {
        title: "Bon 200 zł",
        initialValueGr: 20000,
        vatKind: "multi_purpose",
        orderedAt,
        buyerEmail: "kupujaca@example.invalid",
        seller: { name: "Salon Ala", legalName: "Anna Testowa Salon Ala", email: "salon@example.invalid", phone: null },
      },
    });
    expect(ops()).toEqual(["select", "insert", "update", "select"]);
    expect(h.state.calls[1]!.values).toMatchObject({
      kind: "cancelled",
      previousValue: "pending_payment",
      newValue: "cancelled",
      actorKind: "system",
      actorUserId: null,
      salonId: SALON,
      voucherId: VOUCHER,
    });
    expect(h.state.calls[2]!.set).toEqual({ status: "cancelled" });
  });

  it("bez pełnej nazwy firmy w danych salonu → legalName null, wygaśnięcie i dane do e-maila bez blokady", async () => {
    h.state.results = [[pending], undefined, undefined, [{ name: "Salon Ala", email: null, phone: null, settingsJson: {} }]];
    const r = await expireVoucherOrder(SALON, VOUCHER);
    expect(r.ok && r.notice.seller).toEqual({ name: "Salon Ala", legalName: null, email: null, phone: null });
  });

  it("wpłata oznaczona albo bon anulowany w międzyczasie → invalid_state bez zapisu", async () => {
    for (const status of ["active", "cancelled", "used", "expired"]) {
      h.state.calls = [];
      h.state.results = [[{ ...pending, status }]];
      expect(await expireVoucherOrder(SALON, VOUCHER), status).toEqual({ ok: false, error: "invalid_state" });
      expect(ops(), status).toEqual(["select"]);
    }
  });

  it("zamówienie młodsze niż 72 h (zegar bazy) → invalid_state bez zapisu; brak bonu → not_found", async () => {
    h.state.results = [[{ ...pending, due: false }]];
    expect(await expireVoucherOrder(SALON, VOUCHER)).toEqual({ ok: false, error: "invalid_state" });
    h.state.results = [[]];
    expect(await expireVoucherOrder(SALON, VOUCHER)).toEqual({ ok: false, error: "not_found" });
    expect(ops()).toEqual(["select", "select"]);
  });

  it("błąd bazy przy zapisie → wyjątek (transakcja się cofa)", async () => {
    const boom = new Error("db");
    h.state.results = [[pending], boom];
    await expect(expireVoucherOrder(SALON, VOUCHER)).rejects.toBe(boom);
  });
});

describe("voucherSaleReadiness: lista kontrolna panelu zgodna z voucherSaleOffer", () => {
  /** Wiersz aktywnej definicji z zapytania oferty (bon na kwotę). */
  const offerRow = {
    id: "def-1",
    name: "Bon 200 zł",
    kind: "amount",
    serviceName: null,
    serviceActive: null,
    grossAmountGr: 20000,
    vatRate: "23",
    validityMonths: 12,
  };
  const ready = saleReadySalon();
  const settings = ready.settingsJson as Record<string, unknown>;
  const withSettings = (over: Record<string, unknown>) => saleReadySalon({ settingsJson: { ...settings, ...over } });
  const without = (key: string) => {
    const { [key]: _omit, ...rest } = settings;
    return saleReadySalon({ settingsJson: rest });
  };
  const staleBlik = withSettings({
    vouchers: { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2020-01-01" },
  });

  /** Kolejka atrapy dla obu funkcji: wiersz salonu, definicje, usługi (stawki dla bonu na kwotę). */
  const queue = (salon: unknown, defs: unknown[]) => {
    h.state.results = [[salon], defs, []];
    h.state.calls = [];
  };
  const both = async (salon: unknown, defs: unknown[]) => {
    queue(salon, defs);
    const readiness = await voucherSaleReadiness(SALON);
    queue(salon, defs);
    const offer = await voucherSaleOffer(SALON);
    return { readiness, offer };
  };

  it.each([
    ["komplet", ready, [offerRow], []],
    ["bez numeru BLIK", without("vouchers"), [offerRow], ["blik"]],
    ["numer potwierdzony w starej wersji treści (B6)", staleBlik, [offerRow], ["blik"]],
    ["bez klauzuli RODO", without("privacyNoticeUrl"), [offerRow], ["privacy_notice"]],
    ["klauzula nie https", withSettings({ privacyNoticeUrl: "http://example.invalid/rodo" }), [offerRow], ["privacy_notice"]],
    ["bez bonu w ofercie", ready, [], ["active_offer"]],
    [
      "bon na usługę z wyłączoną usługą",
      ready,
      [{ ...offerRow, kind: "service", serviceName: "Strzyżenie", serviceActive: false }],
      ["active_offer"],
    ],
    ["bez NIP", without("nip"), [offerRow], ["seller_data"]],
    ["bez pełnej nazwy firmy", without("sellerLegalName"), [offerRow], ["seller_data"]],
    ["wszystko brakuje", saleReadySalon({ address: null, settingsJson: { modules: { giftVouchers: true } } }), [], ["blik", "privacy_notice", "active_offer", "seller_data"]],
  ])("%s: braki i ten sam wynik co oferta publiczna", async (_name, salon, defs, missing) => {
    const { readiness, offer } = await both(salon, defs);
    expect(readiness).toMatchObject({ found: true, blockedBy: null, missing });
    // Zgodność: „Kup bon” (oferta z co najmniej jednym bonem) wtedy i tylko wtedy, gdy lista jest pusta.
    const buyable = offer.ok && offer.definitions.length > 0;
    expect(buyable).toBe(missing.length === 0);
  });

  it("braki danych sprzedawcy wypisane polami", async () => {
    queue(saleReadySalon({ address: " ", settingsJson: { ...settings, nip: undefined } }), [offerRow]);
    const readiness = await voucherSaleReadiness(SALON);
    expect(readiness).toMatchObject({ found: true, missing: ["seller_data"], sellerFields: ["address", "nip"] });
  });

  it("brak pełnej nazwy firmy wypisany polem legalName (baner panelu)", async () => {
    queue(without("sellerLegalName"), [offerRow]);
    const readiness = await voucherSaleReadiness(SALON);
    expect(readiness).toMatchObject({ found: true, missing: ["seller_data"], sellerFields: ["legalName"] });
  });

  it("salon, który już sprzedaje, bez pełnej nazwy firmy: zamówienie stoi (voucherSaleState)", async () => {
    h.state.results = [[without("sellerLegalName")]];
    expect(await voucherSaleState(h.tx as never, SALON)).toEqual({ ok: false, reason: "seller_data_missing" });
    h.state.results = [[withSettings({ sellerLegalName: "AB" })]];
    expect(await voucherSaleState(h.tx as never, SALON)).toEqual({ ok: false, reason: "seller_data_missing" });
    h.state.results = [[ready]];
    expect(await voucherSaleState(h.tx as never, SALON)).toMatchObject({ ok: true });
  });

  it("stara wersja potwierdzenia BLIK zatrzymuje też zamówienie (voucherSaleState)", async () => {
    h.state.results = [[staleBlik]];
    expect(await voucherSaleState(h.tx as never, SALON)).toEqual({ ok: false, reason: "payment_not_configured" });
    h.state.results = [[ready]];
    expect(await voucherSaleState(h.tx as never, SALON)).toMatchObject({ ok: true, blikPhone: "+48500600700" });
  });

  it("moduł wyłączony: blokada bez listy braków", async () => {
    queue(withSettings({ modules: { giftVouchers: false } }), [offerRow]);
    expect(await voucherSaleReadiness(SALON)).toEqual({ found: true, blockedBy: "module_disabled", missing: [], sellerFields: [] });
  });

  it("wyłącznik sprzedaży zamknięty: blokada, braki nadal liczone", async () => {
    h.state.saleOpen = false;
    queue(without("privacyNoticeUrl"), [offerRow]);
    expect(await voucherSaleReadiness(SALON)).toMatchObject({ found: true, blockedBy: "online_sale_closed", missing: ["privacy_notice"] });
  });

  it("salon demo: blokada demo_salon", async () => {
    h.state.results = [[ready], [offerRow], []];
    expect(await voucherSaleReadiness(DEMO_SALON_ID)).toMatchObject({ found: true, blockedBy: "demo_salon", missing: [] });
  });

  it("brak salonu: found false", async () => {
    h.state.results = [[]];
    expect(await voucherSaleReadiness(SALON)).toEqual({ found: false });
  });

  it("błąd bazy przechodzi dalej", async () => {
    h.state.results = [new Error("connection refused")];
    await expect(voucherSaleReadiness(SALON)).rejects.toThrow("connection refused");
  });
});

describe("bony z informacją hostowaną: tylko przy pełnym dostępie salonu (recenzja Ryana #789)", () => {
  const ORIGIN = "https://app.example.invalid";
  const HOSTED_URL = `${ORIGIN}/salons/${SALON}/klauzula`;
  const offerRow = {
    id: "def-1",
    name: "Bon 200 zł",
    kind: "amount",
    serviceName: null,
    serviceActive: null,
    grossAmountGr: 20000,
    vatRate: "23",
    validityMonths: 12,
  };
  /** Komplet do sprzedaży bez własnego adresu klauzuli, z akceptacją informacji hostowanej. */
  const hostedSalon = () => {
    const { privacyNoticeUrl: _own, ...rest } = saleReadySalon().settingsJson as Record<string, unknown>;
    return saleReadySalon({
      settingsJson: {
        ...rest,
        sellerLegalName: "Anna Kowalska Salon Testowy",
        hostedNotice: { templateId: CURRENT_SALON_NOTICE_TEMPLATE, acceptedAt: "2026-12-01T10:00:00.000Z", acceptedBy: "user-1" },
      },
    });
  };

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Wiersze subskrypcji salonu (zapytanie `selectSalonAccessRows` na `h.tx`). */
  const DAY = 24 * 60 * 60 * 1000;
  const subRow = (over: Record<string, unknown> = {}) => ({
    planSlug: "basic",
    planName: "Basic",
    status: "trialing",
    trialEndsAt: new Date(Date.now() + 7 * DAY),
    currentPeriodStart: null,
    currentPeriodEnd: null,
    createdAt: new Date(Date.now() - DAY),
    ...over,
  });
  const FULL = [subRow()];
  /** Tryb tylko do odczytu: okres próbny po terminie. */
  const READ_ONLY = [subRow({ trialEndsAt: new Date(Date.now() - DAY) })];

  it("pełny dostęp: zamówienie dostaje pełny adres hostowany", async () => {
    h.state.results = [[hostedSalon()], FULL];
    const state = await voucherSaleState(h.tx as never, SALON);
    expect(state).toMatchObject({ ok: true, seller: { privacyNoticeUrl: HOSTED_URL } });
  });

  it("dostęp czytany w transakcji wołającego: bez nowego połączenia (recenzja Leo #791)", async () => {
    const savepoint = vi.spyOn(h.tx, "transaction");
    try {
      h.state.results = [[hostedSalon()], FULL];
      expect(await voucherSaleState(h.tx as never, SALON)).toMatchObject({ ok: true });
      // Zapytanie o subskrypcję poszło przez h.tx (punkt zapisu tej samej transakcji).
      expect(ops()).toEqual(["select", "select"]);
      expect(savepoint).toHaveBeenCalledTimes(1);
      expect(h.forSalon).not.toHaveBeenCalled();
      expect(h.readSalonWriteAccess).not.toHaveBeenCalled();

      // Oferta i lista kontrolna: dokładnie jedna transakcja na wywołanie.
      h.state.calls = [];
      h.state.results = [[hostedSalon()], FULL, [offerRow], []];
      expect(await voucherSaleOffer(SALON)).toMatchObject({ ok: true });
      expect(h.forSalon).toHaveBeenCalledTimes(1);

      h.forSalon.mockClear();
      h.state.results = [[hostedSalon()], FULL, [offerRow], []];
      expect(await voucherSaleReadiness(SALON)).toMatchObject({ found: true, missing: [] });
      expect(h.forSalon).toHaveBeenCalledTimes(1);
      expect(h.readSalonWriteAccess).not.toHaveBeenCalled();
    } finally {
      savepoint.mockRestore();
    }
  });

  it.each([
    ["read_only", READ_ONLY],
    ["none (brak subskrypcji)", []],
    ["unavailable (błąd odczytu)", new Error("connection refused")],
  ])("tryb %s: seller_data_missing, bez adresu hostowanego", async (_mode, access) => {
    h.state.results = [[hostedSalon()], access];
    expect(await voucherSaleState(h.tx as never, SALON)).toEqual({ ok: false, reason: "seller_data_missing" });
  });

  it("błąd odczytu dostępu w ofercie: odmowa, a transakcja działa dalej (punkt zapisu)", async () => {
    h.state.results = [[hostedSalon()], new Error("connection refused"), [offerRow], []];
    expect(await voucherSaleOffer(SALON)).toEqual({ ok: false, reason: "seller_data_missing" });
    h.state.results = [[hostedSalon()], new Error("connection refused"), [offerRow], []];
    expect(await voucherSaleReadiness(SALON)).toMatchObject({ found: true, missing: ["privacy_notice"] });
  });

  it("tryb tylko do odczytu: oferta publiczna też odmawia", async () => {
    h.state.results = [[hostedSalon()], READ_ONLY, [offerRow], []];
    expect(await voucherSaleOffer(SALON)).toEqual({ ok: false, reason: "seller_data_missing" });
  });

  it("tryb tylko do odczytu z własnym adresem: adres własny bez sprawdzania dostępu", async () => {
    h.state.results = [[saleReadySalon()]];
    expect(await voucherSaleState(h.tx as never, SALON)).toMatchObject({
      ok: true,
      seller: { privacyNoticeUrl: "https://example.invalid/rodo" },
    });
    expect(ops()).toEqual(["select"]);
    expect(h.readSalonWriteAccess).not.toHaveBeenCalled();
  });

  it("panel salonu tylko do odczytu: klauzula na liście braków (nie „jest”)", async () => {
    h.state.results = [[hostedSalon()], READ_ONLY, [offerRow], []];
    expect(await voucherSaleReadiness(SALON)).toMatchObject({ found: true, blockedBy: null, missing: ["privacy_notice"] });
  });

  it("panel z pełnym dostępem: informacja hostowana spełnia warunek klauzuli", async () => {
    h.state.results = [[hostedSalon()], FULL, [offerRow], []];
    expect(await voucherSaleReadiness(SALON)).toMatchObject({ found: true, blockedBy: null, missing: [] });
  });
});
