/**
 * Funkcje serwera bonów (`src/lib/server/vouchers.ts`) bez bazy: rozpoznanie kolizji skrótu,
 * ponowienie z nowym kodem, kolumny aktora, reguła przedłużenia i przebiegi funkcji na atrapie
 * transakcji (kolejność zapytań, zdarzenie w tej samej transakcji, odmowy biznesowe).
 * Prawdziwą bazę, wyzwalacze i RLS sprawdza `__tests__/pg/vouchers-guarantees.pg.test.ts` (CI).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Atrapa transakcji Drizzle: każde wywołanie najwyższego poziomu (select, insert, update, execute)
 * zwraca łańcuch, który po `await` oddaje kolejny wynik z kolejki. Zapisuje nazwy wywołań
 * i argumenty `values`/`set`.
 */
const h = vi.hoisted(() => {
  const state = { results: [] as unknown[], calls: [] as Array<{ op: string; values?: unknown; set?: unknown }> };
  function chain(op: string) {
    const call: { op: string; values?: unknown; set?: unknown } = { op };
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
  return { state, tx, isActiveSalonService: vi.fn() };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (tx: unknown) => Promise<unknown>) => fn(h.tx) }),
}));
vi.mock("@/lib/server/voucher-definitions", () => ({ isActiveSalonService: h.isActiveSalonService }));

import {
  correctVoucherVatKind,
  eventActorColumns,
  extendValidityRefusal,
  extendVoucherValidity,
  insertWithFreshVoucherCode,
  isVoucherCodeHashConflict,
  issueVoucher,
  markVoucherPayment,
  VOUCHER_CODE_MAX_ATTEMPTS,
} from "@/lib/server/vouchers";

const SALON = "00000000-0000-4000-8000-00000000000a";
const VOUCHER = "00000000-0000-4000-8000-0000000000b1";
const STAFF = { kind: "staff", userId: "user-1" } as const;
const conflict = () => Object.assign(new Error("duplicate"), { code: "23505", constraint_name: "vouchers_code_hash_uq" });

const amountDef = {
  id: "def-1",
  kind: "amount",
  serviceId: null,
  name: "Bon 200 zł",
  netAmountGr: 16260,
  vatRate: "23",
  validityMonths: 12,
  isActive: true,
};
const ORDER = { buyerName: "Anna", buyerEmail: "anna@example.invalid", actor: { kind: "buyer" } as const };

const ops = () => h.state.calls.map((c) => c.op);
const eventValues = () => h.state.calls.filter((c) => c.op === "insert").map((c) => c.values).at(-1) as Record<string, unknown>;

beforeEach(() => {
  h.state.results = [];
  h.state.calls = [];
  h.isActiveSalonService.mockReset();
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
      actorKind: "buyer",
      actorUserId: null,
    });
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

describe("markVoucherPayment (atrapa transakcji)", () => {
  const markedAt = new Date("2027-01-10T10:00:00Z");
  const validUntil = new Date("2028-01-10T10:00:00Z");

  it("oczekujący → oznaczenie, zdarzenie z nową ważnością i kontem personelu", async () => {
    h.state.results = [[{ paymentMarkedAt: markedAt, validUntil }], undefined];
    expect(await markVoucherPayment(SALON, VOUCHER, STAFF)).toEqual({ ok: true, paymentMarkedAt: markedAt, validUntil });
    expect(h.state.calls[0]!.set).toMatchObject({ status: "active", paymentMarkedBy: "user-1" });
    expect(eventValues()).toMatchObject({
      kind: "payment_marked",
      previousValue: "pending_payment",
      newValue: validUntil.toISOString(),
      actorKind: "staff",
      actorUserId: "user-1",
    });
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
    h.state.results = [[{ status: "active", validUntil: until, vatKind: "multi_purpose" }], nowRow, [{ validUntil: later, status: "active" }], undefined];
    expect(await extendVoucherValidity(SALON, VOUCHER, later, STAFF)).toEqual({ ok: true, previousValidUntil: until, validUntil: later, status: "active" });
    expect(eventValues()).toMatchObject({ kind: "validity_extended", previousValue: until.toISOString(), newValue: later.toISOString() });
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
