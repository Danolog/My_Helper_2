/**
 * Historia i cofnięcie importu klientek na PRAWDZIWYM Postgresie (spec „Przeprowadzka”,
 * sekcja 13; E-6; warunki z recenzji #689 i #691; kryterium 15).
 *
 * Dowody:
 * 1. izolacja: cofnięcie w salonie B usuwa tylko karty B, także gdy karta salonu A ma
 *    podstawiony import_id paczki B; cofnięcie paczki A z sesji B → 404, karty A zostają;
 * 2. ochrona: karty z wizytą (także odwołaną), ze zgodą na dane o zdrowiu i z blokadą zostają,
 *    a wizyty nadal wskazują kartę; karta zmieniona po imporcie jest usuwana;
 *    zapis cofnięcia (reverted_at, reverted_by, reverted_count);
 * 3. druga próba → 409 ALREADY_REVERTED, nic się nie zmienia;
 * 4. okno 7 dni wg czasu bazy: 6 dni 23 h → 200, 7 dni i minuta → 409 REVERT_EXPIRED;
 * 5. lock_timeout: druga transakcja trzyma blokadę salonu → cofnięcie i import dostają
 *    409 IMPORT_BUSY z Retry-After, w bazie nic się nie zmienia; po zwolnieniu cofnięcie działa;
 * 6. historia: tylko paczki salonu z sesji, bez danych klientek, stan cofnięcia i canRevert.
 *
 * Mocki: sesja salonu (requireSalonStaff), logger. Baza, RLS i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-t3-crev-…`; salony kaskadą w afterAll, wpisy legal_acceptances
 * (bez FK) usuwane jawnie.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/client-import-revert.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/clients/import/route";
import { GET } from "@/app/api/clients/imports/route";
import { DELETE } from "@/app/api/clients/imports/[id]/route";
import { appointments, clientImports, clients, employees, legalAcceptances, salons, user } from "@/lib/schema";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({ salonId: "", userId: "" }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/salon-context", () => ({
  requireSalonStaff: async () => ({
    ctx: { salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId },
  }),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// Trasy importu odpowiadają 404 MODULE_DISABLED przy wyłączonej fladze;
// dowody na bazie dotyczą tras przy włączonej.
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isClientImportEnabled: () => true };
});

const RUN = randomUUID().slice(0, 8);
const KEYS = ["a", "b", "c", "d"] as const;
type SalonKey = (typeof KEYS)[number];
const OWNERS = KEYS.map((k) => `it-t3-crev-${RUN}-${k}`);
const ids: Record<SalonKey, string> = { a: "", b: "", c: "", d: "" };

type Row = { firstName: string; lastName?: string; phone?: string; email?: string };

function as(key: SalonKey) {
  ctl.salonId = ids[key];
  ctl.userId = OWNERS[KEYS.indexOf(key)]!;
}

function importReq(rows: Row[]) {
  return new Request("http://localhost/api/clients/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      clientRequestId: randomUUID(),
      source: "csv",
      rowsTotal: rows.length,
      statementVersion: "oswiadczenia-2026-12-04",
      notesStatement: false,
      clients: rows,
    }),
  });
}

/** Import przez prawdziwą trasę; zwraca id paczki. */
async function importAs(key: SalonKey, rows: Row[]): Promise<string> {
  as(key);
  const res = await POST(importReq(rows));
  const json = (await res.json()) as { data?: { importId: string; added: number } };
  expect(res.status, JSON.stringify(json)).toBe(200);
  expect(json.data!.added).toBe(rows.length);
  return json.data!.importId;
}

async function revertAs(key: SalonKey, importId: string) {
  as(key);
  const res = await DELETE(new Request(`http://localhost/api/clients/imports/${importId}`, { method: "DELETE" }), {
    params: Promise.resolve({ id: importId }),
  });
  return {
    status: res.status,
    retryAfter: res.headers.get("Retry-After"),
    body: (await res.json()) as { data?: { reverted: number; kept: number }; code?: string },
  };
}

async function cardsOfBatch(importId: string) {
  return h!.db
    .select({ id: clients.id, salonId: clients.salonId, firstName: clients.firstName })
    .from(clients)
    .where(eq(clients.importId, importId))
    .orderBy(asc(clients.firstName));
}

async function cardIdsOfSalon(salonId: string) {
  const rows = await h!.db.select({ id: clients.id }).from(clients).where(eq(clients.salonId, salonId));
  return rows.map((r) => r.id).sort();
}

async function batchRow(importId: string) {
  const [row] = await h!.db.select().from(clientImports).where(eq(clientImports.id, importId));
  return row!;
}

const rowsNamed = (prefix: string, n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ firstName: `${prefix}${i}`, email: `${prefix.toLowerCase()}${i}-${RUN}@example.com` }));

/**
 * Druga transakcja (osobne połączenie puli testu) bierze blokadę salonu i trzyma ją
 * do wywołania zwróconej funkcji.
 */
async function holdSalonLock(salonId: string): Promise<() => Promise<void>> {
  let release!: () => void;
  let acquired!: () => void;
  const released = new Promise<void>((r) => (release = r));
  const ready = new Promise<void>((r) => (acquired = r));
  const done = h!.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('client-import:' || ${salonId}::text))`);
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

suite("cofnięcie importu klientek: prawdziwy Postgres, salony A–D", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values(OWNERS.map((id) => ({ id, name: "IT T3 crev", email: `${id}@example.invalid` })));
    for (const [i, key] of KEYS.entries()) {
      const [s] = await db
        .insert(salons)
        .values({ name: `IT T3 crev ${key} ${RUN}`, ownerId: OWNERS[i]! })
        .returning({ id: salons.id });
      ids[key] = s!.id;
    }
    await db.insert(legalAcceptances).values(
      KEYS.map((key, i) => ({
        salonId: ids[key],
        userId: OWNERS[i]!,
        document: "dpa",
        version: "it-t3",
        source: "create_salon",
      }))
    );
  });

  afterAll(async () => {
    if (!h) return;
    try {
      await h.db.delete(legalAcceptances).where(inArray(legalAcceptances.userId, OWNERS));
      for (const id of Object.values(ids)) if (id) await h.db.delete(salons).where(eq(salons.id, id));
      await h.db.delete(user).where(inArray(user.id, OWNERS));
    } finally {
      await h.end();
    }
  });

  beforeEach(() => as("a"));

  it("1. cofnięcie w B usuwa tylko karty B — także przy podstawionym import_id w karcie A; paczka A z sesji B → 404", async () => {
    const batchA = await importAs("a", rowsNamed("Iza", 3));
    const batchB = await importAs("b", rowsNamed("Bea", 3));
    // Karta salonu A wskazująca paczkę B (FK pomija RLS — rola migracji wstawia ją wprost).
    const [planted] = await h!.db
      .insert(clients)
      .values({ salonId: ids.a, firstName: "Podstawiona", lastName: "", importId: batchB })
      .returning({ id: clients.id });
    const aBefore = await cardIdsOfSalon(ids.a);

    const foreign = await revertAs("b", batchA);
    expect(foreign.status).toBe(404);
    expect(foreign.body.code).toBe("IMPORT_NOT_FOUND");
    expect(await cardIdsOfSalon(ids.a)).toEqual(aBefore);
    expect((await batchRow(batchA)).revertedAt).toBeNull();

    const { status, body } = await revertAs("b", batchB);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.data).toEqual({ reverted: 3, kept: 0 });

    expect(await cardIdsOfSalon(ids.a)).toEqual(aBefore);
    const [stillThere] = await h!.db.select({ importId: clients.importId }).from(clients).where(eq(clients.id, planted!.id));
    expect(stillThere).toEqual({ importId: batchB });
    expect((await cardsOfBatch(batchB)).map((c) => c.salonId)).toEqual([ids.a]);
    expect((await cardsOfBatch(batchA)).length).toBe(3);

    const rowB = await batchRow(batchB);
    expect(rowB.revertedAt).not.toBeNull();
    expect(rowB.revertedBy).toBe(OWNERS[1]);
    expect(rowB.revertedCount).toBe(3);
    // Ślad oświadczeń nietknięty.
    expect(rowB.statementVersion).toBe("oswiadczenia-2026-12-04");
    expect(rowB.addedCount).toBe(3);
  });

  it("2. karty z wizytą (także odwołaną), zgodą na dane o zdrowiu i blokadą zostają; zmieniona karta znika; druga próba → 409", async () => {
    const batch = await importAs("a", rowsNamed("Ochr", 6));
    const cards = await cardsOfBatch(batch);
    expect(cards).toHaveLength(6);
    const [withVisit, withCancelled, withConsent, blocked, plain, edited] = cards;

    const [emp] = await h!.db
      .insert(employees)
      .values({ salonId: ids.a, firstName: "Prac", lastName: "Testowa" })
      .returning({ id: employees.id });
    const start = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    const end = new Date(start.getTime() + 3600 * 1000);
    // Druga wizyta w innej godzinie (bez nakładania się terminów pracownicy).
    const start2 = new Date(start.getTime() + 2 * 3600 * 1000);
    const end2 = new Date(start2.getTime() + 3600 * 1000);
    const visits = await h!.db
      .insert(appointments)
      .values([
        { salonId: ids.a, employeeId: emp!.id, clientId: withVisit!.id, startTime: start, endTime: end },
        { salonId: ids.a, employeeId: emp!.id, clientId: withCancelled!.id, startTime: start2, endTime: end2, status: "cancelled" },
      ])
      .returning({ id: appointments.id });
    await h!.db
      .update(clients)
      .set({ healthDataConsentAt: new Date(), healthDataConsentBy: OWNERS[0]! })
      .where(eq(clients.id, withConsent!.id));
    await h!.db.update(clients).set({ blockedAt: new Date(), blockedBy: "auto" }).where(eq(clients.id, blocked!.id));
    await h!.db.update(clients).set({ phone: "+48600111222" }).where(eq(clients.id, edited!.id));

    const { status, body } = await revertAs("a", batch);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.data).toEqual({ reverted: 2, kept: 4 });

    const left = (await cardsOfBatch(batch)).map((c) => c.id).sort();
    expect(left).toEqual([withVisit!.id, withCancelled!.id, withConsent!.id, blocked!.id].sort());
    expect(left).not.toContain(plain!.id);
    expect(left).not.toContain(edited!.id);
    const visitRows = await h!.db
      .select({ clientId: appointments.clientId })
      .from(appointments)
      .where(inArray(appointments.id, visits.map((v) => v.id)));
    expect(visitRows.map((v) => v.clientId).sort()).toEqual([withVisit!.id, withCancelled!.id].sort());
    expect((await batchRow(batch)).revertedCount).toBe(2);

    const revertedAt = (await batchRow(batch)).revertedAt;
    const again = await revertAs("a", batch);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("ALREADY_REVERTED");
    expect((await cardsOfBatch(batch)).length).toBe(4);
    const after = await batchRow(batch);
    expect(after.revertedAt).toEqual(revertedAt);
    expect(after.revertedCount).toBe(2);
  });

  it("3. okno 7 dni wg czasu bazy: 6 dni 23 h → 200; 7 dni i minuta → 409 REVERT_EXPIRED, karty zostają", async () => {
    const inside = await importAs("d", rowsNamed("Wew", 2));
    const outside = await importAs("d", rowsNamed("Zew", 2));
    await h!.db
      .update(clientImports)
      .set({ createdAt: sql`now() - interval '6 days 23 hours'` })
      .where(eq(clientImports.id, inside));
    await h!.db
      .update(clientImports)
      .set({ createdAt: sql`now() - interval '7 days 1 minute'` })
      .where(eq(clientImports.id, outside));

    const late = await revertAs("d", outside);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("REVERT_EXPIRED");
    expect((await cardsOfBatch(outside)).length).toBe(2);
    expect((await batchRow(outside)).revertedAt).toBeNull();

    const ok = await revertAs("d", inside);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({ reverted: 2, kept: 0 });
  });

  it("4. lock_timeout: blokada salonu zajęta → cofnięcie i import 409 IMPORT_BUSY z Retry-After, nic nie zmienione", async () => {
    const batch = await importAs("c", rowsNamed("Blok", 2));
    const before = await cardIdsOfSalon(ids.c);
    const [importsBefore] = await h!.db
      .select({ n: sql<number>`count(*)::int` })
      .from(clientImports)
      .where(eq(clientImports.salonId, ids.c));

    const release = await holdSalonLock(ids.c);
    try {
      as("c");
      const started = Date.now();
      const [rev, imp] = await Promise.all([
        DELETE(new Request(`http://localhost/api/clients/imports/${batch}`, { method: "DELETE" }), {
          params: Promise.resolve({ id: batch }),
        }),
        POST(importReq(rowsNamed("Nowa", 1))),
      ]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4500);
      for (const res of [rev, imp]) {
        expect(res.status).toBe(409);
        expect(res.headers.get("Retry-After")).toBe("5");
        expect(((await res.json()) as { code?: string }).code).toBe("IMPORT_BUSY");
      }
    } finally {
      await release();
    }

    expect(await cardIdsOfSalon(ids.c)).toEqual(before);
    expect((await batchRow(batch)).revertedAt).toBeNull();
    const [importsAfter] = await h!.db
      .select({ n: sql<number>`count(*)::int` })
      .from(clientImports)
      .where(eq(clientImports.salonId, ids.c));
    expect(importsAfter!.n).toBe(importsBefore!.n);

    const ok = await revertAs("c", batch);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({ reverted: 2, kept: 0 });
  });

  it("5. historia: tylko paczki salonu z sesji, bez danych klientek, ze stanem cofnięcia", async () => {
    as("a");
    const res = await GET();
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: { id: string; added: number; reverted: number | null; revertedAt: string | null; canRevert: boolean }[];
    };
    const own = await h!.db
      .select({ id: clientImports.id })
      .from(clientImports)
      .where(eq(clientImports.salonId, ids.a));
    expect(json.data.map((d) => d.id).sort()).toEqual(own.map((o) => o.id).sort());
    const reverted = json.data.find((d) => d.revertedAt !== null);
    expect(reverted).toMatchObject({ reverted: 2, canRevert: false });
    expect(json.data.some((d) => d.revertedAt === null && d.canRevert)).toBe(true);
    const text = JSON.stringify(json);
    for (const name of ["Iza0", "Ochr0", "Podstawiona", "example.com", OWNERS[0]!]) expect(text).not.toContain(name);

    // Paczki B nie ma w historii A.
    const [b] = await h!.db
      .select({ id: clientImports.id })
      .from(clientImports)
      .where(and(eq(clientImports.salonId, ids.b)));
    expect(json.data.map((d) => d.id)).not.toContain(b!.id);
  });
});
