/**
 * Atrapa `db` dla potwierdzenia subskrypcji (T3): confirm i webhook idą przez
 * prawdziwe `confirmSubscriptionCheckout()`, mockowana jest tylko baza.
 *
 * - `selects`: wyniki kolejnych SELECT-ów (w kolejności wywołań),
 * - `committed`: zapisy z transakcji, które się powiodły (wycofana
 *   transakcja nie zostawia nic — jak w Postgresie),
 * - `paymentInsertResult`: wynik `insert(subscription_payments)…returning()`;
 *   `[]` = konflikt na unikalnym indeksie (ktoś potwierdził pierwszy),
 * - `failNextSubscriptionWrite`: wyjątek z kodem Postgresa przy zapisie
 *   `salon_subscriptions` (np. 23505 z częściowego indeksu unikalnego),
 * - `log`: kolejność operacji (`lock_timeout`, `lock:stripe_sub:<id>`,
 *   `lock:salon:<salonId>`, `lock:employee_slots:<salonId>`, `select`, `insert:<tabela>`,
 *   `update:<tabela>`, `for:<siła blokady>` przed `select` z `.for(…)`,
 *   `commit`, `rollback`) — dowód, że odczyt stanu jest
 *   pod blokadą salonu,
 * - `partialUniqueActiveTrialing`: emulacja częściowego indeksu unikalnego
 *   z T3(b) (`salon_id` WHERE status IN ('trialing','active')) — wiersze
 *   „zatwierdzone przez inną transakcję”, niewidoczne dla SELECT-a; INSERT
 *   active/trialing przy istniejącym active/trialing tego salonu → 23505.
 * - `wheres`: warunki `.where(...)` kolejnych SELECT-ów i zapisów (`op`:
 *   `select` / `insert` / `update`), do sprawdzenia filtrów przez `PgDialect`.
 * - `state.emulatePaymentsUnique` + `payments`: opcjonalna emulacja indeksu
 *   unikalnego `subscription_payments.stripe_payment_intent_id` (wiersze po
 *   commicie, klucz = identyfikator płatności). Konflikt: `ON CONFLICT DO NOTHING`
 *   → brak zapisu, `returning` = `[]`; `ON CONFLICT DO UPDATE` → `set` tylko
 *   gdy `setWhere` (prawdziwy SQL drizzle, `sqlMatches`) pasuje do istniejącego
 *   wiersza; insert bez klauzuli konfliktu → 23505. Domyślnie wyłączona.
 *
 * Użycie (fabryki vi.mock nie widzą zwykłych importów):
 *   const f = await vi.hoisted(async () =>
 *     (await import("./subscription-db-fake")).createSubscriptionDbFake());
 *   vi.mock("@/lib/db", () => ({ db: f.db }));
 */
import { salonSubscriptions, subscriptionPayments } from "@/lib/schema";
import { SUBSCRIPTION_LOCK_NAMESPACE } from "@/lib/subscription-lock-namespace";
import { sqlMatches } from "./sql-predicate";

/**
 * `EMPLOYEE_SLOT_LOCK_NAMESPACE` z `@/lib/server/plan-gate` jako liczba: import
 * modułu bramki ciągnąłby tu bazę i sesję, zanim plik testu zarejestruje atrapy.
 * Zgodność wartości sprawdza `__tests__/lib/plan-gate.test.ts`.
 */
export const EMPLOYEE_SLOT_LOCK_NAMESPACE_IN_FAKE = 730_401;

export interface FakeWrite {
  op: "insert" | "update";
  table: "salon_subscriptions" | "subscription_payments" | "other";
  values: Record<string, unknown>;
}

export function createSubscriptionDbFake() {
  const selects: unknown[][] = [];
  const committed: FakeWrite[] = [];
  const log: string[] = [];
  const partialUniqueActiveTrialing: Array<{ salonId: string; status: string }> = [];
  const wheres: Array<{ op: "select" | FakeWrite["op"]; table: FakeWrite["table"] | null; cond: unknown }> = [];
  const state = {
    transactions: 0,
    rolledBack: 0,
    paymentInsertResult: null as unknown[] | null,
    failNextSubscriptionWrite: null as { code: string } | null,
    /** Wyjątek przy następnej blokadzie (np. 40P01 zakleszczenie, 55P03 lock_timeout). */
    failNextLock: null as { code: string } | null,
    /** Emulacja indeksu unikalnego na stripe_payment_intent_id (patrz `payments`). */
    emulatePaymentsUnique: false,
  };
  /** Zatwierdzone wiersze subscription_payments (nazwy kolumn z bazy), klucz = stripe_payment_intent_id. */
  const payments = new Map<string, Record<string, unknown>>();
  const PAYMENT_COLUMNS: Record<string, string> = {
    subscriptionId: "subscription_id",
    salonId: "salon_id",
    amount: "amount",
    currency: "currency",
    stripePaymentIntentId: "stripe_payment_intent_id",
    status: "status",
    paidAt: "paid_at",
  };
  const toPaymentRow = (v: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(v).map(([k, val]) => [PAYMENT_COLUMNS[k] ?? k, val]));
  function applyPayment(w: FakeWrite) {
    if (!state.emulatePaymentsUnique || w.table !== "subscription_payments") return;
    const key = w.values.stripePaymentIntentId;
    if (typeof key !== "string") return;
    payments.set(key, { ...(payments.get(key) ?? {}), ...toPaymentRow(w.values) });
  }

  function tableName(t: unknown): FakeWrite["table"] {
    if (t === salonSubscriptions) return "salon_subscriptions";
    if (t === subscriptionPayments) return "subscription_payments";
    return "other";
  }

  function selectChain() {
    const chain: Record<string, unknown> = {};
    let table: FakeWrite["table"] | null = null;
    for (const m of ["innerJoin", "leftJoin", "orderBy", "limit"]) {
      chain[m] = () => chain;
    }
    // `.for("update")` — blokada wiersza; zapisywana w logu, żeby test widział FOR UPDATE.
    chain.for = (strength: unknown) => {
      log.push(`for:${String(strength)}`);
      return chain;
    };
    chain.from = (t: unknown) => {
      table = tableName(t);
      return chain;
    };
    chain.where = (cond: unknown) => {
      wheres.push({ op: "select", table, cond });
      return chain;
    };
    chain.then = (resolve: (r: unknown[]) => unknown, reject?: (e: unknown) => unknown) => {
      log.push("select");
      return Promise.resolve(selects.shift() ?? []).then(resolve, reject);
    };
    return chain;
  }

  function writeChain(op: FakeWrite["op"], table: unknown, sink: FakeWrite[]) {
    const write: FakeWrite = { op, table: tableName(table), values: {} };
    const chain: Record<string, unknown> = {};
    let conflict:
      | { kind: "nothing" }
      | { kind: "update"; set: Record<string, unknown>; setWhere?: Parameters<typeof sqlMatches>[0] | undefined }
      | null = null;
    // Wynik `returning` z emulacji indeksu unikalnego (null = emulacja nie dotyczy zapisu).
    let emulated: unknown[] | null = null;
    const record = () => {
      log.push(`${op}:${write.table}`);
      if (state.emulatePaymentsUnique && op === "insert" && write.table === "subscription_payments") {
        const key = write.values.stripePaymentIntentId;
        const existing = typeof key === "string" ? payments.get(key) : undefined;
        if (!existing) {
          emulated = [{ id: "payment-new", ...write.values }];
          sink.push(write);
          if (sink === committed) applyPayment(write);
          return;
        }
        if (!conflict) {
          throw Object.assign(new Error("duplicate key (subscription_payments_stripe_pi)"), { code: "23505" });
        }
        if (conflict.kind === "nothing" || (conflict.setWhere && !sqlMatches(conflict.setWhere, existing))) {
          emulated = [];
          return;
        }
        const upd: FakeWrite = {
          op: "update",
          table: "subscription_payments",
          values: { ...conflict.set, stripePaymentIntentId: key },
        };
        emulated = [{ ...existing, ...toPaymentRow(upd.values) }];
        sink.push(upd);
        if (sink === committed) applyPayment(upd);
        return;
      }
      const status = write.values.status;
      if (
        op === "insert" &&
        write.table === "salon_subscriptions" &&
        (status === "active" || status === "trialing") &&
        partialUniqueActiveTrialing.some(
          (r) =>
            r.salonId === write.values.salonId && (r.status === "active" || r.status === "trialing")
        )
      ) {
        throw Object.assign(new Error("duplicate key (salon_subscriptions partial unique)"), {
          code: "23505",
        });
      }
      if (write.table === "salon_subscriptions" && state.failNextSubscriptionWrite) {
        const err = Object.assign(new Error("duplicate key"), state.failNextSubscriptionWrite);
        state.failNextSubscriptionWrite = null;
        throw err;
      }
      sink.push(write);
    };
    chain.values = (v: Record<string, unknown>) => {
      write.values = v;
      return chain;
    };
    chain.set = (v: Record<string, unknown>) => {
      write.values = v;
      return chain;
    };
    chain.where = (cond: unknown) => {
      wheres.push({ op, table: write.table, cond });
      return chain;
    };
    chain.onConflictDoNothing = () => {
      conflict = { kind: "nothing" };
      return chain;
    };
    chain.onConflictDoUpdate = (cfg: { set: Record<string, unknown>; setWhere?: Parameters<typeof sqlMatches>[0] }) => {
      conflict = { kind: "update", set: cfg.set, setWhere: cfg.setWhere };
      return chain;
    };
    chain.returning = async () => {
      record();
      if (write.table === "subscription_payments" && state.paymentInsertResult) {
        return state.paymentInsertResult;
      }
      if (emulated) return emulated;
      return [{ id: write.op === "insert" ? "sub-new" : "sub-updated", ...write.values }];
    };
    chain.then = (resolve: (r: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      try {
        record();
      } catch (e) {
        return Promise.reject(e).then(resolve, reject);
      }
      return Promise.resolve(undefined).then(resolve, reject);
    };
    return chain;
  }

  const db = {
    select: () => selectChain(),
    insert: (t: unknown) => writeChain("insert", t, committed),
    update: (t: unknown) => writeChain("update", t, committed),
    transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      state.transactions++;
      const pending: FakeWrite[] = [];
      const tx = {
        select: () => selectChain(),
        insert: (t: unknown) => writeChain("insert", t, pending),
        update: (t: unknown) => writeChain("update", t, pending),
        execute: async (q: { queryChunks?: unknown[] }) => {
          const chunks = q.queryChunks ?? [];
          const text = JSON.stringify(chunks);
          if (text.includes("lock_timeout")) {
            log.push("lock_timeout");
            return [];
          }
          if (!text.includes("pg_advisory_xact_lock")) {
            log.push("execute");
            return [];
          }
          const ns = text.includes(String(SUBSCRIPTION_LOCK_NAMESPACE.stripeSub))
            ? "stripe_sub"
            : text.includes(String(SUBSCRIPTION_LOCK_NAMESPACE.salon))
              ? "salon"
              : text.includes(String(EMPLOYEE_SLOT_LOCK_NAMESPACE_IN_FAKE))
                ? "employee_slots"
                : "?";
          const key = chunks.find((c) => typeof c === "string");
          log.push(`lock:${ns}:${String(key)}`);
          if (state.failNextLock) {
            const err = Object.assign(new Error("lock failure"), state.failNextLock);
            state.failNextLock = null;
            throw err;
          }
          return [];
        },
      };
      try {
        const result = await fn(tx);
        committed.push(...pending);
        pending.forEach(applyPayment);
        log.push("commit");
        return result;
      } catch (e) {
        state.rolledBack++;
        log.push("rollback");
        throw e;
      }
    },
  };

  function reset() {
    selects.length = 0;
    committed.length = 0;
    log.length = 0;
    partialUniqueActiveTrialing.length = 0;
    wheres.length = 0;
    state.transactions = 0;
    state.rolledBack = 0;
    state.paymentInsertResult = null;
    state.failNextSubscriptionWrite = null;
    state.failNextLock = null;
    state.emulatePaymentsUnique = false;
    payments.clear();
  }

  return { db, selects, committed, log, partialUniqueActiveTrialing, wheres, state, payments, reset };
}
