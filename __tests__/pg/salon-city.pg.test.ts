/**
 * Miasto i dzielnica salonu (migracja 0037) na PRAWDZIWYM Postgresie.
 *
 * (a) CHECK salons_city_format i salons_district_format: NULL i wartości w limicie przechodzą;
 *     pusty napis, same spacje, spacje na brzegach i za długie wartości → 23514.
 * (b) Rola aplikacji (forSalon, RLS tenant_self) zapisuje i czyta nowe kolumny własnego salonu;
 *     zapis w bramie salonu A nie zmienia salonu B.
 * (c) Wartości po normalizacji z src/lib/salon-city.ts zawsze przechodzą CHECK (limit w znakach,
 *     także dla liter z ogonkiem).
 *
 * Dane: użytkownicy `it-t3-city-…` (prefiks z notatki sprzątania w pg-harness.ts), dwa salony;
 * sprzątanie w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=postgresql://…@localhost:5432/pos_dev pnpm test:pg`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { SALON_CITY_MAX_LENGTH, SALON_DISTRICT_MAX_LENGTH, normalizeSalonPlaceName } from "@/lib/salon-city";
import { salons, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-t3-city-a-${RUN}`;
const OWNER_B = `it-t3-city-b-${RUN}`;
let salonA = "";
let salonB = "";

/** Kod błędu Postgresa z wyjątku drizzle (błąd bywa opakowany w `cause`). */
function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

async function setPlace(values: { city?: string | null; district?: string | null }) {
  await h!.db.update(salons).set(values).where(eq(salons.id, salonA));
}

async function placeOf(salonId: string): Promise<{ city: string | null; district: string | null }> {
  const [r] = await h!.observer<{ city: string | null; district: string | null }[]>`
    select city, district from salons where id = ${salonId}`;
  return r!;
}

const suite = h ? describe : describe.skip;

suite("salons.city i salons.district — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT City A", email: `${OWNER_A}@example.invalid` },
      { id: OWNER_B, name: "IT City B", email: `${OWNER_B}@example.invalid` },
    ]);
    const [a] = await db.insert(salons).values({ name: `IT City A ${RUN}`, ownerId: OWNER_A }).returning();
    const [b] = await db
      .insert(salons)
      .values({ name: `IT City B ${RUN}`, ownerId: OWNER_B, city: "Police" })
      .returning();
    salonA = a!.id;
    salonB = b!.id;
  });

  afterAll(async () => {
    if (!h) return;
    const db = h.db;
    if (salonA) await db.delete(salons).where(eq(salons.id, salonA));
    if (salonB) await db.delete(salons).where(eq(salons.id, salonB));
    await db.delete(user).where(eq(user.id, OWNER_A));
    await db.delete(user).where(eq(user.id, OWNER_B));
    await h.end();
  });

  it("(a) nowy salon bez miasta i dzielnicy: obie kolumny NULL", async () => {
    expect(await placeOf(salonA)).toEqual({ city: null, district: null });
  });

  it.each([
    ["miasto i dzielnica w limicie", { city: "Szczecin", district: "Pogodno" }],
    ["nazwy złożone", { city: "Bielsko-Biała", district: "Nowe Miasto" }],
    ["granice długości", { city: "A".repeat(SALON_CITY_MAX_LENGTH), district: "Ab" }],
    ["NULL czyści", { city: null, district: null }],
  ])("(a) %s → zapis przechodzi", async (_label, values) => {
    await setPlace(values);
    expect(await placeOf(salonA)).toEqual(values);
  });

  it.each([
    ["pusty napis (miasto)", { city: "" }],
    ["same spacje (miasto)", { city: "   " }],
    ["spacja na początku (miasto)", { city: " Szczecin" }],
    ["spacja na końcu (dzielnica)", { district: "Pogodno " }],
    ["tabulator na brzegu (dzielnica)", { district: "Pogodno\t" }],
    ["jeden znak (miasto)", { city: "A" }],
    ["miasto za długie", { city: "A".repeat(SALON_CITY_MAX_LENGTH + 1) }],
    ["dzielnica za długa", { district: "A".repeat(SALON_DISTRICT_MAX_LENGTH + 1) }],
  ])("(a) %s → 23514 (CHECK), wiersz bez zmian", async (_label, values) => {
    await setPlace({ city: "Szczecin", district: "Pogodno" });
    let code: string | undefined;
    try {
      await setPlace(values);
    } catch (error) {
      code = pgCode(error);
    }
    expect(code).toBe("23514");
    expect(await placeOf(salonA)).toEqual({ city: "Szczecin", district: "Pogodno" });
  });

  it("(b) rola aplikacji: zapis i odczyt przez forSalon; salon B bez zmian", async () => {
    await setPlace({ city: null, district: null });
    const [updated] = await forSalon(salonA).raw((tx) =>
      tx
        .update(salons)
        .set({ city: "Szczecin", district: "Pogodno" })
        .where(eq(salons.id, salonA))
        .returning({ city: salons.city, district: salons.district })
    );
    expect(updated).toEqual({ city: "Szczecin", district: "Pogodno" });
    const [read] = await forSalon(salonA).raw((tx) =>
      tx.select({ city: salons.city, district: salons.district }).from(salons).where(eq(salons.id, salonA))
    );
    expect(read).toEqual({ city: "Szczecin", district: "Pogodno" });
    expect(await placeOf(salonB)).toEqual({ city: "Police", district: null });
  });

  it("(b) brama salonu A nie zapisze miasta salonu B (RLS tenant_self)", async () => {
    const rows = await forSalon(salonA).raw((tx) =>
      tx.update(salons).set({ city: "Szczecin" }).where(eq(salons.id, salonB)).returning({ id: salons.id })
    );
    expect(rows).toEqual([]);
    expect(await placeOf(salonB)).toEqual({ city: "Police", district: null });
  });

  it("(c) normalizacja aplikacji daje wartości zgodne z CHECK (litery z ogonkiem liczone jako znaki)", async () => {
    const city = normalizeSalonPlaceName(`  ${"ą".repeat(SALON_CITY_MAX_LENGTH)}  `);
    const district = normalizeSalonPlaceName("  stare   miasto ");
    await setPlace({ city, district });
    expect(await placeOf(salonA)).toEqual({ city: "Ą" + "ą".repeat(SALON_CITY_MAX_LENGTH - 1), district: "Stare miasto" });
  });
});
