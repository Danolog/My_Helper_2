/**
 * Historia importów listy klientów (migracja 0023, `client_imports` + `clients.import_id`) na
 * PRAWDZIWYM Postgresie:
 * 1. poprawna paczka przechodzi; CHECK-i odrzucają (23514): źródło spoza listy, puste konto
 *    i wersję oświadczeń, rows_total poza 0..2000, liczby ujemne, sumę liczb ponad rows_total,
 *    niepełną trójkę cofnięcia, puste konto cofnięcia, cofnięcie większe niż liczba dodanych;
 * 2. UNIQUE (salon_id, client_request_id): ten sam klucz w salonie → 23505, w innym salonie → wolno;
 * 3. rola aplikacji (forSalon): zapis i cofnięcie (UPDATE tylko reverted_*) w swoim salonie;
 *    UPDATE statement_version (ślad oświadczeń) → 42501 (UPDATE tylko kolumn cofnięcia);
 *    salon B nie widzi paczki A i nie może jej zmienić; DELETE → 42501 (brak uprawnienia);
 * 4. usunięcie paczki (rola migracji) zeruje clients.import_id, karta zostaje;
 * 5. usunięcie salonu zabiera jego paczki kaskadą.
 *
 * Mocki: logger. Baza, RLS i rola aplikacji — prawdziwe.
 * Dane: użytkownicy `it-t3-cimp-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/client-imports.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clientImports, clients, salons, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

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
const OWNER_A = `it-t3-cimp-${RUN}-a`;
const OWNER_B = `it-t3-cimp-${RUN}-b`;
const OWNER_C = `it-t3-cimp-${RUN}-c`;
const ids = { salonA: "", salonB: "", salonC: "" };

type NewImport = typeof clientImports.$inferInsert;
const valid = (salonId: string, over: Partial<NewImport> = {}): NewImport => ({
  salonId,
  clientRequestId: randomUUID(),
  createdBy: OWNER_A,
  source: "csv",
  statementVersion: "oswiadczenia-2026-12-04",
  notesStatement: true,
  rowsTotal: 10,
  addedCount: 7,
  duplicateCount: 2,
  rejectedCount: 1,
  ...over,
});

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

suite("client_imports — prawdziwy Postgres (migracja 0023)", () => {
  beforeAll(async () => {
    const db = h!.db;
    for (const id of [OWNER_A, OWNER_B, OWNER_C]) {
      await db.insert(user).values({ id, name: "IT cimp", email: `${id}@example.invalid` });
    }
    ids.salonA = (await db.insert(salons).values({ name: `IT T3 cimp A ${RUN}`, ownerId: OWNER_A }).returning())[0]!.id;
    ids.salonB = (await db.insert(salons).values({ name: `IT T3 cimp B ${RUN}`, ownerId: OWNER_B }).returning())[0]!.id;
    ids.salonC = (await db.insert(salons).values({ name: `IT T3 cimp C ${RUN}`, ownerId: OWNER_C }).returning())[0]!.id;
  });

  afterAll(async () => {
    if (!h) return;
    const all = [ids.salonA, ids.salonB, ids.salonC].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B, OWNER_C]));
    await h.end();
  });

  it("1. poprawna paczka przechodzi, CHECK-i odrzucają niespójne liczby i pola (23514)", async () => {
    const db = h!.db;
    expect(await sqlState(db.insert(clientImports).values(valid(ids.salonA)))).toBeNull();
    // Brzegi: pusty plik i pełne 2000 wierszy, cofnięcie wszystkich dodanych.
    expect(await sqlState(db.insert(clientImports).values(valid(ids.salonA, { rowsTotal: 0, addedCount: 0, duplicateCount: 0, rejectedCount: 0 })))).toBeNull();
    expect(
      await sqlState(
        db.insert(clientImports).values(
          valid(ids.salonA, { rowsTotal: 2000, addedCount: 2000, duplicateCount: 0, rejectedCount: 0, revertedAt: new Date(), revertedBy: OWNER_A, revertedCount: 2000 })
        )
      )
    ).toBeNull();

    const bad: Array<[string, Partial<NewImport>]> = [
      ["źródło spoza listy", { source: "json" }],
      ["puste konto", { createdBy: "" }],
      ["pusta wersja oświadczeń", { statementVersion: "" }],
      ["rows_total ponad 2000", { rowsTotal: 2001 }],
      ["rows_total ujemne", { rowsTotal: -1, addedCount: 0, duplicateCount: 0, rejectedCount: 0 }],
      ["dodane ujemne", { addedCount: -1 }],
      ["duplikaty ujemne", { duplicateCount: -1 }],
      ["odrzucone ujemne", { rejectedCount: -1 }],
      ["suma ponad rows_total", { addedCount: 8 }],
      ["cofnięcie: sam czas", { revertedAt: new Date() }],
      ["cofnięcie: bez liczby", { revertedAt: new Date(), revertedBy: OWNER_A }],
      ["cofnięcie: sama liczba", { revertedCount: 1 }],
      ["cofnięcie: puste konto", { revertedAt: new Date(), revertedBy: "", revertedCount: 1 }],
      ["cofnięcie ujemne", { revertedAt: new Date(), revertedBy: OWNER_A, revertedCount: -1 }],
      ["cofnięcie większe niż dodane", { revertedAt: new Date(), revertedBy: OWNER_A, revertedCount: 8 }],
    ];
    for (const [name, over] of bad) {
      expect(await sqlState(db.insert(clientImports).values(valid(ids.salonA, over))), name).toBe("23514");
    }
  });

  it("2. UNIQUE (salon_id, client_request_id): powtórka w salonie → 23505, ten sam klucz w innym salonie → wolno", async () => {
    const db = h!.db;
    const key = randomUUID();
    expect(await sqlState(db.insert(clientImports).values(valid(ids.salonA, { clientRequestId: key })))).toBeNull();
    expect(await sqlState(db.insert(clientImports).values(valid(ids.salonA, { clientRequestId: key })))).toBe("23505");
    expect(await sqlState(db.insert(clientImports).values(valid(ids.salonB, { clientRequestId: key, createdBy: OWNER_B })))).toBeNull();
  });

  it("3. rola aplikacji: zapis i cofnięcie w swoim salonie, UPDATE statement_version → 42501, salon B nie widzi ani nie zmienia paczki A, DELETE → 42501", async () => {
    const [mine] = await forSalon(ids.salonA).raw((tx) =>
      tx.insert(clientImports).values(valid(ids.salonA)).returning({ id: clientImports.id })
    );
    expect(mine?.id).toBeTruthy();
    const importId = mine!.id;

    // Paczka salonu B wstawiana w kontekście A → polityka RLS (42501).
    expect(
      await sqlState(forSalon(ids.salonA).raw((tx) => tx.insert(clientImports).values(valid(ids.salonB, { createdBy: OWNER_B }))))
    ).toBe("42501");

    const seenByB = await forSalon(ids.salonB).raw((tx) =>
      tx.select({ id: clientImports.id }).from(clientImports).where(eq(clientImports.id, importId))
    );
    expect(seenByB).toEqual([]);
    const changedByB = await forSalon(ids.salonB).raw((tx) =>
      tx
        .update(clientImports)
        .set({ revertedAt: new Date(), revertedBy: OWNER_B, revertedCount: 1 })
        .where(eq(clientImports.id, importId))
        .returning({ id: clientImports.id })
    );
    expect(changedByB).toEqual([]);

    // Ślad oświadczeń nie do przepisania przez rolę aplikacji: UPDATE tylko kolumn cofnięcia.
    expect(
      await sqlState(
        forSalon(ids.salonA).raw((tx) =>
          tx.update(clientImports).set({ statementVersion: "podmieniona" }).where(eq(clientImports.id, importId))
        )
      )
    ).toBe("42501");

    const reverted = await forSalon(ids.salonA).raw((tx) =>
      tx
        .update(clientImports)
        .set({ revertedAt: new Date(), revertedBy: OWNER_A, revertedCount: 3 })
        .where(eq(clientImports.id, importId))
        .returning({ revertedCount: clientImports.revertedCount })
    );
    expect(reverted).toEqual([{ revertedCount: 3 }]);

    expect(await sqlState(forSalon(ids.salonA).raw((tx) => tx.delete(clientImports).where(eq(clientImports.id, importId))))).toBe(
      "42501"
    );
    const [still] = await h!.db
      .select({ id: clientImports.id, statementVersion: clientImports.statementVersion })
      .from(clientImports)
      .where(eq(clientImports.id, importId));
    expect(still).toEqual({ id: importId, statementVersion: "oswiadczenia-2026-12-04" });
  });

  it("4. usunięcie paczki zeruje clients.import_id, karta zostaje", async () => {
    const db = h!.db;
    const [imp] = await db.insert(clientImports).values(valid(ids.salonA)).returning({ id: clientImports.id });
    const [card] = await db
      .insert(clients)
      .values({ salonId: ids.salonA, firstName: "IT", lastName: "Import", importId: imp!.id })
      .returning({ id: clients.id });
    await db.delete(clientImports).where(eq(clientImports.id, imp!.id));
    const [after] = await db.select({ id: clients.id, importId: clients.importId }).from(clients).where(eq(clients.id, card!.id));
    expect(after).toEqual({ id: card!.id, importId: null });
  });

  it("5. usunięcie salonu zabiera jego paczki kaskadą", async () => {
    const db = h!.db;
    await db.insert(clientImports).values(valid(ids.salonC, { createdBy: OWNER_C }));
    await db.delete(salons).where(eq(salons.id, ids.salonC));
    const rows = await db.select({ id: clientImports.id }).from(clientImports).where(eq(clientImports.salonId, ids.salonC));
    expect(rows).toEqual([]);
    ids.salonC = "";
  });
});
