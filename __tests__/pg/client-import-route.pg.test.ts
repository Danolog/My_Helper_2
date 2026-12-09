/**
 * POST /api/clients/import i GET /api/clients/import/keys na PRAWDZIWYM Postgresie
 * (spec „Przeprowadzka”, sekcja 10; kryteria 6, 7, 9, 11, 13).
 *
 * Dowody:
 * 1. import idzie przez forSalon (rola bez BYPASSRLS + kontekst salonu): paczka i karty
 *    w salonie z sesji, każda karta z import_id paczki wstawionej w tej transakcji;
 *    zaimportowane karty bez alergii, zgód i wierszy marketing_consents;
 * 2. powtórka clientRequestId → wynik pierwszej paczki, nic nowego; ten sam clientRequestId
 *    w innym salonie → osobna paczka (UNIQUE per salon);
 * 3. izolacja: żadna karta nie wskazuje paczki innego salonu; karta bez kontaktu w salonie B
 *    nie blokuje wiersza w salonie A; klucze GET tylko z salonu sesji;
 * 4. jedna transakcja: błąd w drugiej partii (bajt NUL w imieniu, podany wprost do
 *    runClientImport, bo trasa odrzuca NUL już w Zod → 400) → brak paczki i kart;
 * 5. blokada doradcza: dwa równoległe importy tego samego pliku → drugi widzi karty
 *    pierwszego (0 dodanych); równoległa powtórka tego samego id → jedna paczka;
 * 6. limit dobowy z client_imports → 429; brak DPA → 403.
 *
 * Mocki: sesja salonu (requireSalonStaff), logger. Baza, RLS i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-t3-cimpr-…`; salony kaskadą w afterAll, wpisy legal_acceptances
 * (bez FK) usuwane jawnie.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/client-import-route.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, like, ne, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/clients/import/route";
import { IMPORT_STATEMENT_VERSION } from "@/lib/client-import/review-texts";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { runClientImport } from "@/lib/server/client-import";
import { GET } from "@/app/api/clients/import/keys/route";
import { clientImports, clients, legalAcceptances, marketingConsents, salons, user } from "@/lib/schema";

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
vi.mock("@/lib/server/client-import-flag", () => ({ isClientImportEnabled: () => true }));

const RUN = randomUUID().slice(0, 8);
const KEYS = ["a", "b", "c", "d", "e"] as const;
type SalonKey = (typeof KEYS)[number];
const OWNERS = KEYS.map((k) => `it-t3-cimpr-${RUN}-${k}`);
const ids: Record<SalonKey, string> = { a: "", b: "", c: "", d: "", e: "" };
/**
 * Bajt NUL: Postgres odrzuca go w kolumnie tekstowej (22021) — sposób na błąd w środku zapisu.
 * Trasa odrzuca go wcześniej (Zod → 400 INVALID, recenzja #691 N1), więc test transakcji woła
 * `runClientImport` z pominięciem walidacji trasy.
 */
const NUL = String.fromCharCode(0);

type Row = { firstName: string; lastName?: string; phone?: string; email?: string; notes?: string };

function req(rows: Row[], requestId: string = randomUUID()) {
  return new Request("http://localhost/api/clients/import", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      clientRequestId: requestId,
      source: "csv",
      rowsTotal: rows.length,
      statementVersion: "oswiadczenia-2026-12-04",
      notesStatement: false,
      clients: rows,
    }),
  });
}

function as(key: SalonKey) {
  ctl.salonId = ids[key];
  ctl.userId = OWNERS[KEYS.indexOf(key)]!;
}

async function importAs(key: SalonKey, rows: Row[], requestId?: string) {
  as(key);
  const res = await POST(req(rows, requestId));
  return { status: res.status, body: (await res.json()) as { data?: Record<string, unknown>; code?: string } };
}

async function cardsOf(salonId: string) {
  return h!.db
    .select({
      id: clients.id,
      importId: clients.importId,
      allergies: clients.allergies,
      healthDataConsentAt: clients.healthDataConsentAt,
      preferences: clients.preferences,
    })
    .from(clients)
    .where(eq(clients.salonId, salonId));
}

const suite = h ? describe : describe.skip;

suite("import klientek: prawdziwy Postgres, salony A–E", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values(OWNERS.map((id) => ({ id, name: "IT T3 cimpr", email: `${id}@example.invalid` })));
    for (const [i, key] of KEYS.entries()) {
      const [s] = await db
        .insert(salons)
        .values({ name: `IT T3 cimpr ${key} ${RUN}`, ownerId: OWNERS[i]! })
        .returning({ id: salons.id });
      ids[key] = s!.id;
    }
    // Salon E bez akceptacji umowy powierzenia.
    await db.insert(legalAcceptances).values(
      (["a", "b", "c", "d"] as const).map((key) => ({
        salonId: ids[key],
        userId: OWNERS[KEYS.indexOf(key)]!,
        document: "dpa",
        version: LEGAL_DOCUMENTS.dpa.version as string,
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

  it("import w A: paczka i karty w A, import_id tej paczki, bez alergii, zgód i zgód marketingowych", async () => {
    const requestId = randomUUID();
    const { status, body } = await importAs(
      "a",
      [
        { firstName: "Ala", lastName: "Testowa", phone: "600 700 800" },
        { firstName: "Ola", email: "Ola@Example.com" },
        { firstName: "Zofia", lastName: "Bezkontaktowa" },
      ],
      requestId
    );
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.data).toMatchObject({ added: 3, duplicates: 0, replayed: false });

    const [paczka] = await h!.db.select().from(clientImports).where(eq(clientImports.id, String(body.data!.importId)));
    expect(paczka).toMatchObject({
      salonId: ids.a,
      clientRequestId: requestId,
      createdBy: OWNERS[0],
      source: "csv",
      statementVersion: "oswiadczenia-2026-12-04",
      notesStatement: false,
      rowsTotal: 3,
      addedCount: 3,
    });
    const cards = await cardsOf(ids.a);
    expect(cards).toHaveLength(3);
    for (const c of cards) {
      expect(c.importId).toBe(paczka!.id);
      expect(c.allergies).toBeNull();
      expect(c.healthDataConsentAt).toBeNull();
      expect(c.preferences).toBeNull();
    }
    const consents = await h!.db
      .select({ id: marketingConsents.id })
      .from(marketingConsents)
      .where(inArray(marketingConsents.clientId, cards.map((c) => c.id)));
    expect(consents).toEqual([]);
  });

  it("powtórka tego samego clientRequestId → ta sama paczka, nic nowego; ten sam id w salonie B → osobna paczka", async () => {
    const requestId = randomUUID();
    const rows: Row[] = [{ firstName: "Ewa", phone: "600 700 900" }];
    const first = await importAs("a", rows, requestId);
    const before = (await cardsOf(ids.a)).length;
    const again = await importAs("a", rows, requestId);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ importId: first.body.data!.importId, replayed: true });
    expect((await cardsOf(ids.a)).length).toBe(before);

    const inB = await importAs("b", rows, requestId);
    expect(inB.status).toBe(200);
    expect(inB.body.data).toMatchObject({ replayed: false, added: 1 });
    expect(inB.body.data!.importId).not.toBe(first.body.data!.importId);
    const paczki = await h!.db
      .select({ salonId: clientImports.salonId })
      .from(clientImports)
      .where(eq(clientImports.clientRequestId, requestId));
    expect(paczki.map((p) => p.salonId).sort()).toEqual([ids.a, ids.b].sort());
  });

  it("ponowny import tego samego pliku (nowy id) → 0 dodanych, wiersz bez kontaktu jako duplikat po imieniu", async () => {
    const rows: Row[] = [
      { firstName: "Ala", lastName: "Testowa", phone: "+48600700800" },
      { firstName: "Ola", email: "ola@example.com" },
      { firstName: "zofia", lastName: "BEZKONTAKTOWA" },
    ];
    const { body } = await importAs("a", rows);
    expect(body.data).toMatchObject({ added: 0, duplicates: 3, duplicateByName: 1 });
  });

  it("karta bez kontaktu w salonie B nie blokuje wiersza w salonie A", async () => {
    await importAs("b", [{ firstName: "Halina", lastName: "Tylkowb" }]);
    const { body } = await importAs("a", [{ firstName: "Halina", lastName: "Tylkowb" }]);
    expect(body.data).toMatchObject({ added: 1, duplicateByName: 0 });
  });

  it("izolacja: żadna karta nie wskazuje paczki innego salonu", async () => {
    const mismatched = await h!.db
      .select({ id: clients.id })
      .from(clients)
      .innerJoin(clientImports, eq(clients.importId, clientImports.id))
      .where(
        and(
          isNotNull(clients.importId),
          ne(clients.salonId, clientImports.salonId),
          inArray(clients.salonId, Object.values(ids))
        )
      );
    expect(mismatched).toEqual([]);
  });

  it("GET keys: klucze tylko z salonu sesji, bez imion", async () => {
    await importAs("b", [{ firstName: "Basia", phone: "601 111 222", email: "basia@example.com" }]);
    as("a");
    const res = await GET();
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { phones: string[]; emails: string[] } };
    expect(json.data.phones).toContain("+48600700800");
    expect(json.data.phones).not.toContain("+48601111222");
    expect(json.data.emails).not.toContain("basia@example.com");
    expect(JSON.stringify(json)).not.toContain("Ala");
  });

  it("jedna transakcja: błąd w drugiej partii → brak paczki i żadnej karty z tego importu", async () => {
    const requestId = randomUUID();
    const before = (await cardsOf(ids.c)).length;
    const rows: Row[] = Array.from({ length: 501 }, (_, i) => ({ firstName: `T${i}`, email: `t${i}@example.com` }));
    rows[500] = { firstName: `Zly${NUL}Bajt`, email: "zly@example.com" };

    await expect(
      runClientImport({
        salonId: ids.c,
        userId: OWNERS[KEYS.indexOf("c")]!,
        request: {
          clientRequestId: requestId,
          source: "csv",
          rowsTotal: rows.length,
          statementVersion: IMPORT_STATEMENT_VERSION,
          notesStatement: false,
          clients: rows.map((r) => ({ firstName: r.firstName, email: r.email ?? null })),
        },
      })
    ).rejects.toThrow();
    const paczki = await h!.db.select().from(clientImports).where(eq(clientImports.clientRequestId, requestId));
    expect(paczki).toEqual([]);
    expect((await cardsOf(ids.c)).length).toBe(before);
  });

  it("blokada doradcza: dwa równoległe importy tego samego pliku → drugi nie dubluje kart", async () => {
    const rows: Row[] = Array.from({ length: 300 }, (_, i) => ({
      firstName: `R${i}`,
      phone: `6029${String(i).padStart(5, "0")}`,
    }));
    as("c");
    const [r1, r2] = await Promise.all([POST(req(rows)), POST(req(rows))]);
    const b1 = (await r1.json()) as { data: { added: number } };
    const b2 = (await r2.json()) as { data: { added: number } };
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect([b1.data.added, b2.data.added].sort((x, y) => x - y)).toEqual([0, 300]);
    const [count] = await h!.db
      .select({ n: sql<number>`count(*)::int` })
      .from(clients)
      .where(and(eq(clients.salonId, ids.c), like(clients.firstName, "R%")));
    expect(count!.n).toBe(300);
  });

  it("równoległa powtórka tego samego clientRequestId → jedna paczka", async () => {
    const requestId = randomUUID();
    const rows: Row[] = [{ firstName: "Iza", phone: "603 000 111" }];
    as("c");
    const [r1, r2] = await Promise.all([POST(req(rows, requestId)), POST(req(rows, requestId))]);
    const j1 = (await r1.json()) as { data: { importId: string } };
    const j2 = (await r2.json()) as { data: { importId: string } };
    expect(j1.data.importId).toBe(j2.data.importId);
    const paczki = await h!.db
      .select({ id: clientImports.id })
      .from(clientImports)
      .where(and(eq(clientImports.salonId, ids.c), eq(clientImports.clientRequestId, requestId)));
    expect(paczki).toHaveLength(1);
  });

  it("limit dobowy liczony z client_imports → 429, nic nie zapisane", async () => {
    await h!.db.insert(clientImports).values(
      Array.from({ length: 10 }, () => ({
        salonId: ids.d,
        clientRequestId: randomUUID(),
        createdBy: OWNERS[3]!,
        source: "csv",
        statementVersion: "it-t3",
        notesStatement: false,
        rowsTotal: 0,
        addedCount: 0,
        duplicateCount: 0,
        rejectedCount: 0,
      }))
    );
    const { status, body } = await importAs("d", [{ firstName: "Nina", phone: "604 000 111" }]);
    expect(status).toBe(429);
    expect(body.code).toBe("IMPORT_DAILY_LIMIT");
    expect(await cardsOf(ids.d)).toEqual([]);
  });

  it("salon bez akceptacji umowy powierzenia → 403 DPA_REQUIRED (POST i GET)", async () => {
    const { status, body } = await importAs("e", [{ firstName: "Ula", phone: "605 000 111" }]);
    expect(status).toBe(403);
    expect(body.code).toBe("DPA_REQUIRED");
    as("e");
    expect((await GET()).status).toBe(403);
    expect(await cardsOf(ids.e)).toEqual([]);
  });

  it("salon z akceptacją tylko starej wersji umowy powierzenia → 403 DPA_REQUIRED (POST i GET)", async () => {
    await h!.db.insert(legalAcceptances).values({
      salonId: ids.e,
      userId: OWNERS[4]!,
      document: "dpa",
      version: "1900-01-01-stara",
      source: "create_salon",
    });
    const { status, body } = await importAs("e", [{ firstName: "Ola", phone: "605 000 222" }]);
    expect(status).toBe(403);
    expect(body.code).toBe("DPA_REQUIRED");
    as("e");
    const keys = await GET();
    expect(keys.status).toBe(403);
    expect(((await keys.json()) as { code?: string; dpaState?: string }).dpaState).toBe("outdated");
    expect(await cardsOf(ids.e)).toEqual([]);
  });
});
