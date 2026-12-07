/**
 * POST/DELETE /api/salon/hosted-notice na PRAWDZIWYM Postgresie — salony A i B (migracja 0039).
 *
 * Trasa: salon z sesji (prawdziwe requireSalonStaff, kontekst przez pulę systemową),
 * zapis przez forSalon(salon z sesji) — rola bez BYPASSRLS + app.current_salon_id.
 *
 * Dowody:
 * 1. Akceptacja A: wiersz legal_acceptances (salon_notice, wersja wzoru, settings, konto A)
 *    i settingsJson.hostedNotice w tej samej transakcji (ten sam xmin, ten sam czas);
 *    inne klucze ustawień A bez zmian; salon B bez zmian i bez wierszy.
 * 2. Rozdzielenie: właściciel A nie zapisze akceptacji B — trasa bierze salon tylko
 *    z sesji (salonId w body → 400), a rola aplikacji w kontekście A nie dopisze wiersza
 *    salonu B (RLS, 42501) ani nie zmieni wiersza salonu B (0 wierszy).
 * 3. Wycofanie dopisuje wiersz withdrawn (wiersz akceptacji zostaje bez zmian) i zeruje
 *    hostedNotice; ponowna akceptacja to kolejny wiersz.
 * 4. Brak pełnej nazwy firmy → 409 z listą braków, zero wierszy.
 * 5. Błąd zapisu ustawień po wierszu historii → 500 i zero wierszy (transakcja wycofana).
 *
 * Mocki: sesja, nagłówki, logger. Baza, RLS i kontekst salonu — prawdziwe.
 * Dane: użytkownicy it-t3-hn-…; wiersze legal_acceptances (bez FK) i salony sprzątane w afterAll.
 * Uruchomienie: pnpm test:pg (adres bazy jak w vitest.pg.config.ts); wymaga bazy po db:migrate.
 */
import { randomUUID } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, POST } from "@/app/api/salon/hosted-notice/route";
import { CURRENT_SALON_NOTICE_TEMPLATE } from "@/lib/legal/salon-notice";
import { legalAcceptances, salons, user } from "@/lib/schema";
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

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown };

const RUN = randomUUID().slice(0, 8);
const OWNER_A = "it-t3-hn-a-" + RUN;
const OWNER_B = "it-t3-hn-b-" + RUN;
const ids = { salonA: "", salonB: "" };

const SETTINGS_A = { sellerLegalName: "Anna Kowalska Studio Ania", modules: { products: true } };
const SETTINGS_B = { sellerLegalName: "Beata Nowak Salon Beata", modules: { products: false } };

function accept(body: unknown = { templateId: CURRENT_SALON_NOTICE_TEMPLATE }) {
  return POST(
    new Request("http://localhost/api/salon/hosted-notice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

async function settingsOf(salonId: string): Promise<Record<string, unknown>> {
  const [row] = await h!.db.select({ s: salons.settingsJson }).from(salons).where(eq(salons.id, salonId));
  return (row?.s ?? {}) as Record<string, unknown>;
}

async function rowsOf(salonId: string) {
  return h!.db
    .select()
    .from(legalAcceptances)
    .where(eq(legalAcceptances.salonId, salonId))
    .orderBy(asc(legalAcceptances.acceptedAt), asc(legalAcceptances.version));
}

/** Polecenie pod rolą aplikacji z kontekstem salonu, w transakcji zawsze wycofywanej. */
async function asAppInSalon(salon: string, query: string, params: unknown[]): Promise<{ error: PgError | null; rows: readonly unknown[] }> {
  const c = (await h!.observer.reserve()) as unknown as Reserved;
  try {
    await c.unsafe("BEGIN");
    await c.unsafe("SET LOCAL ROLE " + APP_ROLE);
    await c.unsafe("SELECT set_config('" + SALON_CONTEXT_VAR + "', $1, true)", [salon]);
    try {
      const rows = await c.unsafe(query, params);
      return { error: null, rows };
    } catch (e) {
      return { error: e as PgError, rows: [] };
    }
  } finally {
    await c.unsafe("ROLLBACK");
    c.release();
  }
}

const suite = h ? describe : describe.skip;

suite("informacja salonu hostowana: akceptacja i wycofanie — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT T3 hn A", email: OWNER_A + "@example.invalid" },
      { id: OWNER_B, name: "IT T3 hn B", email: OWNER_B + "@example.invalid" },
    ]);
    const [a] = await db
      .insert(salons)
      .values({ name: "IT T3 hn A " + RUN, email: "a-" + RUN + "@example.invalid", ownerId: OWNER_A })
      .returning();
    const [b] = await db
      .insert(salons)
      .values({ name: "IT T3 hn B " + RUN, email: "b-" + RUN + "@example.invalid", ownerId: OWNER_B })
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
    await h!.db.update(salons).set({ settingsJson: SETTINGS_A }).where(eq(salons.id, ids.salonA));
    await h!.db.update(salons).set({ settingsJson: SETTINGS_B }).where(eq(salons.id, ids.salonB));
  });

  it("akceptacja A: wiersz historii i hostedNotice w jednej transakcji; B bez zmian", async () => {
    const res = await accept();
    expect(res.status).toBe(200);
    const body = await res.json();

    const rows = await rowsOf(ids.salonA);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: OWNER_A,
      document: "salon_notice",
      version: CURRENT_SALON_NOTICE_TEMPLATE,
      source: "settings",
    });

    const settings = await settingsOf(ids.salonA);
    expect(settings.hostedNotice).toEqual({
      templateId: CURRENT_SALON_NOTICE_TEMPLATE,
      acceptedAt: rows[0]!.acceptedAt.toISOString(),
      acceptedBy: OWNER_A,
    });
    expect(body.data.acceptedAt).toBe(rows[0]!.acceptedAt.toISOString());
    expect(settings.sellerLegalName).toBe(SETTINGS_A.sellerLegalName);
    expect(settings.modules).toEqual(SETTINGS_A.modules);

    const xmins = (await h!.observer.unsafe(
      "SELECT xmin::text AS x FROM salons WHERE id = $1::uuid UNION ALL SELECT xmin::text FROM legal_acceptances WHERE salon_id = $1::uuid",
      [ids.salonA]
    )) as Array<{ x: string }>;
    expect(xmins).toHaveLength(2);
    expect(new Set(xmins.map((r) => r.x)).size).toBe(1);

    expect(await settingsOf(ids.salonB)).toEqual(SETTINGS_B);
    expect(await rowsOf(ids.salonB)).toEqual([]);
  });

  it("rozdzielenie: właściciel A nie zapisze akceptacji B", async () => {
    // Trasa nie przyjmuje salonu z żądania.
    expect((await accept({ templateId: CURRENT_SALON_NOTICE_TEMPLATE, salonId: ids.salonB })).status).toBe(400);
    expect(await rowsOf(ids.salonB)).toEqual([]);
    expect(await settingsOf(ids.salonB)).toEqual(SETTINGS_B);

    // Rola aplikacji w kontekście salonu A: wiersz historii salonu B odrzuca RLS.
    const insert = await asAppInSalon(
      ids.salonA,
      "INSERT INTO legal_acceptances (salon_id, user_id, document, version, source) VALUES ($1::uuid, $2, 'salon_notice', $3, 'settings')",
      [ids.salonB, OWNER_A, CURRENT_SALON_NOTICE_TEMPLATE]
    );
    expect(insert.error?.code).toBe("42501");

    // I nie zmieni ustawień salonu B (wiersz niewidoczny).
    const update = await asAppInSalon(
      ids.salonA,
      "UPDATE salons SET settings_json = jsonb_set(coalesce(settings_json, '{}'::jsonb), '{hostedNotice}', $2::jsonb) WHERE id = $1::uuid RETURNING id",
      [ids.salonB, JSON.stringify({ templateId: CURRENT_SALON_NOTICE_TEMPLATE, acceptedAt: new Date().toISOString(), acceptedBy: OWNER_A })]
    );
    expect(update.error).toBeNull();
    expect(update.rows).toEqual([]);

    // Akceptacja A przez trasę nie dotyka B.
    expect((await accept()).status).toBe(200);
    expect(await rowsOf(ids.salonB)).toEqual([]);
    expect(await settingsOf(ids.salonB)).toEqual(SETTINGS_B);
  });

  it("wycofanie dopisuje wiersz withdrawn, wiersz akceptacji zostaje; ponowna akceptacja to kolejny wiersz", async () => {
    expect((await accept()).status).toBe(200);
    const [accepted] = await rowsOf(ids.salonA);

    const res = await DELETE();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ accepted: false });

    const rows = await rowsOf(ids.salonA);
    expect(rows.map((r) => r.version)).toEqual([CURRENT_SALON_NOTICE_TEMPLATE, "withdrawn"]);
    expect(rows[0]).toEqual(accepted);
    expect(rows[1]).toMatchObject({ userId: OWNER_A, document: "salon_notice", source: "settings" });
    const settings = await settingsOf(ids.salonA);
    expect(settings.hostedNotice).toBeNull();
    expect(settings.sellerLegalName).toBe(SETTINGS_A.sellerLegalName);

    // Drugie wycofanie bez akceptacji: bez nowego wiersza.
    expect((await DELETE()).status).toBe(200);
    expect(await rowsOf(ids.salonA)).toHaveLength(2);

    expect((await accept()).status).toBe(200);
    expect((await rowsOf(ids.salonA)).map((r) => r.version)).toEqual([
      CURRENT_SALON_NOTICE_TEMPLATE,
      "withdrawn",
      CURRENT_SALON_NOTICE_TEMPLATE,
    ]);
    expect(await rowsOf(ids.salonB)).toEqual([]);
  });

  it("brak pełnej nazwy firmy → 409 legalName, zero wierszy, ustawienia bez zmian", async () => {
    await h!.db.update(salons).set({ settingsJson: { modules: { products: true } } }).where(eq(salons.id, ids.salonA));
    const res = await accept();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "SALON_NOTICE_DATA_MISSING", missing: ["legalName"] });
    expect(await rowsOf(ids.salonA)).toEqual([]);
    expect(await settingsOf(ids.salonA)).toEqual({ modules: { products: true } });
  });

  it("błąd zapisu ustawień po wierszu historii → 500 i zero wierszy (transakcja wycofana)", async () => {
    // Tymczasowy CHECK (NOT VALID, tylko salon A): zapis hostedNotice w salonie A pada 23514.
    const constraint = "it_hn_rollback_" + RUN.replace(/-/g, "_");
    await h!.observer.unsafe(
      "ALTER TABLE salons ADD CONSTRAINT " + constraint +
        " CHECK (id <> '" + ids.salonA + "'::uuid OR NOT (settings_json ? 'hostedNotice')) NOT VALID"
    );
    try {
      const res = await accept();
      expect(res.status).toBe(500);
    } finally {
      await h!.observer.unsafe("ALTER TABLE salons DROP CONSTRAINT IF EXISTS " + constraint);
    }
    expect(await rowsOf(ids.salonA)).toEqual([]);
    expect(await settingsOf(ids.salonA)).toEqual(SETTINGS_A);
  });
});
