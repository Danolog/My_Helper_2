/**
 * POST /api/legal/dpa-acceptance na PRAWDZIWYM Postgresie — salony A i B (#840/#841).
 *
 * Trasa: salon z sesji (prawdziwe requireSalonStaff, kontekst przez pulę systemową),
 * zapis przez forSalon(salon z sesji) — rola bez BYPASSRLS + app.current_salon_id.
 * Bez migracji: para document `dpa` / source `settings` mieści się w CHECK-ach
 * z migracji 0015/0043.
 *
 * Dowody:
 * 1. Akceptacja A: jeden wiersz legal_acceptances (dpa, bieżąca wersja, settings, konto A,
 *    czas z bazy); stan importu A = current; salon B bez wierszy i dalej missing.
 * 2. Ponowienie tej samej wersji: 200 bez nowego wiersza (idempotencja).
 * 3. Stara wersja → 409, zero wierszy.
 * 4. Rozdzielenie: salonId w body → 400; rola aplikacji w kontekście A nie dopisze wiersza
 *    DPA salonu B (RLS, 42501).
 *
 * 5. Dwie równoczesne akceptacje (Promise.all): obie 200, dokładnie jeden wiersz.
 * 6. lock_timeout: inna transakcja trzyma wiersz salonu → 503 z Retry-After po ok. 5 s,
 *    zero wierszy; po zwolnieniu blokady akceptacja działa.
 *
 * Mocki: sesja, nagłówki, logger, tryb tylko do odczytu (salony testowe bez subskrypcji).
 * Baza, RLS i kontekst salonu — prawdziwe.
 * Dane: użytkownicy it-t3-dpa-…; wiersze legal_acceptances (bez FK) i salony sprzątane w afterAll.
 * Uruchomienie: pnpm test:pg (adres bazy jak w vitest.pg.config.ts); wymaga bazy po db:migrate.
 */
import { randomUUID } from "node:crypto";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/legal/dpa-acceptance/route";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { legalAcceptances, salons, user } from "@/lib/schema";
import { getDpaAcceptanceState } from "@/lib/server/client-import";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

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
// Salony testowe nie mają subskrypcji; test sprawdza zapis akceptacji, nie bramkę zapisu.
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: async () => null }));

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown };

const CURRENT = LEGAL_DOCUMENTS.dpa.version!;
const RUN = randomUUID().slice(0, 8);
const OWNER_A = "it-t3-dpa-a-" + RUN;
const OWNER_B = "it-t3-dpa-b-" + RUN;
const ids = { salonA: "", salonB: "" };

function accept(body: unknown = { version: CURRENT }) {
  return POST(
    new Request("http://localhost/api/legal/dpa-acceptance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

async function rowsOf(salonId: string) {
  return h!.db
    .select()
    .from(legalAcceptances)
    .where(eq(legalAcceptances.salonId, salonId))
    .orderBy(asc(legalAcceptances.acceptedAt));
}

/** Polecenie pod rolą aplikacji z kontekstem salonu, w transakcji zawsze wycofywanej. */
async function asAppInSalon(salon: string, query: string, params: unknown[]): Promise<{ error: PgError | null }> {
  const c = (await h!.observer.reserve()) as unknown as Reserved;
  try {
    await c.unsafe("BEGIN");
    await c.unsafe("SET LOCAL ROLE " + APP_ROLE);
    await c.unsafe("SELECT set_config('" + SALON_CONTEXT_VAR + "', $1, true)", [salon]);
    try {
      await c.unsafe(query, params);
      return { error: null };
    } catch (e) {
      return { error: e as PgError };
    }
  } finally {
    await c.unsafe("ROLLBACK");
    c.release();
  }
}

/** Druga transakcja (osobne połączenie puli) trzyma wiersz salonu FOR UPDATE do zwolnienia. */
async function holdSalonRow(salonId: string): Promise<() => Promise<void>> {
  let release!: () => void;
  let acquired!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (acquired = r));
  const done = h!.db.transaction(async (tx) => {
    await tx.execute(sql`select id from salons where id = ${salonId}::uuid for update`);
    acquired();
    await released;
  });
  await Promise.race([ready, done]);
  return async () => {
    release();
    await done;
  };
}

const suite = h ? describe : describe.skip;

suite("akceptacja umowy powierzenia z ekranu importu — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT T3 dpa A", email: OWNER_A + "@example.invalid" },
      { id: OWNER_B, name: "IT T3 dpa B", email: OWNER_B + "@example.invalid" },
    ]);
    const [a] = await db
      .insert(salons)
      .values({ name: "IT T3 dpa A " + RUN, email: "a-" + RUN + "@example.invalid", ownerId: OWNER_A })
      .returning();
    const [b] = await db
      .insert(salons)
      .values({ name: "IT T3 dpa B " + RUN, email: "b-" + RUN + "@example.invalid", ownerId: OWNER_B })
      .returning();
    ids.salonA = a!.id;
    ids.salonB = b!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      const salonIds = [ids.salonA, ids.salonB].filter(Boolean);
      if (salonIds.length > 0) {
        // Wiersze bez FK: usuwane wprost rolą migracji (rola aplikacji nie ma DELETE).
        await h.db.delete(legalAcceptances).where(inArray(legalAcceptances.salonId, salonIds));
        await h.db.delete(salons).where(inArray(salons.id, salonIds));
      }
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  beforeEach(async () => {
    ctl.userId = OWNER_A;
    await h!.db.delete(legalAcceptances).where(inArray(legalAcceptances.salonId, [ids.salonA, ids.salonB]));
  });

  it("akceptacja A: wiersz DPA salonu A, import A odblokowany; salon B bez zmian", async () => {
    expect(await getDpaAcceptanceState(ids.salonA)).toBe("missing");

    const res = await accept();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ accepted: true, version: CURRENT, created: true });

    const rows = await rowsOf(ids.salonA);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      salonId: ids.salonA,
      userId: OWNER_A,
      document: "dpa",
      version: CURRENT,
      source: "settings",
    });
    expect(body.data.acceptedAt).toBe(rows[0]!.acceptedAt.toISOString());

    expect(await getDpaAcceptanceState(ids.salonA)).toBe("current");
    expect(await rowsOf(ids.salonB)).toEqual([]);
    expect(await getDpaAcceptanceState(ids.salonB)).toBe("missing");
  });

  it("ponowienie tej samej wersji: 200 bez nowego wiersza", async () => {
    expect((await accept()).status).toBe(200);
    const [first] = await rowsOf(ids.salonA);

    const res = await accept();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ created: false, acceptedAt: first!.acceptedAt.toISOString() });
    expect(await rowsOf(ids.salonA)).toEqual([first]);
  });

  it("stara wersja → 409, zero wierszy", async () => {
    const res = await accept({ version: "2020-01-01" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ dpaVersion: CURRENT, dpaHref: LEGAL_DOCUMENTS.dpa.href });
    expect(await rowsOf(ids.salonA)).toEqual([]);
  });

  it("rozdzielenie: właściciel A nie zapisze akceptacji B", async () => {
    expect((await accept({ version: CURRENT, salonId: ids.salonB })).status).toBe(400);
    expect(await rowsOf(ids.salonB)).toEqual([]);

    const insert = await asAppInSalon(
      ids.salonA,
      "INSERT INTO legal_acceptances (salon_id, user_id, document, version, source) VALUES ($1::uuid, $2, 'dpa', $3, 'settings')",
      [ids.salonB, OWNER_A, CURRENT]
    );
    expect(insert.error?.code).toBe("42501");

    // Właściciel B akceptuje swój salon; wiersz A nie powstaje.
    ctl.userId = OWNER_B;
    expect((await accept()).status).toBe(200);
    expect((await rowsOf(ids.salonB)).map((r) => r.userId)).toEqual([OWNER_B]);
    expect(await rowsOf(ids.salonA)).toEqual([]);
  });

  it("dwie równoczesne akceptacje: obie 200, dokładnie jeden wiersz", async () => {
    const [x, y] = await Promise.all([accept(), accept()]);
    expect([x.status, y.status]).toEqual([200, 200]);
    const created = [(await x.json()).data.created, (await y.json()).data.created].sort();
    expect(created).toEqual([false, true]);
    expect(await rowsOf(ids.salonA)).toHaveLength(1);
  });

  it("lock_timeout: wiersz salonu zajęty → 503 z Retry-After, zero wierszy; po zwolnieniu 200", async () => {
    const release = await holdSalonRow(ids.salonA);
    try {
      const started = Date.now();
      const res = await accept();
      expect(Date.now() - started).toBeGreaterThanOrEqual(4500);
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("5");
      expect((await res.json()).code).toBe("LOCK_BUSY");
    } finally {
      await release();
    }
    expect(await rowsOf(ids.salonA)).toEqual([]);
    expect((await accept()).status).toBe(200);
    expect(await rowsOf(ids.salonA)).toHaveLength(1);
  }, 30_000);
});
