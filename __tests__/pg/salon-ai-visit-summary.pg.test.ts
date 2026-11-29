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
 * 3. Dwie równoległe zmiany: obie w historii (brak utraconego zapisu).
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

  it("dwie równoległe zmiany → obie w historii", async () => {
    const [first, second] = await Promise.all([enable(), disable()]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const option = (await settingsOf(ids.salonA)).aiVisitSummary as Stored;
    expect(option.history).toHaveLength(2);
    expect(option.history.map((e) => e.enabled).sort()).toEqual([false, true]);
    // Stan bieżący to wpis, który zatwierdzono jako ostatni.
    expect(option.history.at(-1)!.enabled).toBe(option.enabled);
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
