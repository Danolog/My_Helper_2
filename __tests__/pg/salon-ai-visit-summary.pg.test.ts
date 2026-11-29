/**
 * `GET/PUT /api/salon/ai-visit-summary` na PRAWDZIWYM Postgresie — salony A i B.
 *
 * Trasa: salon z sesji (prawdziwe `requireSalonStaff`, kontekst przez pulę
 * systemową), zapis przez `forSalon(salon z sesji)` — rola bez BYPASSRLS
 * + `app.current_salon_id`. Zapis to jeden UPDATE z `jsonb_set` na kluczu
 * `aiVisitSummary`; historia dopisywana w tym samym UPDATE.
 *
 * Dowody:
 * 1. 55 zmian: w historii dokładnie 50 ostatnich wpisów, od najstarszego do
 *    najnowszego; stan bieżący = ostatnia zmiana; inne klucze settingsJson
 *    (`deposits`, `modules`) bez zmian; salon B bez zmian.
 * 2. Obcy kształt zapisu (`aiVisitSummary` jako napis, `history` jako obiekt)
 *    → historia startuje od pustej tablicy.
 * 3. Rywalizacja: druga transakcja trzyma `FOR UPDATE` na wierszu salonu,
 *    zapis trasy czeka (sprawdzone w `pg_blocking_pids`), a po zatwierdzeniu
 *    zmiany konkurencyjnej oba wpisy są w historii (brak utraconego zapisu).
 * 4. GET po zapisie: stan z bazy.
 *
 * Mocki: sesja (`auth.api.getSession`), nagłówki, logger. Baza, RLS i kontekst
 * salonu — prawdziwe.
 * Dane: użytkownicy `it-t3-aivs-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=postgresql://…@localhost:5432/<baza> pnpm test:pg -- __tests__/pg/salon-ai-visit-summary.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate` (RLS i rola `myhelper_app`).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "@/app/api/salon/ai-visit-summary/route";
import {
  AI_VISIT_SUMMARY_HISTORY_LIMIT,
  AI_VISIT_SUMMARY_NOTICE_VERSION,
} from "@/lib/ai/visit-summary-option";
import { salons, user } from "@/lib/schema";
import type { Sql } from "postgres";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({ userId: "" }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
// Pula systemowa jawnie na tę samą bazę (wygrywa z bezpiecznikiem z __tests__/setup.ts).
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: async () => ({ user: { id: ctl.userId }, session: { userId: ctl.userId } }) } },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-t3-aivs-a-${RUN}`;
const OWNER_B = `it-t3-aivs-b-${RUN}`;
const ids = { salonA: "", salonB: "" };

/** Inne klucze ustawień salonu, które zapis opcji ma zostawić. */
const OTHER_SETTINGS = {
  deposits: { blikPhone: null, blikConsentAt: null },
  modules: { products: true },
};

type Change = { enabled: boolean; noticeVersion: string; changedAt: string; changedBy: string };
type Stored = Change & { history: Change[] };

function put(body: unknown) {
  return PUT(
    new Request("http://localhost/api/salon/ai-visit-summary", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

const enable = () => put({ enabled: true, noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION });
const disable = () => put({ enabled: false });

async function settingsOf(salonId: string): Promise<Record<string, unknown>> {
  const [row] = await h!.db
    .select({ settingsJson: salons.settingsJson })
    .from(salons)
    .where(eq(salons.id, salonId));
  return (row?.settingsJson ?? {}) as Record<string, unknown>;
}

async function resetSettings(salonId: string, settings: Record<string, unknown>) {
  await h!.db.update(salons).set({ settingsJson: settings }).where(eq(salons.id, salonId));
}

/**
 * Transakcja testu trzymająca `FOR UPDATE` na wierszu salonu (pula observer,
 * wzór z `deposit-confirmation.pg.test.ts`). `release(beforeCommit?)` —
 * opcjonalny zapis w TEJ transakcji przed COMMIT. `waiters(n)` czeka, aż n
 * połączeń stoi w łańcuchu blokad zaczynającym się od tej transakcji.
 */
type BeforeCommit = (sql: Sql) => Promise<unknown>;
async function holdSalonRow(salonId: string) {
  let release!: (beforeCommit?: BeforeCommit) => void;
  const releaseP = new Promise<BeforeCommit | undefined>((r) => (release = r));
  let pid!: number;
  let held!: () => void;
  const heldP = new Promise<void>((r) => (held = r));
  const done = h!.observer.begin(async (txSql) => {
    // TransactionSql w typach postgres.js gubi sygnaturę wywołania (Omit) — w runtime jest wywoływalna.
    const sql = txSql as unknown as Sql;
    const [me] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
    pid = me!.pid;
    await sql`select id from salons where id = ${salonId} for update`;
    held();
    const beforeCommit = await releaseP;
    if (beforeCommit) await beforeCommit(sql);
  });
  await heldP;
  async function waiters(n: number, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const [r] = await h!.observer<{ n: number }[]>`
        with recursive chain(pid) as (
          select a.pid from pg_stat_activity a where ${pid} = any(pg_blocking_pids(a.pid))
          union
          select a.pid from pg_stat_activity a join chain c on c.pid = any(pg_blocking_pids(a.pid))
        )
        select count(*)::int as n from chain`;
      if ((r?.n ?? 0) >= n) return true;
      await new Promise((res) => setTimeout(res, 10));
    }
    return false;
  }
  return { release, done, waiters };
}

const suite = h ? describe : describe.skip;

suite("opcja podsumowania wizyty: zapis atomowy z historią — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT T3 aivs A", email: `${OWNER_A}@example.invalid` },
      { id: OWNER_B, name: "IT T3 aivs B", email: `${OWNER_B}@example.invalid` },
    ]);
    const [a] = await db.insert(salons).values({ name: `IT T3 aivs A ${RUN}`, ownerId: OWNER_A }).returning();
    const [b] = await db.insert(salons).values({ name: `IT T3 aivs B ${RUN}`, ownerId: OWNER_B }).returning();
    ids.salonA = a!.id;
    ids.salonB = b!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      for (const id of [ids.salonA, ids.salonB]) if (id) await h.db.delete(salons).where(eq(salons.id, id));
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  beforeEach(async () => {
    ctl.userId = OWNER_A;
    await resetSettings(ids.salonA, OTHER_SETTINGS);
    await resetSettings(ids.salonB, OTHER_SETTINGS);
  });

  it("55 zmian → 50 ostatnich wpisów w kolejności, stan = ostatnia zmiana, inne klucze i salon B bez zmian", async () => {
    const total = AI_VISIT_SUMMARY_HISTORY_LIMIT + 5;
    for (let i = 0; i < total; i++) {
      const res = i % 2 === 0 ? await enable() : await disable();
      expect(res.status).toBe(200);
    }

    const settings = await settingsOf(ids.salonA);
    const option = settings.aiVisitSummary as Stored;

    expect(option.history).toHaveLength(AI_VISIT_SUMMARY_HISTORY_LIMIT);
    // Ostatnia zmiana (i = 54, parzyste) to włączenie; wpis 6. z kolei (i = 5) jest najstarszy w historii.
    expect(option.enabled).toBe(true);
    expect(option.history.at(-1)).toEqual({
      enabled: option.enabled,
      noticeVersion: option.noticeVersion,
      changedAt: option.changedAt,
      changedBy: option.changedBy,
    });
    expect(option.history[0]!.enabled).toBe(false);
    expect(option.history.map((e) => e.enabled)).toEqual(
      Array.from({ length: AI_VISIT_SUMMARY_HISTORY_LIMIT }, (_, k) => (k + 5) % 2 === 0)
    );
    const times = option.history.map((e) => Date.parse(e.changedAt));
    expect([...times].sort((x, y) => x - y)).toEqual(times);
    expect(new Set(option.history.map((e) => e.changedBy))).toEqual(new Set([OWNER_A]));
    expect(new Set(option.history.map((e) => e.noticeVersion))).toEqual(
      new Set([AI_VISIT_SUMMARY_NOTICE_VERSION])
    );

    expect(settings.deposits).toEqual(OTHER_SETTINGS.deposits);
    expect(settings.modules).toEqual(OTHER_SETTINGS.modules);
    expect(Object.keys(settings).sort()).toEqual(["aiVisitSummary", "deposits", "modules"]);
    expect(await settingsOf(ids.salonB)).toEqual(OTHER_SETTINGS);
  });

  it.each([
    ["opcja jako napis", { ...OTHER_SETTINGS, aiVisitSummary: "true" }],
    ["historia jako obiekt", { ...OTHER_SETTINGS, aiVisitSummary: { enabled: true, history: { a: 1 } } }],
    ["brak settingsJson", null],
  ])("obcy kształt zapisu (%s) → historia od pustej tablicy", async (_label, initial) => {
    await h!.db.update(salons).set({ settingsJson: initial }).where(eq(salons.id, ids.salonA));

    expect((await enable()).status).toBe(200);

    const option = (await settingsOf(ids.salonA)).aiVisitSummary as Stored;
    expect(option.enabled).toBe(true);
    expect(option.history).toHaveLength(1);
    expect(option.history[0]!.changedBy).toBe(OWNER_A);
  });

  it("rywalizacja: zapis czeka na blokadę wiersza salonu i po jej zwolnieniu dopisuje się za zmianą, która ją trzymała", async () => {
    const competing: Change = {
      enabled: true,
      noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
      changedAt: "2026-11-29T17:00:00.000Z",
      changedBy: "it-t3-aivs-lock-holder",
    };
    const lock = await holdSalonRow(ids.salonA);
    let pending: Promise<Response> | undefined;
    try {
      pending = disable();
      // UPDATE trasy stoi na blokadzie wiersza — inaczej test niczego nie dowodzi.
      expect(await lock.waiters(1), "zapis trasy nie czekał na blokadę wiersza salonu").toBe(true);
    } finally {
      // Zmiana konkurencyjna zatwierdzona dopiero, gdy trasa już czeka; zwolnienie
      // także przy czerwonej asercji, żeby nie zostawić wiszącej transakcji.
      lock.release(async (sql) => {
        await sql`update salons set settings_json = ${sql.json({
          ...OTHER_SETTINGS,
          aiVisitSummary: { ...competing, history: [competing] },
        })} where id = ${ids.salonA}`;
      });
      await lock.done;
    }
    const res = await pending!;
    expect(res.status).toBe(200);

    // Postgres liczy wyrażenie UPDATE na wersji wiersza po COMMIT blokującej
    // transakcji: zapis odczytany przed blokadą zgubiłby wpis konkurencyjny.
    const settings = await settingsOf(ids.salonA);
    const option = settings.aiVisitSummary as Stored;
    expect(option.history).toHaveLength(2);
    expect(option.history[0]).toEqual(competing);
    expect(option.history[1]).toMatchObject({ enabled: false, changedBy: OWNER_A });
    expect(option.enabled).toBe(false);
    expect(settings.deposits).toEqual(OTHER_SETTINGS.deposits);
    expect(settings.modules).toEqual(OTHER_SETTINGS.modules);
  });

  it("GET po zapisie zwraca stan z bazy", async () => {
    expect((await enable()).status).toBe(200);
    const enabled = await (await GET()).json();
    expect(enabled.data).toMatchObject({ enabled: true, current: true });

    expect((await disable()).status).toBe(200);
    const disabled = await (await GET()).json();
    expect(disabled.data).toMatchObject({ enabled: false, current: true });
  });
});
